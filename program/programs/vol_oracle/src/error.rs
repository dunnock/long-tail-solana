use anchor_lang::prelude::*;

#[error_code]
pub enum OracleError {
    #[msg("Only the config authority can do this")]
    Unauthorized,
    #[msg("Only the configured publisher can publish feeds")]
    NotPublisher,
    #[msg("Days must be between 1 and 366")]
    BadDays,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Bad feed value (haircut <= 10000 bps, tier <= 3; model: sigma_1h > 0, lags > 0, fitted_at not in the future)")]
    BadFeedValue,
    #[msg("Withdrawal would leave the treasury below rent exemption")]
    InsufficientFunds,
    #[msg("Vol feed is stale")]
    StaleFeed,
    #[msg("Pool is tier D: not accepted as collateral")]
    TierD,
    #[msg("Feed account does not match the pool")]
    WrongFeed,
    #[msg("No active subscription for this signer")]
    SubscriptionExpired,
    #[msg("Range params: horizon 0..=2, k_x100 > 0, tick_spacing > 0, min <= max")]
    BadRangeParams,
}
