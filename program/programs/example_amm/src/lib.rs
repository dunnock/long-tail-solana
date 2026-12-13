//! Sample AMM integration with the Long Tail volatility oracle.
//!
//! The AMM's own PDA (`[b"amm-authority"]`) holds a Long Tail subscription (bought with
//! `vol_oracle::subscribe_for`). On every re-centre it asks `vol_oracle::vol_range` for a
//! half-width that scales with forecast volatility: calm market -> narrow range (more fee
//! income per unit of capital), turbulent market -> wide range (fewer out-of-range hours,
//! less impermanent loss). Non-subscribers' CPIs are refused by vol_oracle.
//!
//! The AMM must also gate its own callers: whoever can make the AMM's PDA sign the CPI uses the
//! AMM's subscription. Here only the configured keeper may re-centre (`has_one = keeper`); in a
//! real AMM, read `current_tick` from your pool state instead of taking it as an argument.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;
use vol_oracle::{cpi::accounts::VolRangeAccounts, program::VolOracle, RangeParams};

declare_id!("BsYgYRmcMMf9jQ6dK5uCMytC42ukJfHnPijWo7muoaL7");

pub const AMM_AUTHORITY_SEED: &[u8] = b"amm-authority";
pub const AMM_CONFIG_SEED: &[u8] = b"amm-config";

#[program]
pub mod example_amm {
    use super::*;

    /// Set the keeper allowed to re-centre. Only the program's upgrade authority may call it.
    pub fn initialize(ctx: Context<Initialize>, keeper: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.keeper = keeper;
        c.bump = ctx.bumps.config;
        Ok(())
    }

    /// Re-centre the pool's range around `current_tick` using the oracle's 24h sigma.
    pub fn recenter(ctx: Context<Recenter>, pool: Pubkey, current_tick: i32, tick_spacing: u16) -> Result<()> {
        let bump = ctx.bumps.amm_authority;
        let seeds: &[&[&[u8]]] = &[&[AMM_AUTHORITY_SEED, &[bump]]];
        let cpi = CpiContext::new_with_signer(
            ctx.accounts.vol_oracle_program.key(),
            VolRangeAccounts {
                subscriber: ctx.accounts.amm_authority.to_account_info(),
                subscription: ctx.accounts.subscription.to_account_info(),
                feed: ctx.accounts.feed.to_account_info(),
            },
            seeds,
        );
        let params = RangeParams {
            horizon: 1,                 // 24h sigma: this AMM re-centres about once a day
            k_x100: 200,                // +-2 sigma
            min_half_width_bps: 100,    // never tighter than +-1%
            max_half_width_bps: 5_000,  // never wider than +-50%
            tick_spacing,
        };
        let r = vol_oracle::cpi::vol_range(cpi, pool, params)?.get();
        // a phantom / tier-D pool: stop providing liquidity instead of quoting a range
        require!(r.tier < 3, AmmError::PoolNotEligible);

        let spacing = tick_spacing as i32;
        let centre = current_tick.div_euclid(spacing) * spacing;
        let state = &mut ctx.accounts.range;
        state.pool = pool;
        state.lower_tick = centre - r.tick_half_width;
        state.upper_tick = centre + r.tick_half_width;
        state.sigma_bps = r.sigma_bps;
        state.oracle_updated_at = r.updated_at;
        state.bump = ctx.bumps.range;
        msg!("range [{}, {}] for sigma {} bps", state.lower_tick, state.upper_tick, r.sigma_bps);
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(pool: Pubkey)]
pub struct Recenter<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [AMM_CONFIG_SEED], bump = config.bump, has_one = keeper @ AmmError::NotKeeper)]
    pub config: Account<'info, AmmConfig>,
    /// CHECK: PDA signer that owns the Long Tail subscription
    #[account(seeds = [AMM_AUTHORITY_SEED], bump)]
    pub amm_authority: UncheckedAccount<'info>,
    /// CHECK: verified by vol_oracle (seeds ["sub", amm_authority])
    pub subscription: UncheckedAccount<'info>,
    /// CHECK: verified by vol_oracle (seeds ["feed", pool])
    pub feed: UncheckedAccount<'info>,
    #[account(init_if_needed, payer = keeper, space = 8 + RangeState::INIT_SPACE, seeds = [b"range", pool.as_ref()], bump)]
    pub range: Account<'info, RangeState>,
    pub vol_oracle_program: Program<'info, VolOracle>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + AmmConfig::INIT_SPACE, seeds = [AMM_CONFIG_SEED], bump)]
    pub config: Account<'info, AmmConfig>,
    #[account(seeds = [crate::ID.as_ref()], bump, seeds::program = bpf_loader_upgradeable::ID,
        constraint = program_data.upgrade_authority_address == Some(admin.key()) @ AmmError::NotKeeper)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct AmmConfig {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct RangeState {
    pub pool: Pubkey,
    pub lower_tick: i32,
    pub upper_tick: i32,
    pub sigma_bps: u32,
    pub oracle_updated_at: i64,
    pub bump: u8,
}

#[error_code]
pub enum AmmError {
    #[msg("Pool is tier D: do not provide liquidity")]
    PoolNotEligible,
    #[msg("Only the configured keeper (or upgrade authority, for initialize) may do this")]
    NotKeeper,
}
