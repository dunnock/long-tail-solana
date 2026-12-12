import { test } from "node:test";
import assert from "node:assert/strict";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { Keypair } from "@solana/web3.js";
import { authMessage, verifySigned } from "./auth";

test("signed request: valid, wrong pool, stale, wrong key", () => {
  const kp = Keypair.generate(), now = 1_800_000_000, pool = "So11111111111111111111111111111111111111112";
  const sig = bs58.encode(nacl.sign.detached(new TextEncoder().encode(authMessage(pool, now)), kp.secretKey));
  assert.equal(verifySigned(kp.publicKey.toBase58(), pool, now, sig, now + 10).ok, true);
  assert.equal(verifySigned(kp.publicKey.toBase58(), "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", now, sig, now).ok, false);
  assert.equal(verifySigned(kp.publicKey.toBase58(), pool, now, sig, now + 301).ok, false);
  assert.equal(verifySigned(Keypair.generate().publicKey.toBase58(), pool, now, sig, now).ok, false);
});
