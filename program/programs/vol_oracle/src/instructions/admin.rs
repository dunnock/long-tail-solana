use anchor_lang::{prelude::*, solana_program::bpf_loader_upgradeable};

use crate::{constants::*, error::OracleError, state::Config};

/// Only the program's upgrade authority can create the Config: otherwise anyone could
/// front-run `initialize` after deploy and take the treasury and the publisher role.
#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(seeds = [crate::ID.as_ref()], bump, seeds::program = bpf_loader_upgradeable::ID,
              constraint = program_data.upgrade_authority_address == Some(authority.key()) @ OracleError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

pub fn handle_initialize(ctx: Context<Initialize>, price_per_day: u64, publisher: Pubkey) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.authority = ctx.accounts.authority.key();
    c.publisher = publisher;
    c.price_per_day = price_per_day;
    c.total_days_sold = 0;
    c.feeds = 0;
    c.bump = ctx.bumps.config;
    Ok(())
}

#[derive(Accounts)]
pub struct Admin<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump,
              has_one = authority @ OracleError::Unauthorized)]
    pub config: Account<'info, Config>,
}

pub fn handle_set_config(ctx: Context<Admin>, price_per_day: u64, publisher: Pubkey) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.price_per_day = price_per_day;
    c.publisher = publisher;
    Ok(())
}

/// Move subscription income to the authority, keeping the config rent-exempt.
pub fn handle_withdraw(ctx: Context<Admin>, amount: u64) -> Result<()> {
    let config = ctx.accounts.config.to_account_info();
    let rent_min = Rent::get()?.minimum_balance(config.data_len());
    let available = config.lamports().checked_sub(rent_min).ok_or(OracleError::InsufficientFunds)?;
    require!(amount <= available, OracleError::InsufficientFunds);
    **config.try_borrow_mut_lamports()? -= amount;
    **ctx.accounts.authority.to_account_info().try_borrow_mut_lamports()? += amount;
    Ok(())
}
