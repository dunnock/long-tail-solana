// Code shown on /amm. The Rust sample is the core of program/programs/example_amm (compiled and
// tested in program/programs/example_amm/tests); the TS samples use lib/oracle.ts and scripts/amm-range.ts.

export const RUST_CPI = `// Cargo.toml
// vol_oracle = { git = "<this repo>", features = ["cpi"] }
use anchor_lang::prelude::*;
use vol_oracle::{cpi::accounts::VolRangeAccounts, program::VolOracle, RangeParams};

pub const AMM_AUTHORITY_SEED: &[u8] = b"amm-authority";

pub fn recenter(ctx: Context<Recenter>, pool: Pubkey, current_tick: i32, tick_spacing: u16) -> Result<()> {
    // Your AMM's PDA is the subscriber: it signs the CPI with its seeds.
    let seeds: &[&[&[u8]]] = &[&[AMM_AUTHORITY_SEED, &[ctx.bumps.amm_authority]]];
    let cpi = CpiContext::new_with_signer(
        ctx.accounts.vol_oracle_program.key(),
        VolRangeAccounts {
            subscriber: ctx.accounts.amm_authority.to_account_info(),
            subscription: ctx.accounts.subscription.to_account_info(), // ["sub", amm_authority]
            feed: ctx.accounts.feed.to_account_info(),                 // ["feed", pool]
        },
        seeds,
    );
    let params = RangeParams {
        horizon: 1,                // 0 = 1h, 1 = 24h, 2 = 7d sigma
        k_x100: 200,               // half-width = 2.00 x sigma
        min_half_width_bps: 100,   // never tighter than +-1%
        max_half_width_bps: 5_000, // never wider than +-50%
        tick_spacing,
    };
    // Refused onchain if the PDA never subscribed (AccountNotInitialized), the subscription
    // expired (SubscriptionExpired) or the feed is older than 3h (StaleFeed).
    // Gate your own callers too (here: has_one = keeper on the AMM config), or anyone could
    // make your PDA sign and use your subscription.
    let r = vol_oracle::cpi::vol_range(cpi, pool, params)?.get();
    require!(r.tier < 3, AmmError::PoolNotEligible); // tier D: pull liquidity instead

    let s = tick_spacing as i32;
    let centre = current_tick.div_euclid(s) * s;
    let range = &mut ctx.accounts.range;
    range.lower_tick = centre - r.tick_half_width;  // calm: narrow
    range.upper_tick = centre + r.tick_half_width;  // wild: wide
    range.sigma_bps = r.sigma_bps;
    Ok(())
}`;

export const TS_SUBSCRIBE = `import { PublicKey, Transaction } from "@solana/web3.js";
import { subscribeForIx, programId } from "@/lib/oracle";

// The PDA your AMM program signs with (same seeds as in the program).
const [ammAuthority] = PublicKey.findProgramAddressSync(
  [Buffer.from("amm-authority")], AMM_PROGRAM_ID);

// Any wallet can pay; the subscription belongs to the AMM's PDA.
const tx = new Transaction().add(subscribeForIx(wallet.publicKey, ammAuthority, 30)); // 30 days
await wallet.sendTransaction(tx, connection);
// Subscription PDA = ["sub", ammAuthority] under ${"${programId}"}; pass it to recenter.`;

export const TS_KEEPER = `// Off-chain keeper for a CLMM position (Orca / Raydium / Meteora): sign with the
// subscribed key, simulate vol_range, then move the position.  npm run amm-range -- <pool> 2 64 <tick>
import { TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { decodeVolRange, volRangeIx } from "@/lib/oracle";

const params = { horizon: 1, k_x100: 200, min_half_width_bps: 100, max_half_width_bps: 5000, tick_spacing: 64 };
const msg = new TransactionMessage({
  payerKey: keeper.publicKey, recentBlockhash: (await conn.getLatestBlockhash()).blockhash,
  instructions: [volRangeIx(keeper.publicKey, pool, params)],
}).compileToV0Message();
const tx = new VersionedTransaction(msg);
tx.sign([keeper]);
const sim = await conn.simulateTransaction(tx, { sigVerify: true });
if (sim.value.err) throw new Error("not subscribed, stale feed or bad params");
const r = decodeVolRange(Buffer.from(sim.value.returnData!.data[0], "base64"));

const centre = Math.floor(currentTick / 64) * 64;
if (r.tier < 3 && Math.abs(centre - positionCentre) > r.tickHalfWidth / 2)
  await moveCLMMPosition(centre - r.tickHalfWidth, centre + r.tickHalfWidth);`;

export const TS_API = `// Fresher than the hourly feed: the signed subscriber API recomputes sigma from live bars.
const ts = Math.floor(Date.now() / 1000);
const msg = \`Long Tail API\\npool:\${pool}\\nts:\${ts}\`;
const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(msg), keeper.secretKey));
const res = await fetch(\`https://<host>/api/vol/\${pool}\`, { method: "POST",
  body: JSON.stringify({ wallet: keeper.publicKey.toBase58(), ts, signature }) });
const { sigma } = await res.json();            // 402 if the wallet has no live subscription
const { tickHalfWidth } = computeRange(Math.round(sigma["24h"] * 1e4), params); // lib/range.ts`;

export const TS_MM = `// Market maker: quote around the mid at ±k·σ(next hour) from the oracle's HourFeed.
// Runnable dry run: npm run mm-quote -- <pool> [k] [mid]   (scripts/mm-quote.ts)
import { PublicKey } from "@solana/web3.js";
import { connection, fetchFeed, fetchHour, TIERS } from "./lib/oracle";
import { hourSigma, quote } from "./lib/mm";

const K = 2.0;               // ±2σ. Backtest: tighter quotes gain more over a fixed spread of the same width but
                             // lose more overall; the edge fades by ±3σ and shrinks with your cost per fill (see /amm)
const SIZE = 1_000;          // units per side

async function requote(pool: PublicKey, mid: number) {
  const conn = connection();
  const [hour, feed] = await Promise.all([fetchHour(pool, conn), fetchFeed(pool, conn)]);
  const now = Math.floor(Date.now() / 1000);
  if (!feed || now - feed.updatedAt > 3 * 3600 || TIERS[feed.tier] === "D") return cancelAll(pool); // no fresh risk tier, or phantom/honeypot
  // market-corrected EWMA (own vol + BTC + SOL); null if the feed is > 2 h old
  const sigmaBps = hourSigma(hour, now, "mc_ewma");
  if (sigmaBps === null) return cancelAll(pool);                       // no fresh forecast: don't quote blind
  const { bid, ask, halfSpreadBps } = quote(mid, sigmaBps, K, /*min*/ 10, /*max*/ 2_500); // mid in your venue's quote currency
  await placeOrders(pool, { bid, ask, size: SIZE });                   // your venue's SDK (Phoenix, OpenBook, a CEX)
  console.log(\`±\${halfSpreadBps} bp around \${mid}: \${bid} / \${ask}\`);
}

// The HourFeed is written hourly while at least one subscription is active (subscribe once, read for free):
// re-quote every hour, and whenever the mid moves by more than the half-spread.
declare function placeOrders(pool: PublicKey, o: { bid: number; ask: number; size: number }): Promise<void>;
declare function cancelAll(pool: PublicKey): Promise<void>;
`;
