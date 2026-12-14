//! Sample on-chain market maker using the Long Tail next-hour volatility.
//!
//! Every hour the keeper calls `requote` with the current mid. The program reads the oracle's
//! accounts directly (Anchor checks they are owned by vol_oracle and sit at the pool's seeds):
//!   - HourFeed ["hour", pool]: next-hour σ, market-corrected EWMA (own vol + BTC + SOL);
//!   - VolFeed  ["feed", pool]: the pool's tier, so a tier-D (phantom / unsafe) pool is not quoted.
//! It sets bid = mid·e^(−s), ask = mid·e^(+s), s = clamp(k·σ, min, max), and stores them in
//! QuoteBook ["quotes", pool]. With a stale forecast or a tier-D pool it pulls the quotes
//! (active = false, bid = ask = 0) instead of quoting blind. A real maker would post or cancel
//! the two orders in the same instruction (a CPI to its order book) and read the mid from that
//! venue instead of taking it as an argument; only the configured keeper may requote.
//!
//! The accounts are public; the oracle publishes the HourFeed while at least one subscription is
//! active, so a maker should hold its own (`vol_oracle::subscribe_for`) to keep its input live.
//!
//! Backtest of this rule (engine/longtail/mm.py, 112 pools, hold-out, 10 bp cost per fill): at
//! ±1σ it loses 1.8 bp/hour less than a fixed spread of the same average width.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;
use vol_oracle::{HourFeed, VolFeed, FEED_SEED, HOUR_SEED, MAX_FEED_AGE_SECS};

declare_id!("Fu8UKjE4TmwjuJYLW36JFrd9pV4gnbH42BgCFK2q1oTB");

pub const MM_CONFIG_SEED: &[u8] = b"mm-config";
pub const QUOTES_SEED: &[u8] = b"quotes";
/// The hour feed is refreshed hourly: a forecast older than 2 h is for an hour that has passed.
pub const MAX_HOUR_AGE_SECS: i64 = 2 * 3_600;
/// Prices are fixed-point: price × 10^18 (quote units per base unit), fine enough for long-tail
/// tokens priced at 1e-9 and below.
pub const PRICE_SCALE: u128 = 1_000_000_000_000_000_000;
/// Smallest mid accepted (a price of 10^-12): rounding stays below 1e-6 of the price.
pub const MIN_MID: u128 = 1_000_000;
/// Largest mid accepted (a price of 10^12), so mid·e^s stays far inside u128.
pub const MAX_MID: u128 = PRICE_SCALE * 1_000_000_000_000;
const ONE: u128 = 1_000_000_000_000; // 1.0 in the exp() fixed point

/// Why the quotes are off (QuoteBook.pulled).
pub const PULLED_NONE: u8 = 0;
pub const PULLED_STALE: u8 = 1;
pub const PULLED_TIER_D: u8 = 2;

#[program]
pub mod example_mm {
    use super::*;

    /// Set the keeper and the quoting rule. Only the program's upgrade authority may call it.
    pub fn initialize(ctx: Context<Initialize>, keeper: Pubkey, params: MmParams) -> Result<()> {
        params.check()?;
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.keeper = keeper;
        c.params = params;
        c.bump = ctx.bumps.config;
        Ok(())
    }

    /// Admin only: replace the keeper (e.g. a lost key) or the quoting rule.
    pub fn set_config(ctx: Context<SetConfig>, keeper: Pubkey, params: MmParams) -> Result<()> {
        params.check()?;
        let c = &mut ctx.accounts.config;
        c.keeper = keeper;
        c.params = params;
        Ok(())
    }

