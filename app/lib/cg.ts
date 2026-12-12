// Server-side CoinGecko client (the key never reaches the browser).
import "server-only";

const PLAN = process.env.COINGECKO_API_PLAN || "pro";
const BASE = PLAN === "pro" ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
const HEADER = PLAN === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";

export async function cg<T = unknown>(path: string, params: Record<string, string | number> = {}, revalidate = 300): Promise<T> {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new Error("COINGECKO_API_KEY is not set");
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const res = await fetch(`${BASE}${path}${qs ? "?" + qs : ""}`, {
    headers: { [HEADER]: key, accept: "application/json" },
    next: { revalidate },
  });
  if (!res.ok) throw new Error(`CoinGecko ${res.status} on ${path}`);
  return res.json() as Promise<T>;
}

type Ohlcv = { data: { attributes: { ohlcv_list: number[][] } } };

/** Hourly OHLCV, newest first, up to `pages` x 1000 hours. */
export async function hourlyRows(pool: string, pages = 2): Promise<number[][]> {
  const rows: number[][] = [];
  let before: number | undefined;
  for (let i = 0; i < pages; i++) {
    const params: Record<string, string | number> = { aggregate: 1, limit: 1000, currency: "usd" };
    if (before) params.before_timestamp = before;
    const d = await cg<Ohlcv>(`/onchain/networks/solana/pools/${pool}/ohlcv/hour`, params, 600);
    const page = d.data.attributes.ohlcv_list;
    if (!page.length) break;
    rows.push(...page);
    before = Math.min(...page.map((r) => r[0]));
    if (page.length < 1000) break;
  }
  return rows;
}
