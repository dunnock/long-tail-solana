use anchor_lang::prelude::*;

/// Global settings; also holds the subscription payments (the treasury).
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub authority: Pubkey,
    pub publisher: Pubkey,
    pub price_per_day: u64,
    pub total_days_sold: u64,
    pub feeds: u32,
    pub bump: u8,
}

/// One per wallet: seeds [b"sub", user]. Anyone can check `expires_at` onchain.
#[account]
#[derive(InitSpace)]
pub struct Subscription {
    pub user: Pubkey,
    pub expires_at: i64,
    pub total_paid: u64,
    pub bump: u8,
}

/// Risk numbers per pool: seeds [b"feed", pool]. Sigmas are in basis points of price
/// over the horizon (not annualised).
#[account]
#[derive(InitSpace)]
pub struct VolFeed {
    pub pool: Pubkey,
    pub base_mint: Pubkey,
    pub sigma_1h_bps: u32,
    pub sigma_24h_bps: u32,
    pub sigma_7d_bps: u32,
    /// collateral haircut for a 24h liquidation horizon at the reference size
    pub haircut_bps: u16,
    /// out-of-sample 99% |z| multiplier x100
    pub k99_x100: u16,
    /// 0 = A .. 3 = D
    pub tier: u8,
    /// 0 = ewma, 1 = close-to-close, 2 = parkinson, 3 = garman-klass
    pub model: u8,
    /// risk flag bits, see engine/longtail/risk.py FLAG_BITS
    pub flags: u16,
    pub reserve_usd: u64,
    pub updated_at: i64,
    pub slot: u64,
    pub updates: u32,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct FeedValues {
    pub base_mint: Pubkey,
    pub sigma_1h_bps: u32,
    pub sigma_24h_bps: u32,
    pub sigma_7d_bps: u32,
    pub haircut_bps: u16,
    pub k99_x100: u16,
    pub tier: u8,
    pub model: u8,
    pub flags: u16,
    pub reserve_usd: u64,
}

#[event]
pub struct Subscribed {
    pub user: Pubkey,
    pub days: u16,
    pub paid: u64,
    pub expires_at: i64,
}

#[event]
pub struct Published {
    pub pool: Pubkey,
    pub sigma_24h_bps: u32,
    pub haircut_bps: u16,
    pub tier: u8,
    pub flags: u16,
}

/// Parameters of `vol_range`: half-width = k * sigma(horizon), clamped to [min, max] bps.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct RangeParams {
    /// 0 = 1h, 1 = 24h, 2 = 7d: match it to how often the AMM re-centres its range
    pub horizon: u8,
    /// multiplier x100 (200 = 2.00 sigma)
    pub k_x100: u16,
    pub min_half_width_bps: u32,
    pub max_half_width_bps: u32,
    /// the CLMM's tick spacing; the tick half-width is rounded up to a multiple of it
    pub tick_spacing: u16,
}

/// Returned by `vol_range`. The range is symmetric in log price:
/// [P * e^-w, P * e^+w] with w = half_width_bps / 10_000, i.e. current tick -/+ tick_half_width.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq)]
pub struct VolRange {
    pub half_width_bps: u32,
    pub tick_half_width: i32,
    pub sigma_bps: u32,
    pub tier: u8,
    pub flags: u16,
    pub updated_at: i64,
}

/// Next-hour volatility from the off-chain BTC/SOL/news model (engine/longtail/harx.py):
/// seeds [b"model", pool]. Published only while at least one subscription is active.
/// Sigmas are in basis points of price over the horizon (not annualised).
#[account]
#[derive(InitSpace)]
pub struct ModelFeed {
    pub pool: Pubkey,
    /// next-hour sigma: the model's main output (hold-out results: app /calibration, model.json)
    pub sigma_1h_bps: u32,
    /// next-24h sigma from the model's recursion (experimental; VolFeed keeps the calibrated 24h sigma)
    pub sigma_24h_bps: u32,
    /// the model's own next-hour forecasts for BTC and SOL (inputs, for transparency)
    pub btc_sigma_1h_bps: u32,
    pub sol_sigma_1h_bps: u32,
    /// hours since the last coin-specific CoinGecko news item; u16::MAX = none in the last ~2 days
    pub news_age_h: u16,
    /// lags N of the fitted model
    pub lags: u8,
    /// when the coefficients were fitted (unix s)
    pub fitted_at: i64,
    pub updated_at: i64,
    pub slot: u64,
    pub updates: u32,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ModelValues {
    pub sigma_1h_bps: u32,
    pub sigma_24h_bps: u32,
    pub btc_sigma_1h_bps: u32,
    pub sol_sigma_1h_bps: u32,
    pub news_age_h: u16,
    pub lags: u8,
    pub fitted_at: i64,
}

#[event]
pub struct ModelPublished {
    pub pool: Pubkey,
    pub sigma_1h_bps: u32,
    pub sigma_24h_bps: u32,
    pub news_age_h: u16,
}
