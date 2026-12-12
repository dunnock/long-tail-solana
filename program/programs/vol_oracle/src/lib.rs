pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("HVoW5J54MRsQsEkEWHcT9NNcKREKLRWADNLAB6iMwUJt");

/// Long Tail: volatility and liquidity-risk feeds for long-tail Solana pools, computed
/// off-chain from CoinGecko onchain OHLCV and published here; SOL subscriptions for the API.
#[program]
pub mod vol_oracle {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, price_per_day: u64, publisher: Pubkey) -> Result<()> {
        instructions::admin::handle_initialize(ctx, price_per_day, publisher)
    }

    pub fn set_config(ctx: Context<Admin>, price_per_day: u64, publisher: Pubkey) -> Result<()> {
        instructions::admin::handle_set_config(ctx, price_per_day, publisher)
    }

    pub fn withdraw(ctx: Context<Admin>, amount: u64) -> Result<()> {
        instructions::admin::handle_withdraw(ctx, amount)
    }

    pub fn subscribe(ctx: Context<Subscribe>, days: u16) -> Result<()> {
        instructions::subscribe::handle_subscribe(ctx, days)
    }

    pub fn publish(ctx: Context<Publish>, pool: Pubkey, values: FeedValues) -> Result<()> {
        instructions::publish::handle_publish(ctx, pool, values)
    }

    pub fn quote(ctx: Context<Quote>, pool: Pubkey, collateral_value: u64) -> Result<u64> {
        instructions::quote::handle_quote(ctx, pool, collateral_value)
    }
}
