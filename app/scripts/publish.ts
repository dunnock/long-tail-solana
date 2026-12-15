// Publish the engine snapshot to VolFeed PDAs.
//   PUBLISHER_KEYPAIR=~/.config/solana/long-tail/publisher.json MAX_FEEDS=25 npx tsx scripts/publish.ts
// Publishes the MAX_FEEDS largest non-phantom pools plus a few flagged ones (so consumers see tier D in action).
// Hour feeds (HourFeed: next-hour sigma by EWMA and by the market-corrected EWMA, both in one publish_hour call) are
// published for the same real pools only while at least one subscription is active onchain;
// FORCE_MODEL_PUBLISH=1 overrides that (e.g. for a demo).
import fs from "node:fs";
import path from "node:path";
import { PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { connection, fetchActiveSubscriptions, fetchConfig, publishIx, publishHourIx, MODEL_IDS } from "../lib/oracle";
import type { Snapshot, PoolRec } from "../lib/types";
import { DATA_DIR, loadKeypair } from "./common";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bps = (x: number | null) => (x === null ? 0 : Math.min(4_294_967_295, Math.round(x * 10_000)));
const TIER: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };

/** Pools that get an hour feed: the selected real pools with both next-hour sigmas (the model was never tested on phantom/wash pools). */
export function hourPools(pools: PoolRec[]): PoolRec[] {
  return pools.filter((p) => (p.sigma_1h_ewma ?? 0) > 0 && (p.sigma_1h_mc_ewma ?? 0) > 0
    && !p.flags?.phantom_reserve && !p.flags?.wash_volume);
}

/** The hour feed is published only while someone pays for it (or when forced). */
export function shouldPublishModel(activeSubscriptions: number, force = process.env.FORCE_MODEL_PUBLISH === "1"): boolean {
  return force || activeSubscriptions > 0;
}

async function sendPaced(conn: ReturnType<typeof connection>, kp: ReturnType<typeof loadKeypair>,
  batches: { label: string; ixs: TransactionInstruction[] }[]): Promise<number> {
  let ok = 0;
  for (const b of batches) {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }), ...b.ixs);
    // the public devnet RPC rate-limits: pace the batches and retry with backoff
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const sig = await sendAndConfirmTransaction(conn, tx, [kp], { commitment: "confirmed" });
        ok += b.ixs.length;
        console.log(`published ${b.label}  ${sig}`);
        break;
      } catch (e) {
        console.error(`publish attempt ${attempt + 1} failed`, b.label, (e as Error).message.slice(0, 120));
        await sleep(2_000 * 2 ** attempt);
      }
    }
    await sleep(Number(process.env.PACE_MS ?? 1_500));
  }
  return ok;
}

export function select(pools: PoolRec[], max: number, flagged: number): PoolRec[] {
  const real = pools.filter((p) => !p.flags.phantom_reserve && !p.flags.wash_volume && p.sigma["24h"] !== null);
  const bad = pools.filter((p) => p.flags.phantom_reserve || p.flags.wash_volume);
  return [...real.slice(0, max), ...bad.slice(0, flagged)];
}

async function main() {
  const conn = connection(process.env.RPC_URL);
  const kp = loadKeypair(process.env.PUBLISHER_KEYPAIR ?? "~/.config/solana/long-tail/publisher.json");
  const cfg = await fetchConfig(conn);
  if (!cfg) throw new Error("program config not initialised (run scripts/init.ts)");
  if (cfg.publisher !== kp.publicKey.toBase58()) throw new Error(`keypair ${kp.publicKey.toBase58()} is not the publisher ${cfg.publisher}`);
  const snap: Snapshot = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "snapshot.json"), "utf8"));
  const pools = select(snap.pools, Number(process.env.MAX_FEEDS ?? 25), Number(process.env.FLAGGED_FEEDS ?? 3));
  // 3 publishes per transaction keeps us well under the size limit
  const batches = [];
  for (let i = 0; i < pools.length; i += 3) {
    const chunk = pools.slice(i, i + 3);
    batches.push({
      label: chunk.map((p) => p.symbol).join(", "),
      ixs: chunk.map((p) => publishIx(kp.publicKey, new PublicKey(p.pool), {
        base_mint: new PublicKey(p.base_mint), sigma_1h_bps: bps(p.sigma["1h"]), sigma_24h_bps: bps(p.sigma["24h"]),
        sigma_7d_bps: bps(p.sigma["7d"]), haircut_bps: Math.min(10_000, bps(p.haircut ?? 1)),
        k99_x100: Math.round(p.k99 * 100), tier: TIER[p.tier], model: MODEL_IDS[p.model["24h"]] ?? 0,
        flags: p.flags_mask & 0xffff, reserve_usd: BigInt(Math.max(0, Math.round(p.risk.reserve_usd))),
      })),
    });
  }
  const ok = await sendPaced(conn, kp, batches);

  // hour feeds (EWMA + market-corrected EWMA, one call per pool): only while at least one subscription is active
  const subs = await fetchActiveSubscriptions(Math.floor(Date.now() / 1000), conn);
  const hp = hourPools(pools);
  if (!shouldPublishModel(subs.length)) {
    console.log("no active subscription: hour feeds not published");
  } else if (!snap.model?.fitted_at) {
    console.log("snapshot has no fitted model: hour feeds not published");
  } else {
    const fittedAt = BigInt(snap.model.fitted_at);
    const hb = [];
    for (let i = 0; i < hp.length; i += 3) {
      const chunk = hp.slice(i, i + 3);
      hb.push({
        label: "hour " + chunk.map((p) => p.symbol).join(", "),
        ixs: chunk.map((p) => publishHourIx(kp.publicKey, new PublicKey(p.pool), {
          ewma_1h_bps: Math.max(1, bps(p.sigma_1h_ewma!)), mc_ewma_1h_bps: Math.max(1, bps(p.sigma_1h_mc_ewma!)),
          fitted_at: fittedAt,
        })),
      });
    }
    const okHour = await sendPaced(conn, kp, hb);
    console.log(`${okHour}/${hp.length} hour feeds published (${subs.length} active subscriptions)`);
  }
  console.log(`${ok}/${pools.length} feeds published; publisher balance ${(await conn.getBalance(kp.publicKey)) / 1e9} SOL`);
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
