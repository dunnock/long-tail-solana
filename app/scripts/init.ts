// One-time: create the Config PDA (treasury) on the cluster.
//   AUTHORITY_KEYPAIR=~/.config/solana/id.json PUBLISHER=<pubkey> PRICE_LAMPORTS_PER_DAY=10000000 npx tsx scripts/init.ts
import { PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { connection, fetchConfig, initializeIx } from "../lib/oracle";
import { loadKeypair } from "./common";

async function main() {
  const conn = connection();
  const authority = loadKeypair(process.env.AUTHORITY_KEYPAIR ?? "~/.config/solana/id.json");
  const publisher = new PublicKey(process.env.PUBLISHER ?? authority.publicKey.toBase58());
  const price = BigInt(process.env.PRICE_LAMPORTS_PER_DAY ?? "10000000");
  const existing = await fetchConfig(conn);
  if (existing) { console.log("config exists:", existing); return; }
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(initializeIx(authority.publicKey, price, publisher)), [authority]);
  console.log("initialized", sig, await fetchConfig(conn));
}
main().catch((e) => { console.error(e); process.exit(1); });
