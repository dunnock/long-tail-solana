"use client";
import { Fragment, useEffect, useState } from "react";
import Link from "next/link";
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { PoolDetail, PoolRec, Quotes } from "@/lib/types";
import { pct, usd, price, ago, short, fixed } from "@/lib/format";
import { fetchFeed, type FeedAcc, TIERS } from "@/lib/oracle";
import { authMessage } from "@/lib/auth";
import { Flags, Tier, TIER_TEXT } from "@/components/Flags";
import { useSubscription } from "@/components/useSubscription";
import { QuoteBands } from "@/components/QuoteBands";
import { Sig } from "@/components/Sigma";
import { asset, STATIC } from "@/lib/base";

const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "2-digit", month: "short" });

export default function PoolClient({ address }: { address: string }) {
  const [d, setD] = useState<PoolDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [feed, setFeed] = useState<FeedAcc | null | undefined>(undefined);
  const [live, setLive] = useState<PoolRec | null>(null);
  const [liveErr, setLiveErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { connection } = useConnection();
  const { publicKey, signMessage } = useWallet();
  const { active } = useSubscription();
  const [quotes, setQuotes] = useState<Quotes | null>(null);

  useEffect(() => {
    fetch(asset("/data/quotes.json")).then((r) => (r.ok ? r.json() : null)).then(setQuotes).catch(() => setQuotes(null));
  }, []);
  useEffect(() => {
    fetch(asset(`/data/pools/${address}.json`)).then((r) => (r.ok ? r.json() : Promise.reject())).then(setD).catch(() => setMissing(true));
    Promise.resolve().then(() => fetchFeed(new PublicKey(address), connection)).then(setFeed).catch(() => setFeed(null));
  }, [address, connection]);

  async function recompute() {
    if (!publicKey || !signMessage) return;
    setBusy(true); setLiveErr(null);
    try {
      const ts = Math.floor(Date.now() / 1000);
      const sig = await signMessage(new TextEncoder().encode(authMessage(address, ts)));
      const r = await fetch(`/api/vol/${address}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: publicKey.toBase58(), ts, signature: bs58.encode(sig) }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      setLive(j);
    } catch (e) {
      setLiveErr((e as Error).message);
    } finally { setBusy(false); }
  }

  const rec: PoolRec | null = live ?? d;
  const series = (d?.series ?? []).map((r) => ({
    ...r, f: r.sigma24_forecast !== null ? r.sigma24_forecast * 100 : null,
    rv: r.sigma24_realised !== null ? r.sigma24_realised * 100 : null,
  }));

  return (
    <>
      <div className="row-flex" style={{ marginTop: 20 }}>
        <Link href="/" className="small">← Risk feed</Link>
      </div>
      {missing && !live && (
        <div className="panel mt">
          <h2>Pool not in the published universe</h2>
          <p className="muted">Subscribers can run a live analysis of any Solana pool address.</p>
          <LiveButton pool={address} active={active} connected={!!publicKey} busy={busy} onClick={recompute} err={liveErr} />
        </div>
      )}
      {rec && (
        <>
          <div className="row-flex" style={{ marginTop: 10 }}>
            <Tier t={rec.tier} big />
            <div>
              <h1 style={{ margin: 0 }}>{rec.symbol} <span className="muted" style={{ fontSize: 16 }}>{rec.name}</span></h1>
              <div className="muted small mono">
                pool <a href={`https://www.geckoterminal.com/solana/pools/${rec.pool}`} target="_blank" rel="noreferrer">{short(rec.pool)}</a>
                {" · "}{rec.dex ?? ""} · {TIER_TEXT[rec.tier]}
              </div>
            </div>
            <span className="spacer" />
            {live ? <span className="chip ok">live recompute</span> : <span className="chip">snapshot</span>}
          </div>

          <div className="grid g4 mt">
            <div className="panel stat"><div className="v">{pct(rec.sigma["24h"])}</div><div className="l">σ 24h ({rec.model?.["24h"]}) · {pct(rec.sigma_annual["24h"], 0)} annualised</div></div>
            <div className="panel stat"><div className="v">{pct(rec.haircut, 1)}</div><div className="l">collateral haircut, 24h liquidation of $10k (k99 = {fixed(rec.k99)}σ + slippage)</div></div>
            <div className="panel stat"><div className="v">{usd(rec.risk.reserve_usd)}</div><div className="l">reserve · {usd(rec.risk.volume_24h_usd)} volume 24h · {rec.risk.trades_24h} trades</div></div>
            <div className="panel stat"><div className="v">{price(rec.price_usd)}</div><div className="l">last close · {rec.hours_of_history} h of history</div></div>
          </div>

          {d && series.length > 0 && (
            <div className="grid g2 mt">
              <div className="panel">
                <h3>Price, last 30 days (hourly close, USD)</h3>
                <div className="chart">
                  <ResponsiveContainer>
                    <ComposedChart data={series}>
                      <CartesianGrid stroke="#232d3b" vertical={false} />
                      <XAxis dataKey="t" tickFormatter={day} stroke="#8b98a9" fontSize={11} minTickGap={40} />
                      <YAxis stroke="#8b98a9" fontSize={11} domain={["auto", "auto"]} tickFormatter={(v) => price(v)} width={70} />
                      <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} labelFormatter={(t) => new Date(Number(t) * 1000).toUTCString()} formatter={(v) => price(Number(v))} />
                      <Area dataKey="price" stroke="#4aa3ff" fill="rgba(74,163,255,.12)" dot={false} isAnimationActive={false} name="price" />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="panel">
                <h3><Sig>σ 24h: forecast at t vs realised over the next 24h (%)</Sig></h3>
                <div className="chart">
                  <ResponsiveContainer>
                    <ComposedChart data={series}>
                      <CartesianGrid stroke="#232d3b" vertical={false} />
                      <XAxis dataKey="t" tickFormatter={day} stroke="#8b98a9" fontSize={11} minTickGap={40} />
                      <YAxis stroke="#8b98a9" fontSize={11} width={40} />
                      <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} labelFormatter={(t) => new Date(Number(t) * 1000).toUTCString()} formatter={(v) => `${Number(v).toFixed(2)}%`} />
                      <Line dataKey="rv" stroke="#f2b84b" dot={false} strokeWidth={1} isAnimationActive={false} name="realised" />
                      <Line dataKey="f" stroke="#5ec8a0" dot={false} strokeWidth={2} isAnimationActive={false} name="forecast" />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
                <div className="legend"><span><i style={{ background: "#5ec8a0" }} />forecast (known at t)</span><span><i style={{ background: "#f2b84b" }} />realised over (t, t+24h]</span></div>
              </div>
            </div>
          )}

          {rec.sigma_1h_mc_ewma != null && (
            <div className="grid g2 mt">
              <div className="panel">
                <h3>Next hour: EWMA and market-corrected EWMA</h3>
                <div className="kv">
                  <span className="k">σ next hour, market-corrected EWMA</span><span className="v">{pct(rec.sigma_1h_mc_ewma, 2)}</span>
                  <span className="k">σ next hour, EWMA</span><span className="v">{pct(rec.sigma_1h_ewma ?? null, 2)}</span>
                  <span className="k">correction</span><span className="v">{rec.sigma_1h_ewma ? `${fixed((rec.sigma_1h_mc_ewma / rec.sigma_1h_ewma) ** 2, 2)}× variance` : "–"}</span>
                </div>
                <p className="muted small">The correction uses the token&apos;s own recent hours and BTC&apos;s and SOL&apos;s hourly variance against their
                  7-day level. Both numbers go onchain in one <code>publish_hour</code> call (HourFeed, seeds [&quot;hour&quot;, pool]) while at
                  least one subscription is active. How it was tested: <Link href="/calibration">Performance page →</Link></p>
              </div>
              {series.some((r) => r.sigma1_mc_ewma != null) && (
                <div className="panel">
                  <h3><Sig>Next hour: forecast σ vs the realised move, last 7 days (%)</Sig></h3>
                  <div className="chart">
                    <ResponsiveContainer>
                      <ComposedChart data={series.slice(-169).map((r, i, a) => ({
                        t: r.t,
                        // forecast made at the previous close for this hour, and this hour's realised |return|
                        m: a[i - 1]?.sigma1_mc_ewma != null ? (a[i - 1].sigma1_mc_ewma as number) * 100 : null,
                        e: a[i - 1]?.sigma1_ewma != null ? (a[i - 1].sigma1_ewma as number) * 100 : null,
                        rv: a[i - 1]?.price && r.price ? Math.abs(Math.log((r.price as number) / (a[i - 1].price as number))) * 100 : null,
                      })).slice(1)}>
                        <CartesianGrid stroke="#232d3b" vertical={false} />
                        <XAxis dataKey="t" tickFormatter={day} stroke="#8b98a9" fontSize={11} minTickGap={40} />
                        <YAxis stroke="#8b98a9" fontSize={11} width={40} />
                        <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} labelFormatter={(t) => new Date(Number(t) * 1000).toUTCString()} formatter={(v) => `${Number(v).toFixed(2)}%`} />
                        <Line dataKey="e" stroke="#8b98a9" dot={false} strokeWidth={1} isAnimationActive={false} name="EWMA" />
                        <Line dataKey="m" stroke="#5ec8a0" dot={false} strokeWidth={2} isAnimationActive={false} name="market-corrected EWMA" />
                        <Line dataKey="rv" stroke="none" dot={{ r: 1.6, fill: "#f2b84b", fillOpacity: 0.7 }} isAnimationActive={false} name="realised |move|" />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="legend"><span><i style={{ background: "#5ec8a0" }} />market-corrected EWMA</span><span><i style={{ background: "#8b98a9" }} />EWMA (λ 0.94)</span><span><i style={{ background: "#f2b84b" }} />realised |hourly move|</span></div>
                  <p className="muted small">For normally distributed moves about 2 in 3 dots would sit under the forecast line and 1 in 20 above twice it;
                    DEX hours are often flat, so more dots sit at the bottom.</p>
                </div>
              )}
            </div>
          )}

          {quotes?.pools[address] && (
            <div className="mt"><QuoteBands q={quotes.pools[address]} generatedAt={quotes.generated_at} /></div>
          )}

          <div className="grid g3 mt">
            <div className="panel">
              <h3>Volatility by model</h3>
              <table>
                <thead><tr><th></th><th className="num">1h</th><th className="num">24h</th><th className="num">7d</th></tr></thead>
                <tbody>
                  {["ewma", "cc", "park", "gk"].map((m) => (
                    <tr key={m}><td>{m}{rec.model?.["24h"] === m ? " ★" : ""}</td>
                      {(["1h", "24h", "7d"] as const).map((hz) => <td key={hz} className="num">{pct(rec.sigma_by_model?.[hz]?.[m], 2)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
              <p className="muted small">★ = model used for the feed. Range-based estimators (park, gk) overstate DEX volatility: see Calibration.</p>
            </div>
            <div className="panel">
              <h3>Token &amp; pool risk</h3>
              <div style={{ marginBottom: 10 }}><Flags flags={rec.flags} max={10} /></div>
              <div className="kv">
                <span className="k">GeckoTerminal score</span><span className="v">{fixed(rec.risk.gt_score, 1)}</span>
                <span className="k">Mint / freeze authority</span><span className="v">{rec.risk.mint_authority ?? "–"} / {rec.risk.freeze_authority ?? "–"}</span>
                <span className="k">Honeypot</span><span className="v">{rec.risk.is_honeypot ?? "–"}</span>
                <span className="k">Top-10 holders</span><span className="v">{rec.risk.top10_pct != null ? `${fixed(rec.risk.top10_pct, 1)}%` : "–"}</span>
                <span className="k">Holders</span><span className="v">{rec.risk.holders?.toLocaleString("en-US") ?? "–"}</span>
                <span className="k">Dev holding</span><span className="v">{rec.risk.dev_holding_pct != null ? `${fixed(rec.risk.dev_holding_pct, 2)}%` : "–"}</span>
                <span className="k">Volume / reserve 24h</span><span className="v">{fixed(rec.risk.turnover, 2)}x</span>
                <span className="k">FDV</span><span className="v">{usd(rec.risk.fdv_usd)}</span>
              </div>
            </div>
            <div className="panel">
              <h3>Slippage selling into the pool</h3>
              <div className="kv">
                {Object.entries(rec.slippage).map(([s, v]) => (<Fragment key={s}><span className="k">{usd(Number(s))}</span><span className="v">{pct(v, 2)}</span></Fragment>))}
              </div>
              <p className="muted small">Constant-product estimate from the reserve; concentrated-liquidity pools are usually deeper near the price, so this is conservative.</p>
            </div>
          </div>

          <div className="grid g2 mt">
            <div className="panel">
              <h3>Onchain feed (Solana devnet)</h3>
              {feed === undefined && <span className="muted">Reading…</span>}
              {feed === null && <span className="muted">This pool has no VolFeed account yet (the publisher covers the top real pools).</span>}
              {feed && (
                <div className="kv">
                  <span className="k">σ 1h / 24h / 7d</span><span className="v">{feed.sigma1hBps} / {feed.sigma24hBps} / {feed.sigma7dBps} bps</span>
                  <span className="k">Haircut</span><span className="v">{feed.haircutBps} bps</span>
                  <span className="k">Tier · flags</span><span className="v">{TIERS[feed.tier]} · 0b{feed.flags.toString(2)}</span>
                  <span className="k">Updated</span><span className="v">{ago(feed.updatedAt)} (slot {feed.slot}, #{feed.updates})</span>
                  <span className="k">Account</span><span className="v"><Link href="/onchain">VolFeed PDA</Link></span>
                </div>
              )}
            </div>
            <div className="panel">
              <h3>Live recompute (subscribers)</h3>
              <p className="muted small" style={{ marginTop: 0 }}>
                Signs a message with your wallet; the server checks your Subscription PDA onchain, pulls fresh CoinGecko
                OHLCV and token info, and recomputes everything above.
              </p>
              <LiveButton pool={address} active={active} connected={!!publicKey} busy={busy} onClick={recompute} err={liveErr} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

function LiveButton({ pool, active, connected, busy, onClick, err }: { pool: string; active: boolean; connected: boolean; busy: boolean; onClick: () => void; err: string | null }) {
  if (STATIC)
    return (
      <span className="muted">
        This is the static site: live recompute runs on the server build (<code>npm run start</code>). The published
        record is a static file: <a href={asset(`/api/vol/${pool}.json`)}>/api/vol/{short(pool)}.json</a>
      </span>
    );
  return (
    <div>
      {!connected ? <Link href="/subscribe#wallet">Connect a wallet on the Subscribe page →</Link>
        : !active ? <span className="muted">No active subscription. <Link href="/subscribe">Subscribe →</Link></span>
          : <button className="btn" disabled={busy} onClick={onClick}>{busy ? "Computing…" : "Sign & recompute now"}</button>}
      {err && <div className="bad small" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}
