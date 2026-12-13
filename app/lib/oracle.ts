// Read/write helpers for the vol_oracle program (browser and server).
// A small hand-written Borsh codec keeps the Anchor TS client (Node-only bits) out of the browser bundle;
// lib/oracle.test.ts checks every layout against Anchor's own coder and the IDL.
import { Buffer } from "buffer";
import bs58 from "bs58";
import { Connection, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import idlJson from "./idl/vol_oracle.json";
import { PROGRAM_ID, RPC_URL } from "./config";

type IdlItem = { name: string; discriminator: number[] };
const IDL = idlJson as unknown as { instructions: IdlItem[]; accounts: IdlItem[] };
const disc = (list: IdlItem[], name: string) => Uint8Array.from(list.find((x) => x.name === name)!.discriminator);
export const IX_DISC = Object.fromEntries(IDL.instructions.map((i) => [i.name, disc(IDL.instructions, i.name)]));
export const ACC_DISC = Object.fromEntries(IDL.accounts.map((a) => [a.name, disc(IDL.accounts, a.name)]));

export const programId = new PublicKey(PROGRAM_ID);
export const configPda = () => PublicKey.findProgramAddressSync([Buffer.from("config")], programId)[0];
export const subPda = (user: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("sub"), user.toBuffer()], programId)[0];
export const feedPda = (pool: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("feed"), pool.toBuffer()], programId)[0];
export const modelPda = (pool: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("model"), pool.toBuffer()], programId)[0];
export const connection = (url = RPC_URL) => new Connection(url, "confirmed");

// ---- Borsh writer / reader ------------------------------------------------------------
class W {
  private parts: Uint8Array[] = [];
  bytes(b: Uint8Array) { this.parts.push(b); return this; }
  private num(n: number, size: number, f: (v: DataView) => void) {
    // DataView setters wrap silently; refuse values the Rust type can't hold
    if (size < 8 && !(Number.isInteger(n) && n >= 0 && n < 2 ** (8 * size))) throw new RangeError(`${n} does not fit in u${8 * size}`);
    const b = new Uint8Array(size); f(new DataView(b.buffer)); return this.bytes(b);
  }
  u8(v: number) { return this.num(v, 1, (d) => d.setUint8(0, v)); }
  u16(v: number) { return this.num(v, 2, (d) => d.setUint16(0, v, true)); }
  u32(v: number) { return this.num(v, 4, (d) => d.setUint32(0, v, true)); }
  u64(v: bigint | number) { return this.num(0, 8, (d) => d.setBigUint64(0, BigInt(v), true)); }
  i64(v: bigint | number) { return this.num(0, 8, (d) => d.setBigInt64(0, BigInt(v), true)); }
  pk(p: PublicKey) { return this.bytes(p.toBytes()); }
  done() { return Buffer.concat(this.parts.map((p) => Buffer.from(p))); }
}

