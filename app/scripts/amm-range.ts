// Ask the oracle for a vol-scaled liquidity range, as a subscribed keeper would.
// The transaction is signed by the keypair and simulated with signature verification on;
// vol_range answers only if that key has a live Subscription PDA.
//   KEYPAIR=~/.config/solana/id.json npx tsx scripts/amm-range.ts <pool> [k=2.0] [tick_spacing=64] [current_tick]
import { TransactionMessage, VersionedTransaction, PublicKey } from "@solana/web3.js";
import { connection, decodeVolRange, volRangeIx, TIERS } from "../lib/oracle";
import { loadKeypair } from "./common";

async function main() {
  const [poolArg, kArg = "2", spacingArg = "64", tickArg] = process.argv.slice(2);
  if (!poolArg) throw new Error("usage: amm-range.ts <pool> [k] [tick_spacing] [current_tick]");
  const kp = loadKeypair(process.env.KEYPAIR ?? "~/.config/solana/id.json");
  const conn = connection();
  const params = {
    horizon: 1, k_x100: Math.round(Number(kArg) * 100), min_half_width_bps: 100, max_half_width_bps: 5_000,
    tick_spacing: Number(spacingArg),
  };
  const { blockhash } = await conn.getLatestBlockhash();
  const msg = new TransactionMessage({
    payerKey: kp.publicKey, recentBlockhash: blockhash, instructions: [volRangeIx(kp.publicKey, new PublicKey(poolArg), params)],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([kp]);
  const res = await conn.simulateTransaction(tx, { sigVerify: true });
  if (res.value.err) {
    const why = (res.value.logs ?? []).find((l) => l.includes("Error Message")) ?? JSON.stringify(res.value.err);
    throw new Error(`refused: ${why.replace(/.*Error Message: /, "")}`);
  }
  const rd = res.value.returnData?.data?.[0];
  if (!rd) throw new Error("no return data");
  const r = decodeVolRange(Buffer.from(rd, "base64"));
  console.log(`sigma 24h ${r.sigmaBps} bp, tier ${TIERS[r.tier]}, feed updated ${new Date(r.updatedAt * 1000).toISOString()}`);
  console.log(`half-width ±${(r.halfWidthBps / 100).toFixed(2)}% of log price = ±${r.tickHalfWidth} ticks`);
  if (tickArg !== undefined) {
    const s = params.tick_spacing, c = Math.floor(Number(tickArg) / s) * s;
    console.log(`range around tick ${c}: [${c - r.tickHalfWidth}, ${c + r.tickHalfWidth}]`);
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
