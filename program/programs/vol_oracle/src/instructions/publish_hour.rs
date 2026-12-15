use anchor_lang::prelude::*;

use crate::{constants::*, error::OracleError, state::*};

/// Publisher-only: write one pool's next-hour sigmas, EWMA and market-corrected EWMA, together.
#[derive(Accounts)]
#[instruction(pool: Pubkey)]
pub struct PublishHour<'info> {
    #[account(mut)]
    pub publisher: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump,
              constraint = config.publisher == publisher.key() @ OracleError::NotPublisher)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = publisher, space = 8 + HourFeed::INIT_SPACE,
              seeds = [HOUR_SEED, pool.as_ref()], bump)]
    pub hour: Account<'info, HourFeed>,
    pub system_program: Program<'info, System>,
}

pub fn handle_publish_hour(ctx: Context<PublishHour>, pool: Pubkey, v: HourValues) -> Result<()> {
    let clock = Clock::get()?;
    require!(v.ewma_1h_bps > 0 && v.mc_ewma_1h_bps > 0 && v.fitted_at <= clock.unix_timestamp, OracleError::BadFeedValue);
    let h = &mut ctx.accounts.hour;
    h.pool = pool;
    h.ewma_1h_bps = v.ewma_1h_bps;
    h.mc_ewma_1h_bps = v.mc_ewma_1h_bps;
    h.fitted_at = v.fitted_at;
    h.updated_at = clock.unix_timestamp;
    h.slot = clock.slot;
    h.updates = h.updates.saturating_add(1);
    h.bump = ctx.bumps.hour;
    emit!(HourPublished { pool, ewma_1h_bps: v.ewma_1h_bps, mc_ewma_1h_bps: v.mc_ewma_1h_bps });
    Ok(())
}