class R {
  private d: DataView;
  // o = 8 skips an account discriminator; return data (set_return_data) has none
  constructor(private b: Uint8Array, private o = 8) { this.d = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  u8() { return this.d.getUint8(this.o++); }
  u16() { const v = this.d.getUint16(this.o, true); this.o += 2; return v; }
  u32() { const v = this.d.getUint32(this.o, true); this.o += 4; return v; }
  i32() { const v = this.d.getInt32(this.o, true); this.o += 4; return v; }
  u64() { const v = this.d.getBigUint64(this.o, true); this.o += 8; return Number(v); }
  i64() { const v = this.d.getBigInt64(this.o, true); this.o += 8; return Number(v); }
  pk() { const v = new PublicKey(this.b.slice(this.o, this.o + 32)); this.o += 32; return v.toBase58(); }
}

const checkDisc = (data: Uint8Array, name: string) => {
  const want = ACC_DISC[name];
  if (data.length < 8 || want.some((x, i) => data[i] !== x)) throw new Error(`not a ${name} account`);
};

// ---- accounts ----------------------------------------------------------------------------
export type ConfigAcc = { authority: string; publisher: string; pricePerDay: number; totalDaysSold: number; feeds: number; lamports: number };
export type SubAcc = { user: string; expiresAt: number; totalPaid: number };
export type FeedAcc = {
  pool: string; baseMint: string; sigma1hBps: number; sigma24hBps: number; sigma7dBps: number;
  haircutBps: number; k99X100: number; tier: number; model: number; flags: number; reserveUsd: number;
  updatedAt: number; slot: number; updates: number;
};

export function decodeConfig(data: Uint8Array, lamports = 0): ConfigAcc {
  checkDisc(data, "Config");
  const r = new R(data);
  return { authority: r.pk(), publisher: r.pk(), pricePerDay: r.u64(), totalDaysSold: r.u64(), feeds: r.u32(), lamports };
}

export function decodeSubscription(data: Uint8Array): SubAcc {
  checkDisc(data, "Subscription");
  const r = new R(data);
  return { user: r.pk(), expiresAt: r.i64(), totalPaid: r.u64() };
}

export function decodeFeed(data: Uint8Array): FeedAcc {
  checkDisc(data, "VolFeed");
  const r = new R(data);
  return {
    pool: r.pk(), baseMint: r.pk(), sigma1hBps: r.u32(), sigma24hBps: r.u32(), sigma7dBps: r.u32(),
    haircutBps: r.u16(), k99X100: r.u16(), tier: r.u8(), model: r.u8(), flags: r.u16(), reserveUsd: r.u64(),
    updatedAt: r.i64(), slot: r.u64(), updates: r.u32(),
  };
}

/** BTC/SOL/news model feed: seeds [b"model", pool]. */
export type ModelAcc = {
  pool: string; sigma1hBps: number; sigma24hBps: number; btcSigma1hBps: number; solSigma1hBps: number;
  newsAgeH: number | null; lags: number; fittedAt: number; updatedAt: number; slot: number; updates: number;
};

export function decodeModel(data: Uint8Array): ModelAcc {
  checkDisc(data, "ModelFeed");
  const r = new R(data);
  const m = { pool: r.pk(), sigma1hBps: r.u32(), sigma24hBps: r.u32(), btcSigma1hBps: r.u32(), solSigma1hBps: r.u32() };
  const age = r.u16();
  return { ...m, newsAgeH: age === 0xffff ? null : age, lags: r.u8(), fittedAt: r.i64(), updatedAt: r.i64(), slot: r.u64(), updates: r.u32() };
}

export async function fetchConfig(conn = connection()): Promise<ConfigAcc | null> {
  const info = await conn.getAccountInfo(configPda());
  return info ? decodeConfig(info.data, info.lamports) : null;
}

export async function fetchSubscription(user: PublicKey, conn = connection()): Promise<SubAcc | null> {
  const info = await conn.getAccountInfo(subPda(user));
  return info ? decodeSubscription(info.data) : null;
}

export async function fetchFeed(pool: PublicKey, conn = connection()): Promise<FeedAcc | null> {
  const info = await conn.getAccountInfo(feedPda(pool));
  return info ? decodeFeed(info.data) : null;
}

export async function fetchAllFeeds(conn = connection()): Promise<FeedAcc[]> {
  const res = await conn.getProgramAccounts(programId, {
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(ACC_DISC.VolFeed) } }],
  });
  return res.map((r) => decodeFeed(r.account.data));
}

export async function fetchModel(pool: PublicKey, conn = connection()): Promise<ModelAcc | null> {
  const info = await conn.getAccountInfo(modelPda(pool));
  return info ? decodeModel(info.data) : null;
}

/** Subscriptions whose expires_at is still ahead of `now` (unix s): the model feed is published only while any exist. */
export async function fetchActiveSubscriptions(now = Math.floor(Date.now() / 1000), conn = connection()): Promise<SubAcc[]> {
  const res = await conn.getProgramAccounts(programId, {
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(ACC_DISC.Subscription) } }],
  });
  return res.map((r) => decodeSubscription(r.account.data)).filter((s) => s.expiresAt > now);
}

// ---- instructions ------------------------------------------------------------------------
export type FeedValues = {
  base_mint: PublicKey; sigma_1h_bps: number; sigma_24h_bps: number; sigma_7d_bps: number; haircut_bps: number;
  k99_x100: number; tier: number; model: number; flags: number; reserve_usd: bigint;
};

export const encodeSubscribe = (days: number) => new W().bytes(IX_DISC.subscribe).u16(days).done();
export const encodeInitialize = (pricePerDay: bigint, publisher: PublicKey) =>
  new W().bytes(IX_DISC.initialize).u64(pricePerDay).pk(publisher).done();
export const encodeQuote = (pool: PublicKey, value: bigint) => new W().bytes(IX_DISC.quote).pk(pool).u64(value).done();
export const encodeWithdraw = (amount: bigint) => new W().bytes(IX_DISC.withdraw).u64(amount).done();
export const encodePublish = (pool: PublicKey, v: FeedValues) =>
  new W().bytes(IX_DISC.publish).pk(pool).pk(v.base_mint).u32(v.sigma_1h_bps).u32(v.sigma_24h_bps).u32(v.sigma_7d_bps)
    .u16(v.haircut_bps).u16(v.k99_x100).u8(v.tier).u8(v.model).u16(v.flags).u64(v.reserve_usd).done();

const sys = { pubkey: SystemProgram.programId, isSigner: false, isWritable: false };

export const subscribeIx = (user: PublicKey, days: number) => new TransactionInstruction({
  programId, data: encodeSubscribe(days),
  keys: [
    { pubkey: user, isSigner: true, isWritable: true },
    { pubkey: configPda(), isSigner: false, isWritable: true },
    { pubkey: subPda(user), isSigner: false, isWritable: true }, sys,
  ],
});

