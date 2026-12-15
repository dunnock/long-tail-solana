// Vol-scaled market-maker quotes from the oracle's next-hour sigma (HourFeed). Used by scripts/mm-quote.ts and /amm.
import type { HourAcc } from "./oracle";

export type Quote = { bid: number; ask: number; halfSpreadBps: number };
// The hour feed is refreshed hourly. A forecast older than 2 h is for an hour that has passed: treated as no forecast.
export const MAX_AGE_S = 2 * 3600;

/** bid = mid·e^(−s), ask = mid·e^(+s), s = clamp(k·σ1h, min, max) with σ in bps of log price. */
export function quote(mid: number, sigmaBps: number, k: number, minBps = 5, maxBps = 2_500): Quote {
  if (!(mid > 0) || !(sigmaBps > 0) || !(k > 0)) throw new RangeError("mid, sigma and k must be > 0");
  const half = Math.min(maxBps, Math.max(minBps, k * sigmaBps));
  return { bid: mid * Math.exp(-half / 1e4), ask: mid * Math.exp(half / 1e4), halfSpreadBps: half };
}

/** The sigma to quote with: the market-corrected EWMA, or the EWMA, or null when the feed is stale. */
export function hourSigma(h: HourAcc | null, now: number, use: "mc_ewma" | "ewma" = "mc_ewma"): number | null {
  if (!h || now - h.updatedAt > MAX_AGE_S) return null;
  return use === "mc_ewma" ? h.mcEwma1hBps : h.ewma1hBps;
}
