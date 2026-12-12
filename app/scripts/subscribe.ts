// Subscribe from the command line (same instruction the UI sends).
//   KEYPAIR=~/.config/solana/id.json DAYS=7 npx tsx scripts/subscribe.ts
import { Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { connection, fetchSubscription, subscribeIx } from "../lib/oracle";
import { loadKeypair } from "./common";

async function main() {
  const conn = connection();
  const kp = loadKeypair(process.env.KEYPAIR ?? "~/.config/solana/id.json");
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(subscribeIx(kp.publicKey, Number(process.env.DAYS ?? 7))), [kp]);
  const sub = await fetchSubscription(kp.publicKey, conn);
  console.log("subscribed", sig, sub && { ...sub, expires: new Date(sub.expiresAt * 1000).toISOString() });
}
main().catch((e) => { console.error(e); process.exit(1); });
