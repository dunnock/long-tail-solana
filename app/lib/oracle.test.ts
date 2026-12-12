// The hand-written Borsh codec must match Anchor's coder for the program IDL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BorshAccountsCoder, BorshInstructionCoder, BN, type Idl } from "@anchor-lang/core";
import { Keypair, PublicKey } from "@solana/web3.js";
import idl from "./idl/vol_oracle.json";
import { decodeConfig, decodeFeed, decodeSubscription, encodeInitialize, encodePublish, encodeQuote, encodeSubscribe, encodeWithdraw } from "./oracle";

const ix = new BorshInstructionCoder(idl as unknown as Idl);
const acc = new BorshAccountsCoder(idl as unknown as Idl);
const pk = () => Keypair.generate().publicKey;

test("instruction encodings match Anchor", () => {
  assert.deepEqual(encodeSubscribe(7), ix.encode("subscribe", { days: 7 }));
  const pub = pk();
  assert.deepEqual(encodeInitialize(BigInt(10_000_000), pub), ix.encode("initialize", { price_per_day: new BN(10_000_000), publisher: pub }));
  const pool = pk();
  assert.deepEqual(encodeQuote(pool, BigInt(123_456_789)), ix.encode("quote", { pool, collateral_value: new BN(123_456_789) }));
  assert.deepEqual(encodeWithdraw(BigInt(5)), ix.encode("withdraw", { amount: new BN(5) }));
  const base = pk();
  const v = { sigma_1h_bps: 120, sigma_24h_bps: 650, sigma_7d_bps: 1700, haircut_bps: 2300, k99_x100: 333, tier: 1, model: 0, flags: 0b1000100001 };
  assert.deepEqual(
    encodePublish(pool, { base_mint: base, ...v, reserve_usd: BigInt(1_500_000) }),
    ix.encode("publish", { pool, values: { base_mint: base, ...v, reserve_usd: new BN(1_500_000) } }),
  );
});

test("account decoders match Anchor", async () => {
  const a = pk(), b = pk();
  const cfg = await acc.encode("Config", { authority: a, publisher: b, price_per_day: new BN(10_000_000), total_days_sold: new BN(42), feeds: 17, bump: 254 });
  assert.deepEqual(decodeConfig(cfg, 5), { authority: a.toBase58(), publisher: b.toBase58(), pricePerDay: 10_000_000, totalDaysSold: 42, feeds: 17, lamports: 5 });
  const sub = await acc.encode("Subscription", { user: a, expires_at: new BN(1_797_000_000), total_paid: new BN(70_000_000), bump: 1 });
  assert.deepEqual(decodeSubscription(sub), { user: a.toBase58(), expiresAt: 1_797_000_000, totalPaid: 70_000_000 });
  const feed = await acc.encode("VolFeed", {
    pool: a, base_mint: b, sigma_1h_bps: 1, sigma_24h_bps: 2, sigma_7d_bps: 3, haircut_bps: 4, k99_x100: 5, tier: 2, model: 1,
    flags: 513, reserve_usd: new BN(9_000_000), updated_at: new BN(1_797_000_001), slot: new BN(400_000_000), updates: 9, bump: 3,
  });
  assert.deepEqual(decodeFeed(feed), {
    pool: a.toBase58(), baseMint: b.toBase58(), sigma1hBps: 1, sigma24hBps: 2, sigma7dBps: 3, haircutBps: 4, k99X100: 5,
    tier: 2, model: 1, flags: 513, reserveUsd: 9_000_000, updatedAt: 1_797_000_001, slot: 400_000_000, updates: 9,
  });
  assert.throws(() => decodeFeed(cfg), /not a VolFeed/);
});

test("PDAs use the documented seeds", () => {
  const user = new PublicKey("JDFpHmpirhVn5CPZDnnVrmZfyX2vietEvVForiGCui6S");
  const [want] = PublicKey.findProgramAddressSync([Buffer.from("sub"), user.toBuffer()], new PublicKey(idl.address));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  assert.equal(require("./oracle").subPda(user).toBase58(), want.toBase58());
});
