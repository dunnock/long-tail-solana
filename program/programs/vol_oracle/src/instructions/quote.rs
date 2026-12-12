use anchor_lang::prelude::*;

use crate::{constants::*, error::OracleError, state::VolFeed};

/// Example consumer: what a lending program would do with the feed. Read-only.
#[derive(Accounts)]
#[instruction(pool: Pubkey)]
pub struct Quote<'info> {
    #[account(seeds = [FEED_SEED, pool.as_ref()], bump = feed.bump,
              constraint = feed.pool == pool @ OracleError::WrongFeed)]
    pub feed: Account<'info, VolFeed>,
}

/// Max borrow (in the same units as `collateral_value`) = value * (1 - haircut).
/// Fails on a stale feed or a tier-D pool. The result is returned as return data (u64 LE).
pub fn handle_quote(ctx: Context<Quote>, _pool: Pubkey, collateral_value: u64) -> Result<u64> {
    let feed = &ctx.accounts.feed;
    let now = Clock::get()?.unix_timestamp;
    require!(now - feed.updated_at <= MAX_FEED_AGE_SECS, OracleError::StaleFeed);
    require!(feed.tier < 3, OracleError::TierD);
    let keep = BPS - feed.haircut_bps as u64;
    let max_borrow = (collateral_value as u128 * keep as u128 / BPS as u128) as u64;
    msg!("max_borrow={} haircut_bps={} tier={}", max_borrow, feed.haircut_bps, feed.tier);
    Ok(max_borrow)
}
