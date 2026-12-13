export type Hz = "1h" | "24h" | "7d";
export type PoolRec = {
  pool: string; name: string; symbol: string; dex: string; base_mint: string; quote_symbol?: string;
  image?: string | null; source: string; age_days: number | null; price_usd: number | null; as_of: string;
  hours_of_history: number; sigma: Record<Hz, number | null>; sigma_annual: Record<Hz, number | null>;
  sigma_by_model: Record<Hz, Record<string, number | null>>; model: Record<Hz, string>;
  k99: number; haircut: number | null; haircut_size_usd: number; slippage: Record<string, number | null>;
  tier: "A" | "B" | "C" | "D"; flags: Record<string, boolean>; flags_mask: number;
  risk: {
    reserve_usd: number; volume_24h_usd: number; fdv_usd: number | null; trades_24h: number; turnover: number | null;
    gt_score?: number | null; gt_score_details?: Record<string, number> | null; top10_pct?: number | null;
    holders?: number | null; mint_authority?: string; freeze_authority?: string; is_honeypot?: string;
    dev_holding_pct?: number | null;
  };
  // BTC/SOL/news model (engine/longtail/harx.py); absent in snapshots made before it existed
  sigma_model?: { "1h": number | null; "24h": number | null };
  news_hours_ago?: number | null;
  model_inputs?: { btc_1h: number | null; sol_1h: number | null };
};
export type Snapshot = {
  generated_at: number; pools: PoolRec[]; flag_bits: Record<string, number>; attribution: string;
  model?: { fitted_at: number | null; lags: number | null };
};
export type SeriesRow = {
  t: number; price: number | null; sigma24_forecast: number | null; sigma24_realised: number | null; volume: number | null;
  sigma1_ewma?: number | null; sigma1_model?: number | null;
};
export type PoolDetail = PoolRec & { series: SeriesRow[] };

// quotes.json (engine/longtail/quotes.py): 24h bid/ask bands per pool
export type Side = { max: number; max_t: number; min: number; min_t: number; last: number; last_t: number; n: number; usd: number };
export type Best = { max: number; max_t: number; max_venue: string; min: number; min_t: number; min_venue: string; last: number; last_venue: string };
export type QuoteRec = {
  symbol: string; coin_id?: string;
  dex: { ask: Side | null; bid: Side | null; trades: number; covers_hours: number; complete_24h: boolean; source: string; error?: string };
  cex?: {
    best_bid?: Best | null; best_ask?: Best | null; consolidated_spread_bps?: number | null; samples?: number; covers_hours?: number; source?: string; error?: string;
    exchanges?: { name: string; bid_max: number; bid_min: number; ask_max: number; ask_min: number; bid: number | null; ask: number | null; spread_pct: number | null; vol_usd: number; n: number }[];
  };
};
export type Quotes = { generated_at: number; window_hours: number; pools: Record<string, QuoteRec> };
