use anchor_lang::prelude::*;

use crate::{constants::*, error::OracleError, state::*};

/// Subscriber-only: the volatility-scaled liquidity range for a pool.
/// `subscriber` must sign (a wallet, or an AMM program's PDA via invoke_signed) and own a live
/// Subscription PDA, so a non-subscriber cannot borrow someone else's subscription.
#[derive(Accounts)]
#[instruction(pool: Pubkey)]
pub struct VolRangeAccounts<'info> {
    pub subscriber: Signer<'info>,
    #[account(seeds = [SUB_SEED, subscriber.key().as_ref()], bump = subscription.bump)]
    pub subscription: Account<'info, Subscription>,
    #[account(seeds = [FEED_SEED, pool.as_ref()], bump = feed.bump,
              constraint = feed.pool == pool @ OracleError::WrongFeed)]
    pub feed: Account<'info, VolFeed>,
}

/// Pure range math, shared with the tests and mirrored in app/lib/range.ts.
pub fn compute_range(sigma_bps: u32, p: &RangeParams) -> Result<(u32, i32)> {
    require!(p.horizon <= 2 && p.k_x100 > 0 && p.tick_spacing > 0 && p.min_half_width_bps <= p.max_half_width_bps,
             OracleError::BadRangeParams);
    let raw = (sigma_bps as u64 * p.k_x100 as u64 + 99) / 100; // round up
    let half = raw.clamp(p.min_half_width_bps as u64, p.max_half_width_bps as u64);
    // one tick = ln(1.0001) = 0.99995 bp of log price, so ticks = bps * 1.00005 (rounded up)
    let ticks = (half * 1_000_050 + 999_999) / 1_000_000;
    let spacing = p.tick_spacing as u64;
    let ticks = ((ticks + spacing - 1) / spacing) * spacing;
    Ok((half as u32, i32::try_from(ticks).map_err(|_| OracleError::Overflow)?))
}

pub fn handle_vol_range(ctx: Context<VolRangeAccounts>, _pool: Pubkey, params: RangeParams) -> Result<VolRange> {
    let now = Clock::get()?.unix_timestamp;
    require!(ctx.accounts.subscription.expires_at > now, OracleError::SubscriptionExpired);
    let feed = &ctx.accounts.feed;
    require!(now - feed.updated_at <= MAX_FEED_AGE_SECS, OracleError::StaleFeed);
    let sigma_bps = match params.horizon {
        0 => feed.sigma_1h_bps,
        1 => feed.sigma_24h_bps,
        _ => feed.sigma_7d_bps,
    };
    let (half_width_bps, tick_half_width) = compute_range(sigma_bps, &params)?;
    let out = VolRange { half_width_bps, tick_half_width, sigma_bps, tier: feed.tier, flags: feed.flags, updated_at: feed.updated_at };
    msg!("half_width_bps={} ticks={} sigma_bps={} tier={}", half_width_bps, tick_half_width, sigma_bps, feed.tier);
    Ok(out)
}
