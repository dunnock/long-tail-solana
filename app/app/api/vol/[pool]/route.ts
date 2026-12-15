// GET  /api/vol/<pool>            -> public: the published snapshot record (if tracked)
// POST /api/vol/<pool>            -> subscribers: live recompute for ANY Solana pool, plus the 24h DEX/CEX
//                                     bid/ask bands (quotes_24h) when the quotes collector tracks the pool
//      body {wallet, ts, signature} where signature = wallet.signMessage(authMessage(pool, ts)), base58
import { PublicKey } from "@solana/web3.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { cg, hourlyRows } from "@/lib/cg";
import { verifySigned, MAX_SKEW_SECS } from "@/lib/auth";
import { fetchSubscription } from "@/lib/oracle";
import { latestSigma, toBars, annualise, HORIZONS, type Horizon } from "@/lib/vol";
import { poolFlags, haircut, tier, slippage, flagsMask } from "@/lib/risk";

type Ctx = { params: Promise<{ pool: string }> };
const DATA = path.join(process.cwd(), "public", "data");
const ATTRIBUTION = "Data: CoinGecko API (GeckoTerminal onchain data)";

/** 24h bid/ask bands from the quotes collector (engine `longtail quotes`), if it tracks this pool. */
async function quoteBands(pool: string) {
  try {
    const q = JSON.parse(await readFile(path.join(DATA, "quotes.json"), "utf8"));
    const rec = q.pools?.[pool];
    return rec ? { ...rec, generated_at: q.generated_at, age_s: Math.round(Date.now() / 1000 - q.generated_at) } : null;
  } catch {
    return null;
  }
}

async function calibration() {
  try {
    return JSON.parse(await readFile(path.join(DATA, "calibration.json"), "utf8"));
  } catch {
    return null;
  }
}

function validPool(p: string) {
  try { new PublicKey(p); return true; } catch { return false; }
}

export async function GET(_req: Request, { params }: Ctx) {
  const { pool } = await params;
  if (!validPool(pool)) return Response.json({ error: "not a Solana address" }, { status: 400 });
  try {
    const d = JSON.parse(await readFile(path.join(DATA, "pools", `${pool}.json`), "utf8"));
    delete d.series;
    return Response.json({ ...d, attribution: ATTRIBUTION, live: false });
  } catch {
    return Response.json({ error: "pool not in the published universe; subscribers can POST for a live analysis" }, { status: 404 });
  }
}

// In-memory guards (per server instance): each signature is accepted once, and each wallet
// gets at most RATE_MAX live recomputes per minute (every one costs CoinGecko calls).
const usedSigs = new Map<string, number>();
const recent = new Map<string, number[]>();
const RATE_MAX = 20;

function guard(wallet: string, signature: string, now: number): string | null {
  for (const [s, t] of usedSigs) if (now - t > MAX_SKEW_SECS * 2) usedSigs.delete(s);
  if (usedSigs.has(signature)) return "signature already used";
  const hits = (recent.get(wallet) ?? []).filter((t) => now - t < 60);
  if (hits.length >= RATE_MAX) return "rate limit: 20 requests per minute per wallet";
  usedSigs.set(signature, now);
  recent.set(wallet, [...hits, now]);
  return null;
}

export async function POST(req: Request, ctx: Ctx) {
  try {
    return await live(req, ctx);
  } catch (e) {
    return Response.json({ error: `upstream error: ${(e as Error).message}` }, { status: 502 });
  }
}

async function live(req: Request, { params }: Ctx) {
  const { pool } = await params;
  if (!validPool(pool)) return Response.json({ error: "not a Solana address" }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const signature = String(body.signature ?? "");
  const auth = verifySigned(String(body.wallet ?? ""), pool, Number(body.ts), signature);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: 401 });
  const blocked = guard(auth.pk.toBase58(), signature, Date.now() / 1000);
  if (blocked) return Response.json({ error: blocked }, { status: 429 });
  const sub = await fetchSubscription(auth.pk);
  const now = Math.floor(Date.now() / 1000);
  if (!sub || sub.expiresAt <= now)
    return Response.json({ error: "no active subscription for this wallet", subscription: sub }, { status: 402 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const poolRes = await cg<any>(`/onchain/networks/solana/pools/${pool}`, { include: "base_token" }, 300);
  const attrs = poolRes.data.attributes;
  const baseId: string = poolRes.data.relationships?.base_token?.data?.id ?? "";
  const mint = baseId.replace(/^solana_/, "");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const info = mint ? await cg<any>(`/onchain/networks/solana/tokens/${mint}/info`, {}, 6 * 3600).then((d) => d.data.attributes).catch(() => null) : null;
  const lastClosed = Math.floor(now / 3600) * 3600 - 3600;
  const bars = toBars(await hourlyRows(pool, 8), lastClosed).filter((b) => b.t <= lastClosed);
  const sigmaByModel = latestSigma(bars);
  const calib = await calibration();
  // same fallback as the engine: a horizon without a calibration uses the 24h pick
  const model = (hz: Horizon) => (calib?.horizons?.[hz]?.picked_model ?? calib?.horizons?.["24h"]?.picked_model ?? "ewma") as "ewma";
  const k99 = calib?.horizons?.["24h"]?.k99_design ?? 2.576;
  const sigma = Object.fromEntries((Object.keys(HORIZONS) as Horizon[]).map((hz) => [hz, sigmaByModel[hz][model(hz)]]));
  const ageDays = attrs.pool_created_at ? (Date.now() - Date.parse(attrs.pool_created_at)) / 864e5 : null;
  const rf = poolFlags(attrs, info, ageDays);
  const reserve = Number(rf.details.reserve_usd) || 0;
  return Response.json({
    pool, name: attrs.name, base_mint: mint, as_of: bars.length ? bars[bars.length - 1].t : null,
    hours_of_history: bars.length, sigma,
    sigma_annual: Object.fromEntries(Object.entries(sigma).map(([hz, v]) => [hz, v === null ? null : annualise(v, hz as Horizon)])),
    sigma_by_model: sigmaByModel, model: Object.fromEntries((Object.keys(HORIZONS) as Horizon[]).map((hz) => [hz, model(hz)])),
    k99, haircut: haircut(sigma["24h"], k99, reserve), haircut_size_usd: 10_000,
    slippage: Object.fromEntries([1_000, 10_000, 100_000].map((s) => [s, slippage(s, reserve)])),
    tier: tier(sigma["24h"], reserve, rf.flags), flags: rf.flags, flags_mask: flagsMask(rf.flags), risk: rf.details,
    quotes_24h: await quoteBands(pool),
    subscription_expires_at: sub.expiresAt, live: true, attribution: ATTRIBUTION,
  });
}
