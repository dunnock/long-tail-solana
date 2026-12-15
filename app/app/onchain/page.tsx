"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import { fetchAllFeeds, fetchConfig, feedPda, quoteIx, TIERS, type ConfigAcc, type FeedAcc } from "@/lib/oracle";
import { explorer, PROGRAM_ID } from "@/lib/config";
import { ago, usd } from "@/lib/format";
import type { Snapshot } from "@/lib/types";
import { Tier } from "@/components/Flags";
import { asset, STATIC } from "@/lib/base";

export default function Onchain() {
  const { connection } = useConnection();
  const [feeds, setFeeds] = useState<FeedAcc[] | null>(null);
  const [cfg, setCfg] = useState<ConfigAcc | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [pool, setPool] = useState("");
  const [value, setValue] = useState(100_000);
  const [quote, setQuote] = useState<string | null>(null);

  useEffect(() => {
    fetchAllFeeds(connection).then((f) => { setFeeds(f.sort((a, b) => a.tier - b.tier || b.reserveUsd - a.reserveUsd)); if (f[0]) setPool(f[0].pool); }).catch(() => setFeeds([]));
    fetchConfig(connection).then(setCfg).catch(() => null);
    fetch(asset("/data/snapshot.json")).then((r) => r.json()).then((s: Snapshot) => setNames(Object.fromEntries(s.pools.map((p) => [p.pool, p.symbol]))));
  }, [connection]);

  const newest = useMemo(() => (feeds?.length ? Math.max(...feeds.map((f) => f.updatedAt)) : null), [feeds]);

  async function runQuote() {
    if (!cfg || !pool) return;
    setQuote("simulating…");
    try {
      const { blockhash } = await connection.getLatestBlockhash();
      const msg = new TransactionMessage({
        payerKey: new PublicKey(cfg.publisher), recentBlockhash: blockhash,
        instructions: [quoteIx(new PublicKey(pool), BigInt(Math.max(0, Math.floor(value))))],
      }).compileToV0Message();
      const res = await connection.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true });
      if (res.value.err) {
        const log = (res.value.logs ?? []).find((l) => l.includes("Error Message")) ?? JSON.stringify(res.value.err);
        setQuote(`refused: ${log.replace(/.*Error Message: /, "")}`);
        return;
      }
      const rd = res.value.returnData?.data?.[0];
      const out = rd ? new DataView(Uint8Array.from(atob(rd), (ch) => ch.charCodeAt(0)).buffer).getBigUint64(0, true) : null;
      setQuote(out !== null ? `max borrow = ${usd(Number(out))} against ${usd(value)} of collateral` : "no return data");
    } catch (e) { setQuote((e as Error).message); }
  }

  return (
    <>
      <h1>Onchain: the <code>vol_oracle</code> program</h1>
      <p className="lead">
        The publisher writes one <code>VolFeed</code> account per pool (seeds <code>[&quot;feed&quot;, pool]</code>): σ for
        1h / 24h / 7d in basis points, the haircut, tier, risk-flag bits and the reserve. Any Solana program can read it
        as an account input. The program&apos;s own <code>quote</code> instruction is a reference consumer: it refuses
        stale feeds (older than 3 h) and tier-D pools, and returns the maximum borrow against a collateral value.
      </p>

      <div className="grid g4">
        <div className="panel stat"><div className="v">{feeds?.length ?? "…"}</div><div className="l">VolFeed accounts on devnet</div></div>
        <div className="panel stat"><div className="v">{newest ? ago(newest) : "…"}</div><div className="l">last publish</div></div>
        <div className="panel stat"><div className="v small mono" style={{ fontSize: 13, paddingTop: 8 }}><a href={explorer("address", PROGRAM_ID)} target="_blank" rel="noreferrer">{PROGRAM_ID.slice(0, 16)}…</a></div><div className="l">program id (devnet)</div></div>
        <div className="panel stat"><div className="v">{cfg?.totalDaysSold ?? "…"}</div><div className="l">subscription days sold</div></div>
      </div>

      <div className="panel mt">
        <h3>Try the reference consumer: <code>quote(pool, collateral_value)</code></h3>
        <div className="row-flex">
          <select className="in" value={pool} onChange={(e) => setPool(e.target.value)}>
            {(feeds ?? []).map((f) => <option key={f.pool} value={f.pool}>{names[f.pool] ?? f.pool.slice(0, 8)} · tier {TIERS[f.tier]}</option>)}
          </select>
          <input className="in" type="number" value={value} onChange={(e) => setValue(Number(e.target.value))} style={{ width: 140 }} />
          <button className="btn" onClick={runQuote} disabled={!feeds?.length}>Simulate on devnet</button>
          {quote && <span className="mono">{quote}</span>}
        </div>
      </div>

      <div className="panel mt tablewrap" style={{ padding: 0 }}>
        <table>
          <thead><tr><th>Tier</th><th>Pool</th><th className="num">σ 1h</th><th className="num">σ 24h</th><th className="num">σ 7d</th><th className="num">haircut</th><th className="num">reserve</th><th className="num">flags</th><th>updated</th><th>account</th></tr></thead>
          <tbody>
            {(feeds ?? []).map((f) => (
              <tr key={f.pool}>
                <td><Tier t={TIERS[f.tier]} /></td>
                <td>{STATIC && !names[f.pool] ? <span className="muted">{f.pool.slice(0, 8)}</span> : <Link href={`/pool/${f.pool}`}>{names[f.pool] ?? f.pool.slice(0, 8)}</Link>}</td>
                <td className="num">{f.sigma1hBps} bp</td><td className="num">{f.sigma24hBps} bp</td><td className="num">{f.sigma7dBps} bp</td>
                <td className="num">{(f.haircutBps / 100).toFixed(1)}%</td><td className="num">{usd(f.reserveUsd)}</td>
                <td className="num mono">{f.flags.toString(2).padStart(10, "0")}</td>
                <td className="muted">{ago(f.updatedAt)} · #{f.updates}</td>
                <td><a href={explorer("address", feedPda(new PublicKey(f.pool)).toBase58())} target="_blank" rel="noreferrer">explorer</a></td>
              </tr>
            ))}
          </tbody>
        </table>
        {feeds?.length === 0 && <div className="muted" style={{ padding: 16 }}>No feeds found on this cluster yet.</div>}
      </div>

      <div className="panel mt">
        <h3>Read it from your program (Anchor)</h3>
        <pre className="code">{`// Cargo.toml: vol_oracle = { git = "...", features = ["cpi"] }
#[derive(Accounts)]
pub struct Borrow<'info> {
    #[account(seeds = [b"feed", pool.key().as_ref()], bump = feed.bump, seeds::program = vol_oracle::ID)]
    pub feed: Account<'info, vol_oracle::state::VolFeed>,
    /// CHECK: the pool the collateral token trades in
    pub pool: UncheckedAccount<'info>,
}
// require!(Clock::get()?.unix_timestamp - feed.updated_at < 3 * 3600);
// let max_ltv_bps = 10_000 - feed.haircut_bps;   // and refuse feed.tier == 3`}</pre>
      </div>
    </>
  );
}
