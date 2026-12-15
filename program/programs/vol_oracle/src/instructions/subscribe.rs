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
    let user = ctx.accounts.user.key();
    let bump = ctx.bumps.subscription;
    pay_and_extend(&ctx.accounts.user, &mut ctx.accounts.config, &mut ctx.accounts.subscription, user, bump, days)
}

#[derive(Accounts)]
#[instruction(beneficiary: Pubkey)]
pub struct SubscribeFor<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = payer, space = 8 + Subscription::INIT_SPACE,
              seeds = [SUB_SEED, beneficiary.as_ref()], bump)]
    pub subscription: Account<'info, Subscription>,
    pub system_program: Program<'info, System>,
}

/// Same as `subscribe`, paid by `payer` for `beneficiary`: e.g. an AMM team buying a
/// subscription for its program's PDA, which then signs `vol_range` CPIs.
pub fn handle_subscribe_for(ctx: Context<SubscribeFor>, beneficiary: Pubkey, days: u16) -> Result<()> {
    let bump = ctx.bumps.subscription;
    pay_and_extend(&ctx.accounts.payer, &mut ctx.accounts.config, &mut ctx.accounts.subscription, beneficiary, bump, days)
}

fn pay_and_extend<'info>(
    payer: &Signer<'info>,
    config: &mut Account<'info, Config>,
    sub: &mut Account<'info, Subscription>,
    user: Pubkey,
    bump: u8,
    days: u16,
) -> Result<()> {
    require!(days >= 1 && days <= MAX_DAYS, OracleError::BadDays);
    let price = config.price_per_day.checked_mul(days as u64).ok_or(OracleError::Overflow)?;
    let cpi = CpiContext::new(
        anchor_lang::system_program::ID,
        anchor_lang::system_program::Transfer { from: payer.to_account_info(), to: config.to_account_info() },
    );
    anchor_lang::system_program::transfer(cpi, price)?;

    let now = Clock::get()?.unix_timestamp;
    sub.user = user;
    sub.bump = bump;
    let start = sub.expires_at.max(now);
    sub.expires_at = start.checked_add(days as i64 * SECONDS_PER_DAY).ok_or(OracleError::Overflow)?;
    sub.total_paid = sub.total_paid.checked_add(price).ok_or(OracleError::Overflow)?;
    config.total_days_sold = config.total_days_sold.checked_add(days as u64).ok_or(OracleError::Overflow)?;
    emit!(Subscribed { user, days, paid: price, expires_at: sub.expires_at });
    Ok(())
}
