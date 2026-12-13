use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";
#[constant]
pub const SUB_SEED: &[u8] = b"sub";
#[constant]
pub const FEED_SEED: &[u8] = b"feed";

pub const SECONDS_PER_DAY: i64 = 86_400;
pub const MAX_DAYS: u16 = 366;
/// a feed older than this is stale: `quote` refuses it
pub const MAX_FEED_AGE_SECS: i64 = 3 * 3_600;
pub const BPS: u64 = 10_000;
#[constant]
pub const MODEL_SEED: &[u8] = b"model";
