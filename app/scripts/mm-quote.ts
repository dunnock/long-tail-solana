// Market-maker quotes from the oracle (dry run: prints the orders, places nothing).
//   npx tsx scripts/mm-quote.ts <pool> [k=2] [mid]
// Reads the pool's HourFeed (next-hour sigma: EWMA and market-corrected EWMA) and VolFeed (tier, flags) from devnet.
// Without [mid] it takes the pool's current USD price from CoinGecko (COINGECKO_API_KEY in the env); pass the mid in
// your venue's quote currency when that is not USD.
import { PublicKey } from "@solana/web3.js";
import { connection, fetchFeed, fetchHour, TIERS } from "../lib/oracle";
import { hourSigma, quote } from "../lib/mm";

/** Current pool price from CoinGecko (the lib/cg.ts client is server-only, so a plain fetch here). */
async function poolPrice(pool: string): Promise<number> {
  const pro = (process.env.COINGECKO_API_PLAN || "pro") === "pro";
  const r = await fetch(`https://${pro ? "pro-api" : "api"}.coingecko.com/api/v3/onchain/networks/solana/pools/${pool}`,
    { headers: { [pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"]: process.env.COINGECKO_API_KEY ?? "" } });
  if (!r.ok) throw new Error(`CoinGecko ${r.status}: pass the mid price as the third argument`);
  return Number((await r.json()).data.attributes.base_token_price_usd);
}

async function main() {
  const [poolArg, kArg = "2", midArg] = process.argv.slice(2);
  if (!poolArg) throw new Error("usage: mm-quote.ts <pool> [k] [mid]");
  const pool = new PublicKey(poolArg), k = Number(kArg), conn = connection();
  const [hour, feed] = await Promise.all([fetchHour(pool, conn), fetchFeed(pool, conn)]);
  const now = Math.floor(Date.now() / 1000);
  if (!feed || now - feed.updatedAt > 3 * 3600) throw new Error("no fresh VolFeed (risk tier unknown): pull quotes");
  if (TIERS[feed.tier] === "D") throw new Error("tier D (phantom or honeypot pool): pull quotes");
  const mid = midArg ? Number(midArg) : await poolPrice(poolArg);
  const sMc = hourSigma(hour, now, "mc_ewma"), sEw = hourSigma(hour, now, "ewma");
  if (sMc === null || sEw === null) throw new Error("no fresh hour feed (needs an active subscription for the publisher to write it)");
  console.log(`mid ${mid}  sigma next hour: EWMA ${sEw} bp, market-corrected EWMA ${sMc} bp (fit ${new Date(hour!.fittedAt * 1000).toISOString().slice(0, 10)})`);
  for (const [name, s] of [["market-corrected EWMA", sMc], ["EWMA", sEw]] as const) {
    const q = quote(mid, s, k);
    console.log(`${name.padEnd(22)} ±${(q.halfSpreadBps / 100).toFixed(2)}%  bid ${q.bid.toPrecision(6)}  ask ${q.ask.toPrecision(6)}`);
  }
  // placeOrders(venue, q.bid, q.ask, size): your venue's SDK (Phoenix, OpenBook, a CEX) goes here; re-quote every hour
  // (the feed's cadence) and whenever the mid moves by more than the half-spread.
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