    /// Quote both sides around `mid_x1e18` at ±k·σ(next hour), or pull the quotes.
    pub fn requote(ctx: Context<Requote>, pool: Pubkey, mid_x1e18: u128) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let hour = &ctx.accounts.hour;
        let feed = &ctx.accounts.feed;
        let pulled = if now - hour.updated_at > MAX_HOUR_AGE_SECS || now - feed.updated_at > MAX_FEED_AGE_SECS {
            PULLED_STALE // no fresh forecast: don't quote blind
        } else if feed.tier >= 3 {
            PULLED_TIER_D // phantom / unsafe pool: don't make a market
        } else {
            PULLED_NONE
        };
        let sigma_bps = hour.mc_ewma_1h_bps; // publish_hour guarantees > 0
        let b = &mut ctx.accounts.quotes;
        b.pool = pool;
        b.mid_x1e18 = mid_x1e18;
        b.sigma_bps = sigma_bps;
        b.oracle_updated_at = hour.updated_at;
        b.quoted_at = now;
        b.bump = ctx.bumps.quotes;
        b.pulled = pulled;
        if pulled != PULLED_NONE {
            // a live maker cancels its resting orders here
            (b.active, b.bid_x1e18, b.ask_x1e18, b.half_spread_bps) = (false, 0, 0, 0);
            msg!("quotes pulled: {}", if pulled == PULLED_STALE { "stale forecast" } else { "tier D" });
            return Ok(());
        }
        let q = quote(mid_x1e18, sigma_bps, &ctx.accounts.config.params)?;
        (b.active, b.bid_x1e18, b.ask_x1e18, b.half_spread_bps) = (true, q.bid_x1e18, q.ask_x1e18, q.half_spread_bps);
        msg!("bid {} ask {} (±{} bp, sigma {} bp)", q.bid_x1e18, q.ask_x1e18, q.half_spread_bps, sigma_bps);
        Ok(())
    }
}

/// The quoting rule: half-spread = clamp(k · σ, min, max), in bp of log price.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, InitSpace)]
pub struct MmParams {
    /// multiplier × 100 (100 = ±1σ)
    pub k_x100: u16,
    pub min_half_spread_bps: u32,
    pub max_half_spread_bps: u32,
}

impl MmParams {
    fn check(&self) -> Result<()> {
        require!(self.k_x100 > 0 && self.min_half_spread_bps > 0 && self.min_half_spread_bps <= self.max_half_spread_bps
                 && self.max_half_spread_bps <= 5_000, MmError::BadParams);
        Ok(())
    }
}

#[derive(Debug, PartialEq)]
pub struct Quote {
    pub half_spread_bps: u32,
    pub bid_x1e18: u128,
    pub ask_x1e18: u128,
}

/// e^(bps / 10_000) in fixed point ONE; Taylor series, error < 1e-11 for bps ≤ 5_000.
fn exp_bps(bps: u32) -> u128 {
    let x = bps as u128 * (ONE / 10_000);
    let (mut term, mut sum) = (ONE, ONE);
    for n in 1..=12u128 {
        term = term * x / (n * ONE);
        sum += term;
    }
    sum
}

/// bid = mid·e^(−s), ask = mid·e^(+s); mirrors quote() in app/lib/mm.ts (s rounded to whole bp).
pub fn quote(mid_x1e18: u128, sigma_bps: u32, p: &MmParams) -> Result<Quote> {
    p.check()?;
    require!((MIN_MID..=MAX_MID).contains(&mid_x1e18) && sigma_bps > 0, MmError::BadParams);
    let raw = (sigma_bps as u64 * p.k_x100 as u64 + 50) / 100;
    let half = raw.clamp(p.min_half_spread_bps as u64, p.max_half_spread_bps as u64) as u32;
    let e = exp_bps(half);
    let bid = mid_x1e18 * ONE / e;
    let ask = (mid_x1e18 * e).div_ceil(ONE);
    require!(bid < mid_x1e18 && ask > mid_x1e18, MmError::BadParams);
    Ok(Quote { half_spread_bps: half, bid_x1e18: bid, ask_x1e18: ask })
}

#[derive(Accounts)]
pub struct SetConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [MM_CONFIG_SEED], bump = config.bump, has_one = admin @ MmError::NotKeeper)]
    pub config: Account<'info, MmConfig>,
}

