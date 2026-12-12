use anchor_lang::prelude::*;

use crate::{constants::*, error::OracleError, state::*};

#[derive(Accounts)]
#[instruction(pool: Pubkey)]
pub struct Publish<'info> {
    #[account(mut)]
    pub publisher: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump,
              constraint = config.publisher == publisher.key() @ OracleError::NotPublisher)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = publisher, space = 8 + VolFeed::INIT_SPACE,
              seeds = [FEED_SEED, pool.as_ref()], bump)]
    pub feed: Account<'info, VolFeed>,
    pub system_program: Program<'info, System>,
}

pub fn handle_publish(ctx: Context<Publish>, pool: Pubkey, v: FeedValues) -> Result<()> {
    require!(v.haircut_bps as u64 <= BPS && v.tier <= 3 && v.model <= 3, OracleError::BadFeedValue);
    let clock = Clock::get()?;
    let feed = &mut ctx.accounts.feed;
    if feed.updates == 0 {
        ctx.accounts.config.feeds = ctx.accounts.config.feeds.saturating_add(1);
    }
    feed.pool = pool;
    feed.base_mint = v.base_mint;
    feed.sigma_1h_bps = v.sigma_1h_bps;
    feed.sigma_24h_bps = v.sigma_24h_bps;
    feed.sigma_7d_bps = v.sigma_7d_bps;
    feed.haircut_bps = v.haircut_bps;
    feed.k99_x100 = v.k99_x100;
    feed.tier = v.tier;
    feed.model = v.model;
    feed.flags = v.flags;
    feed.reserve_usd = v.reserve_usd;
    feed.updated_at = clock.unix_timestamp;
    feed.slot = clock.slot;
    feed.updates = feed.updates.saturating_add(1);
    feed.bump = ctx.bumps.feed;
    emit!(Published { pool, sigma_24h_bps: v.sigma_24h_bps, haircut_bps: v.haircut_bps, tier: v.tier, flags: v.flags });
    Ok(())
}