export const publishIx = (publisher: PublicKey, pool: PublicKey, v: FeedValues) => new TransactionInstruction({
  programId, data: encodePublish(pool, v),
  keys: [
    { pubkey: publisher, isSigner: true, isWritable: true },
    { pubkey: configPda(), isSigner: false, isWritable: true },
    { pubkey: feedPda(pool), isSigner: false, isWritable: true }, sys,
  ],
});

export type ModelValues = {
  sigma_1h_bps: number; sigma_24h_bps: number; btc_sigma_1h_bps: number; sol_sigma_1h_bps: number;
  news_age_h: number; lags: number; fitted_at: bigint;
};
export const encodePublishModel = (pool: PublicKey, v: ModelValues) =>
  new W().bytes(IX_DISC.publish_model).pk(pool).u32(v.sigma_1h_bps).u32(v.sigma_24h_bps).u32(v.btc_sigma_1h_bps)
    .u32(v.sol_sigma_1h_bps).u16(v.news_age_h).u8(v.lags).i64(v.fitted_at).done();
export const publishModelIx = (publisher: PublicKey, pool: PublicKey, v: ModelValues) => new TransactionInstruction({
  programId, data: encodePublishModel(pool, v),
  keys: [
    { pubkey: publisher, isSigner: true, isWritable: true },
    { pubkey: configPda(), isSigner: false, isWritable: false },
    { pubkey: modelPda(pool), isSigner: false, isWritable: true }, sys,
  ],
});

const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const programDataPda = () => PublicKey.findProgramAddressSync([programId.toBuffer()], BPF_UPGRADEABLE)[0];

/** Only the program's upgrade authority may initialise (checked onchain via the ProgramData account). */
export const initializeIx = (authority: PublicKey, pricePerDay: bigint, publisher: PublicKey) => new TransactionInstruction({
  programId, data: encodeInitialize(pricePerDay, publisher),
  keys: [
    { pubkey: authority, isSigner: true, isWritable: true },
    { pubkey: configPda(), isSigner: false, isWritable: true },
    { pubkey: programDataPda(), isSigner: false, isWritable: false }, sys,
  ],
});

export const quoteIx = (pool: PublicKey, value: bigint) => new TransactionInstruction({
  programId, data: encodeQuote(pool, value), keys: [{ pubkey: feedPda(pool), isSigner: false, isWritable: false }],
});

// ---- AMM range (subscriber-only) -------------------------------------------------------
export type RangeParams = { horizon: number; k_x100: number; min_half_width_bps: number; max_half_width_bps: number; tick_spacing: number };
export type VolRange = { halfWidthBps: number; tickHalfWidth: number; sigmaBps: number; tier: number; flags: number; updatedAt: number };

export const encodeSubscribeFor = (beneficiary: PublicKey, days: number) =>
  new W().bytes(IX_DISC.subscribe_for).pk(beneficiary).u16(days).done();
export const encodeVolRange = (pool: PublicKey, p: RangeParams) =>
  new W().bytes(IX_DISC.vol_range).pk(pool).u8(p.horizon).u16(p.k_x100).u32(p.min_half_width_bps)
    .u32(p.max_half_width_bps).u16(p.tick_spacing).done();

/** Pay for someone else's subscription, e.g. an AMM program's PDA that will call vol_range via CPI. */
export const subscribeForIx = (payer: PublicKey, beneficiary: PublicKey, days: number) => new TransactionInstruction({
  programId, data: encodeSubscribeFor(beneficiary, days),
  keys: [
    { pubkey: payer, isSigner: true, isWritable: true },
    { pubkey: configPda(), isSigner: false, isWritable: true },
    { pubkey: subPda(beneficiary), isSigner: false, isWritable: true }, sys,
  ],
});

/** Only a signer with a live Subscription PDA gets a range back; anything else fails onchain. */
export const volRangeIx = (subscriber: PublicKey, pool: PublicKey, p: RangeParams) => new TransactionInstruction({
  programId, data: encodeVolRange(pool, p),
  keys: [
    { pubkey: subscriber, isSigner: true, isWritable: false },
    { pubkey: subPda(subscriber), isSigner: false, isWritable: false },
    { pubkey: feedPda(pool), isSigner: false, isWritable: false },
  ],
});

/** Decodes vol_range's return data (Borsh, no discriminator). */
export function decodeVolRange(data: Uint8Array): VolRange {
  const r = new R(data, 0);
  return { halfWidthBps: r.u32(), tickHalfWidth: r.i32(), sigmaBps: r.u32(), tier: r.u8(), flags: r.u16(), updatedAt: r.i64() };
}

export const TIERS = ["A", "B", "C", "D"] as const;
export const MODEL_IDS: Record<string, number> = { ewma: 0, cc: 1, park: 2, gk: 3 };
