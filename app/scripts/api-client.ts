// Call the subscriber API with a keypair file (what a bot or another backend would do).
//   KEYPAIR=~/.config/solana/id.json API=http://localhost:3000 npx tsx scripts/api-client.ts <pool>
import nacl from "tweetnacl";
import bs58 from "bs58";
import { authMessage } from "../lib/auth";
import { loadKeypair } from "./common";

async function main() {
  const pool = process.argv[2];
  if (!pool) throw new Error("usage: api-client.ts <pool address>");
  const kp = loadKeypair(process.env.KEYPAIR ?? "~/.config/solana/id.json");
  const ts = Math.floor(Date.now() / 1000);
  const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(authMessage(pool, ts)), kp.secretKey));
  const res = await fetch(`${process.env.API ?? "http://localhost:3000"}/api/vol/${pool}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet: kp.publicKey.toBase58(), ts, signature }),
  });
  console.log(res.status, JSON.stringify(await res.json(), null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
