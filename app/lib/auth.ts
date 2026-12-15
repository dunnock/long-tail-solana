// Wallet-signed requests: the caller proves it owns a wallet with a live Subscription PDA.
import nacl from "tweetnacl";
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";

export const MAX_SKEW_SECS = 300;
export const authMessage = (pool: string, ts: number) => `Long Tail API\npool:${pool}\nts:${ts}`;

export type AuthResult = { ok: true; pk: PublicKey } | { ok: false; error: string };

export function verifySigned(wallet: string, pool: string, ts: number, signatureB58: string, now = Date.now() / 1000): AuthResult {
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_SKEW_SECS) return { ok: false, error: "stale or missing ts" };
  let pk: PublicKey;
  try { pk = new PublicKey(wallet); } catch { return { ok: false, error: "bad wallet" }; }
  let sig: Uint8Array;
  try { sig = bs58.decode(signatureB58); } catch { return { ok: false, error: "bad signature encoding" }; }
  const ok = sig.length === 64 && nacl.sign.detached.verify(new TextEncoder().encode(authMessage(pool, ts)), sig, pk.toBytes());
  return ok ? { ok: true, pk } : { ok: false, error: "signature does not verify" };
}
