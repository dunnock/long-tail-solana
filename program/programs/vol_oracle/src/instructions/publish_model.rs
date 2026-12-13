use anchor_lang::prelude::*;

use crate::{constants::*, error::OracleError, state::*};

/// Publisher-only: write the BTC/SOL/news model's forecast for one pool.
#[derive(Accounts)]
#[instruction(pool: Pubkey)]
pub struct PublishModel<'info> {
    #[account(mut)]
    pub publisher: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump,
              constraint = config.publisher == publisher.key() @ OracleError::NotPublisher)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = publisher, space = 8 + ModelFeed::INIT_SPACE,
              seeds = [MODEL_SEED, pool.as_ref()], bump)]
    pub model: Account<'info, ModelFeed>,
    pub system_program: Program<'info, System>,
}

pub fn handle_publish_model(ctx: Context<PublishModel>, pool: Pubkey, v: ModelValues) -> Result<()> {
    let clock = Clock::get()?;
    require!(v.sigma_1h_bps > 0 && v.lags > 0 && v.fitted_at <= clock.unix_timestamp, OracleError::BadFeedValue);
    let m = &mut ctx.accounts.model;
    m.pool = pool;
    m.sigma_1h_bps = v.sigma_1h_bps;
    m.sigma_24h_bps = v.sigma_24h_bps;
    m.btc_sigma_1h_bps = v.btc_sigma_1h_bps;
    m.sol_sigma_1h_bps = v.sol_sigma_1h_bps;
    m.news_age_h = v.news_age_h;
    m.lags = v.lags;
    m.fitted_at = v.fitted_at;
    m.updated_at = clock.unix_timestamp;
    m.slot = clock.slot;
    m.updates = m.updates.saturating_add(1);
    m.bump = ctx.bumps.model;
    emit!(ModelPublished { pool, sigma_1h_bps: v.sigma_1h_bps, sigma_24h_bps: v.sigma_24h_bps, news_age_h: v.news_age_h });
    Ok(())
}
