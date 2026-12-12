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
};
export type Snapshot = { generated_at: number; pools: PoolRec[]; flag_bits: Record<string, number>; attribution: string };
export type SeriesRow = { t: number; price: number | null; sigma24_forecast: number | null; sigma24_realised: number | null; volume: number | null };
export type PoolDetail = PoolRec & { series: SeriesRow[] };
