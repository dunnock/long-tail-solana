use anchor_lang::prelude::*;

use crate::{constants::*, error::OracleError, state::*};

#[derive(Accounts)]
pub struct Subscribe<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = user, space = 8 + Subscription::INIT_SPACE,
              seeds = [SUB_SEED, user.key().as_ref()], bump)]
    pub subscription: Account<'info, Subscription>,
    pub system_program: Program<'info, System>,
}

/// Pay `days * price_per_day` lamports into the program's treasury (the config PDA);
/// extends an active subscription or starts a new one from now.
pub fn handle_subscribe(ctx: Context<Subscribe>, days: u16) -> Result<()> {
    require!(days >= 1 && days <= MAX_DAYS, OracleError::BadDays);
    let price = ctx.accounts.config.price_per_day.checked_mul(days as u64).ok_or(OracleError::Overflow)?;
    let cpi = CpiContext::new(
        anchor_lang::system_program::ID,
        anchor_lang::system_program::Transfer {
            from: ctx.accounts.user.to_account_info(),
            to: ctx.accounts.config.to_account_info(),
        },
    );
    anchor_lang::system_program::transfer(cpi, price)?;

    let now = Clock::get()?.unix_timestamp;
    let sub = &mut ctx.accounts.subscription;
    sub.user = ctx.accounts.user.key();
    sub.bump = ctx.bumps.subscription;
    let start = sub.expires_at.max(now);
    sub.expires_at = start.checked_add(days as i64 * SECONDS_PER_DAY).ok_or(OracleError::Overflow)?;
    sub.total_paid = sub.total_paid.checked_add(price).ok_or(OracleError::Overflow)?;
    let config = &mut ctx.accounts.config;
    config.total_days_sold = config.total_days_sold.checked_add(days as u64).ok_or(OracleError::Overflow)?;
    emit!(Subscribed { user: sub.user, days, paid: price, expires_at: sub.expires_at });
    Ok(())
}