#[derive(Accounts)]
#[instruction(pool: Pubkey)]
pub struct Requote<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [MM_CONFIG_SEED], bump = config.bump, has_one = keeper @ MmError::NotKeeper)]
    pub config: Account<'info, MmConfig>,
    #[account(seeds = [HOUR_SEED, pool.as_ref()], bump = hour.bump, seeds::program = vol_oracle::ID)]
    pub hour: Account<'info, HourFeed>,
    #[account(seeds = [FEED_SEED, pool.as_ref()], bump = feed.bump, seeds::program = vol_oracle::ID)]
    pub feed: Account<'info, VolFeed>,
    #[account(init_if_needed, payer = keeper, space = 8 + QuoteBook::INIT_SPACE, seeds = [QUOTES_SEED, pool.as_ref()], bump)]
    pub quotes: Account<'info, QuoteBook>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + MmConfig::INIT_SPACE, seeds = [MM_CONFIG_SEED], bump)]
    pub config: Account<'info, MmConfig>,
    #[account(seeds = [crate::ID.as_ref()], bump, seeds::program = bpf_loader_upgradeable::ID,
        constraint = program_data.upgrade_authority_address == Some(admin.key()) @ MmError::NotKeeper)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct MmConfig {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub params: MmParams,
    pub bump: u8,
}

/// The maker's current two-sided quote for one pool.
#[account]
#[derive(InitSpace)]
pub struct QuoteBook {
    pub pool: Pubkey,
    /// false: quotes pulled (bid = ask = 0), see `pulled`
    pub active: bool,
    /// PULLED_NONE / PULLED_STALE / PULLED_TIER_D
    pub pulled: u8,
    pub mid_x1e18: u128,
    pub bid_x1e18: u128,
    pub ask_x1e18: u128,
    pub half_spread_bps: u32,
    /// market-corrected EWMA, bp of price over the next hour
    pub sigma_bps: u32,
    pub oracle_updated_at: i64,
    pub quoted_at: i64,
    pub bump: u8,
}

#[error_code]
pub enum MmError {
    #[msg("Only the configured keeper (admin / upgrade authority for config) may do this")]
    NotKeeper,
    #[msg("Bad quoting parameters, or a mid out of range for the price scale")]
    BadParams,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(k_x100: u16) -> MmParams {
        MmParams { k_x100, min_half_spread_bps: 5, max_half_spread_bps: 2_500 }
    }

    #[test]
    fn exp_matches_f64() {
        for bps in [0u32, 1, 50, 100, 1_000, 2_500, 5_000] {
            let want = (bps as f64 / 1e4).exp();
            let got = exp_bps(bps) as f64 / ONE as f64;
            assert!((got - want).abs() < 1e-11, "{bps}: {got} vs {want}");
        }
    }

    #[test]
    fn quotes_scale_with_sigma_and_clamp() {
        let mid = 2 * PRICE_SCALE / 1_000; // 0.002 quote per base
        let calm = quote(mid, 100, &p(100)).unwrap();
        assert_eq!(calm.half_spread_bps, 100);
        let rel = |x: u128| x as f64 / mid as f64;
        assert!((rel(calm.bid_x1e18) - (-0.01f64).exp()).abs() < 1e-11);
        assert!((rel(calm.ask_x1e18) - 0.01f64.exp()).abs() < 1e-11);
        let wild = quote(mid, 300, &p(100)).unwrap();
        assert_eq!(wild.half_spread_bps, 300);
        assert!(wild.ask_x1e18 - wild.bid_x1e18 > 2 * (calm.ask_x1e18 - calm.bid_x1e18));
        assert_eq!(quote(mid, 2, &p(100)).unwrap().half_spread_bps, 5);
        assert_eq!(quote(mid, 9_000, &p(100)).unwrap().half_spread_bps, 2_500);
        assert_eq!(quote(mid, 150, &p(200)).unwrap().half_spread_bps, 300);
        // a long-tail price of 1e-9 still quotes symmetric to the bp
        let tiny = PRICE_SCALE / 1_000_000_000;
        let q = quote(tiny, 100, &p(100)).unwrap();
        assert!((q.bid_x1e18 as f64 / tiny as f64 - (-0.01f64).exp()).abs() < 1e-8);
        assert!(quote(0, 100, &p(100)).is_err());
        assert!(quote(MIN_MID - 1, 100, &p(100)).is_err(), "too small for the scale");
        assert!(quote(MAX_MID + 1, 100, &p(100)).is_err());
        assert!(quote(mid, 100, &MmParams { k_x100: 100, min_half_spread_bps: 10, max_half_spread_bps: 5 }).is_err());
    }
}
