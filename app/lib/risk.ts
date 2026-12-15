// TypeScript port of engine/longtail/risk.py
export const FLAG_BITS: Record<string, number> = {
  mint_authority: 0, freeze_authority: 1, honeypot: 2, concentrated: 3, wash_volume: 4,
  thin: 5, low_gt_score: 6, young: 7, dev_holding: 8, phantom_reserve: 9, issuer_mint: 10, issuer_freeze: 11,
};
export const FLAG_LABEL: Record<string, string> = {
  mint_authority: "Mint authority live (unlisted)", freeze_authority: "Freeze authority live (unlisted)", honeypot: "Honeypot",
  concentrated: "Top-10 hold > 80%", issuer_mint: "Issuer can mint", issuer_freeze: "Issuer can freeze", wash_volume: "Volume > 20x reserve", thin: "Reserve < $50k",
  low_gt_score: "GT score < 30", young: "Pool < 7 days", dev_holding: "Dev holds > 5%",
  phantom_reserve: "Phantom reserve",
};
export const CRITICAL = new Set(["mint_authority", "freeze_authority", "honeypot", "wash_volume", "phantom_reserve"]);
const TURNOVER_MAX = 20, THIN_USD = 50_000, CONCENTRATED_TOP10_PCT = 80;

const num = (x: unknown): number | null => {
  const v = typeof x === "string" && x.trim() !== "" ? Number(x) : typeof x === "number" ? x : NaN;
  return Number.isFinite(v) ? v : null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export function slippage(sizeUsd: number, reserveUsd: number): number | null {
  if (!reserveUsd || reserveUsd <= 0) return null;
  return sizeUsd / (reserveUsd / 2 + sizeUsd);
}

export function poolFlags(pool: Any, info: Any | null, ageDays: number | null) {
  const reserve = num(pool.reserve_in_usd) ?? 0;
  const vol24 = num(pool.volume_usd?.h24) ?? 0;
  const turnover = reserve > 0 ? vol24 / reserve : Infinity;
  const fdv = num(pool.fdv_usd);
  const tx = pool.transactions?.h24 ?? {};
  const trades24 = (tx.buys ?? 0) + (tx.sells ?? 0);
  const flags: Record<string, boolean> = {
    wash_volume: turnover > TURNOVER_MAX,
    phantom_reserve: (fdv !== null && fdv > 0 && reserve >= 0.9 * fdv) || (reserve > 1_000_000 && trades24 < 50),
    thin: reserve < THIN_USD,
    young: ageDays !== null && ageDays < 7,
  };
  const details: Record<string, unknown> = {
    reserve_usd: reserve, volume_24h_usd: vol24, fdv_usd: fdv, trades_24h: trades24,
    turnover: Number.isFinite(turnover) ? turnover : null,
  };
  if (info) {
    const dist = info.holders?.distribution_percentage ?? {};
    const top10 = num(dist.top_10), gt = num(info.gt_score), dev = num(info.developer_holding_percentage);
    const listed = !!info.coingecko_coin_id;
    const mint = info.mint_authority === "yes", freeze = info.freeze_authority === "yes";
    Object.assign(flags, {
      mint_authority: mint && !listed,
      freeze_authority: freeze && !listed,
      issuer_mint: mint && listed,
      issuer_freeze: freeze && listed,
      honeypot: info.is_honeypot === "yes",
      concentrated: top10 !== null && top10 > CONCENTRATED_TOP10_PCT,
      low_gt_score: gt !== null && gt < 30,
      dev_holding: dev !== null && dev > 5,
    });
    Object.assign(details, {
      gt_score: gt, gt_score_details: info.gt_score_details, top10_pct: top10, holders: info.holders?.count,
      mint_authority: info.mint_authority, freeze_authority: info.freeze_authority,
      is_honeypot: info.is_honeypot, dev_holding_pct: dev, coingecko_coin_id: info.coingecko_coin_id ?? null,
    });
  }
  return { flags, details };
}

export const flagsMask = (flags: Record<string, boolean>) =>
  Object.entries(flags).reduce((m, [k, v]) => (v && k in FLAG_BITS ? m | (1 << FLAG_BITS[k]) : m), 0);

export function haircut(sigma24: number | null, k99: number, reserveUsd: number, sizeUsd = 10_000): number | null {
  if (sigma24 === null) return null;
  const move = 1 - Math.exp(-k99 * sigma24);
  const slip = slippage(sizeUsd, reserveUsd);
  if (slip === null) return 1;
  return Math.min(1, move + slip);
}

export function tier(sigma24: number | null, reserveUsd: number, flags: Record<string, boolean>): "A" | "B" | "C" | "D" {
  if (sigma24 === null || [...CRITICAL].some((k) => flags[k])) return "D";
  if (sigma24 < 0.05 && reserveUsd >= 1_000_000) return "A";
  if (sigma24 < 0.1 && reserveUsd >= 250_000 && !flags.concentrated) return "B";
  if (sigma24 < 0.25 && reserveUsd >= THIN_USD) return "C";
  return "D";
}
