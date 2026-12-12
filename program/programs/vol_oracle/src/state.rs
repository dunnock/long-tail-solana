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
