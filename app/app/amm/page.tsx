"use client";
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { decodeVolRange, volRangeIx, TIERS, type VolRange } from "@/lib/oracle";
import { computeRange, rangeBounds } from "@/lib/range";
import { RUST_CPI, RUST_MM, TS_API, TS_KEEPER, TS_MM, TS_SUBSCRIBE } from "@/lib/amm-samples";
import { MmPanel } from "@/components/MmPanel";
import { useSubscription } from "@/components/useSubscription";
import { fixed, pct } from "@/lib/format";
import type { Quotes, Snapshot } from "@/lib/types";
import { px } from "@/components/QuoteBands";
import AmmByCoin, { type AmmPoolRow } from "@/components/AmmByCoin";
import { asset } from "@/lib/base";

type Pt = { t: number; price: number; sigma24_forecast: number | null; sigma1_ewma?: number | null; sigma1_mc_ewma?: number | null };
type Detail = { pool: string; symbol: string; series: Pt[] };
type Cmp = { in_range_diff: number; in_range_t: number; pools_more_in_range: number; efficiency_gain: number; efficiency_t: number; pools_more_efficient: number };
type ByK = { n_pools: number; mean_width_dynamic: number; in_range_dynamic: number; in_range_static_mean: number; in_range_static_eq: number; in_range_shuffled: number; vs_static_mean: Cmp; vs_static_eq: Cmp; vs_shuffled: Cmp; pools?: AmmPoolRow[] };
type Amm = { protocol: { recenter_hours: number; period: string; variants_tried: number }; by_k: Record<string, ByK> };

const KS = [1.5, 2, 3];
const MIN_W = 0.01, MAX_W = 0.5;
const SAMPLES = { rmm: ["Rust: on-chain market maker", RUST_MM], mm: ["TS market maker (off-chain)", TS_MM], rust: ["Rust: CPI from your AMM", RUST_CPI], sub: ["Subscribe your AMM's PDA", TS_SUBSCRIBE], keeper: ["TS keeper (onchain gate)", TS_KEEPER], api: ["TS keeper (signed API)", TS_API] } as const;

/** Re-centre every 24h on the close; dynamic half-width k*sigma24, static = same capital efficiency. */
function bands(series: Pt[], k: number) {
  const pts = series.filter((p) => p.price > 0 && p.sigma24_forecast);
  const starts: number[] = [];
  for (let i = 0; i + 24 < pts.length; i += 24) starts.push(i);
  const w = starts.map((i) => Math.min(MAX_W, Math.max(MIN_W, k * (pts[i].sigma24_forecast as number))));
  if (!w.length) return null;
  const ws = w.length / w.reduce((a, b) => a + 1 / b, 0); // harmonic mean: same average 1/w (liquidity per $)
  let inDyn = 0, inSta = 0, n = 0;
  const rows: Record<string, number>[] = [];
  starts.forEach((st, j) => {
    const p0 = pts[st].price;
    for (let h = st; h <= st + 24 && h < pts.length; h++) {
      const dev = Math.abs(Math.log(pts[h].price / p0));
      if (h > st) { n++; inDyn += +(dev <= w[j]); inSta += +(dev <= ws); }
      rows.push({ t: pts[h].t * 1000, price: pts[h].price, du: p0 * Math.exp(w[j]), dl: p0 * Math.exp(-w[j]), su: p0 * Math.exp(ws), sl: p0 * Math.exp(-ws) });
    }
  });
  return { rows, inDyn: inDyn / n, inSta: inSta / n, minW: Math.min(...w), maxW: Math.max(...w), ws };
}

export default function AmmPage() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [amm, setAmm] = useState<Amm | null>(null);
  const [pool, setPool] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [k, setK] = useState(2);
  const [tab, setTab] = useState<keyof typeof SAMPLES>("rmm");
  const [quotes, setQuotes] = useState<Quotes | null>(null);
  const [lat, setLat] = useState<Latency | null>(null);

  useEffect(() => {
    fetch(asset("/data/snapshot.json")).then((r) => r.json()).then((s: Snapshot) => {
      setSnap(s);
      const first = candidates(s)[0];
      if (first) setPool(first.pool);
    });
    fetch(asset("/data/amm.json")).then((r) => r.json()).then(setAmm).catch(() => setAmm(null));
    fetch(asset("/data/quotes.json")).then((r) => (r.ok ? r.json() : null)).then(setQuotes).catch(() => setQuotes(null));
    fetch(asset("/data/latency.json")).then((r) => (r.ok ? r.json() : null)).then(setLat).catch(() => setLat(null));
  }, []);
  useEffect(() => {
    if (!pool) return;
    let cancelled = false;
    fetch(asset(`/data/pools/${pool}.json`)).then((r) => r.json()).then((d) => { if (!cancelled) setDetail(d); });
    return () => { cancelled = true; };
  }, [pool]);

  const b = useMemo(() => (detail && detail.pool === pool ? bands(detail.series, k) : null), [detail, pool, k]);
  const ex = computeRange(650, { horizon: 1, k_x100: Math.round(k * 100), min_half_width_bps: 100, max_half_width_bps: 5000, tick_spacing: 64 });
  const bt = amm?.by_k[k.toFixed(1)];

  return (
    <>
      <h1>Vol-scaled ranges and spreads for AMMs and market makers</h1>
      <p className="lead">
        A concentrated-liquidity position earns fees only while the price is inside its range, and its depth per
        dollar grows as the range narrows. A fixed width is either too tight when the market is wild (out of range,
        impermanent loss) or too loose when it is calm (idle capital). Long Tail gives your AMM a range that follows
        forecast volatility: <b>narrow when calm, wide when volatile</b>, from the same hourly feed that the lending
        haircut uses. Available to onchain subscribers only.
      </p>

      <div className="grid g3">
        <div className="panel">
          <h3>1 · The formula</h3>
          <pre className="code">{`w   = clamp(k · σ_h, w_min, w_max)
lower = P · e^(−w)    upper = P · e^(+w)
ticks = ceil(w / ln 1.0001)  → tick_spacing`}</pre>
          <p className="muted small">
            σ_h is the oracle&apos;s forecast for the horizon you re-centre on (1h, 24h or 7d), in log-price units.
            Example: σ24 = 6.5%, k = {fixed(k, 1)} → ±{fixed(ex.halfWidthBps / 100, 2)}% = ±{ex.tickHalfWidth} ticks at spacing 64.
          </p>
        </div>
        <div className="panel">
          <h3>2 · One CPI per re-centre</h3>
          <p className="muted small" style={{ lineHeight: 1.55 }}>
            Your program calls <code>vol_oracle::vol_range(pool, params)</code>, signed by its own PDA. The oracle
            checks that PDA&apos;s Subscription and the feed&apos;s freshness (≤ 3 h), and returns
            {" "}<code>{"{half_width_bps, tick_half_width, sigma_bps, tier, flags}"}</code>. Tier D (phantom or
            honeypot pools) comes back flagged so the AMM can withdraw instead.
          </p>
        </div>
        <div className="panel">
          <h3>3 · Subscribers only</h3>
          <p className="muted small" style={{ lineHeight: 1.55 }}>
            <code>vol_range</code> refuses any signer without a live <code>[&quot;sub&quot;, signer]</code> PDA. An AMM
            pays with <code>subscribe_for(amm_pda, days)</code> from any wallet (same price as a personal subscription,
            0.01 SOL/day on devnet). Off-chain keepers use the same key with a signed simulation or the signed API.
          </p>
        </div>
      </div>

      <h2 className="mt">See it on a real pool</h2>
      <div className="filters">
        {snap && candidates(snap).map((p) => (
          <button key={p.pool} className={pool === p.pool ? "on" : ""} onClick={() => setPool(p.pool)}>{p.symbol}</button>
        ))}
        <span className="spacer" />
        {KS.map((kk) => <button key={kk} className={k === kk ? "on" : ""} onClick={() => setK(kk)}>k = {kk}</button>)}
      </div>
      <div className="panel">
        <h3>{detail?.symbol ?? "…"}: last 30 days, re-centred every 24h on the close</h3>
        <div className="chart" style={{ height: 320 }}>
          {b ? (
            <ResponsiveContainer>
              <ComposedChart data={b.rows}>
                <CartesianGrid stroke="#232d3b" />
                <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} stroke="#8b98a9" fontSize={11} tickFormatter={(v) => new Date(v).toISOString().slice(5, 10)} />
                <YAxis scale="log" domain={["auto", "auto"]} stroke="#8b98a9" fontSize={11} width={56} tickFormatter={(v) => Number(v).toPrecision(3)} allowDataOverflow />
                <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} labelFormatter={(v) => new Date(Number(v)).toISOString().slice(0, 13).replace("T", " ")} formatter={(v) => Number(v).toPrecision(5)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line dataKey="su" stroke="#f2b84b" strokeDasharray="4 3" dot={false} name="static range" isAnimationActive={false} strokeWidth={1.2} />
                <Line dataKey="sl" stroke="#f2b84b" strokeDasharray="4 3" dot={false} legendType="none" isAnimationActive={false} strokeWidth={1.2} />
                <Line dataKey="du" stroke="#5ec8a0" dot={false} name={`vol-scaled ±${k}σ24`} isAnimationActive={false} strokeWidth={1.6} />
                <Line dataKey="dl" stroke="#5ec8a0" dot={false} legendType="none" isAnimationActive={false} strokeWidth={1.6} />
                <Line dataKey="price" stroke="#e6edf3" dot={false} name="price" isAnimationActive={false} strokeWidth={1.2} />
              </ComposedChart>
            </ResponsiveContainer>
          ) : <p className="muted">Loading…</p>}
        </div>
        {b && (
          <div className="grid g4 mt">
            <div className="stat"><div className="v good">{pct(b.inDyn)}</div><div className="l">hourly closes in range, vol-scaled</div></div>
            <div className="stat"><div className="v amber">{pct(b.inSta)}</div><div className="l">hourly closes in range, static ±{fixed(b.ws * 100, 1)}% (same liquidity per $)</div></div>
            <div className="stat"><div className="v">±{fixed(b.minW * 100, 1)}% → ±{fixed(b.maxW * 100, 1)}%</div><div className="l">vol-scaled half-width over the window</div></div>
            <div className="stat"><div className="v">{snap?.pools.find((p) => p.pool === pool)?.tier ?? "–"}</div><div className="l">risk tier today</div></div>
          </div>
        )}
        <p className="muted small">
          Static width = harmonic mean of the vol-scaled widths, so both ranges put the same average liquidity per dollar
          to work; the difference is only <i>when</i> the range is wide. One pool and 30 days is an illustration, not evidence: see the backtest below.
        </p>
      </div>

      {bt && amm && (
        <>
          <h2 className="mt">Does it help? Backtest on {bt.n_pools} pools</h2>
          <div className="panel">
            <div className="tablewrap">
              <table>
                <thead><tr><th>Range rule (k = {k})</th><th className="num">closes in range</th><th className="num">fees/$ edge</th></tr></thead>
                <tbody>
                  <tr><td><b>Vol-scaled ±kσ24</b></td><td className="num">{pct(bt.in_range_dynamic)}</td><td className="num">—</td></tr>
                  {([["static_eq", "Static, same depth per $"], ["shuffled", "Placebo: shuffled widths"], ["static_mean", "Static, same avg width"]] as const).map(([key, label]) => {
                    const c = bt[`vs_${key}`];
                    return (
                      <tr key={key}>
                        <td>{label}</td>
                        <td className="num">{pct(bt[`in_range_${key}`])}</td>
                        <td className={`num ${c.efficiency_gain > 0 ? "good" : "bad"}`}>
                          {c.efficiency_gain > 0 ? "+" : ""}{fixed(c.efficiency_gain * 100, 1)}% <span className="muted">t {fixed(c.efficiency_t, 1)}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted small" style={{ lineHeight: 1.55 }}>
              Each pool&apos;s {amm.protocol.period}, re-centred every {amm.protocol.recenter_hours}h on the
              close, σ24 forecast known at the re-centre. In range = hourly closes inside the range (intra-hour excursions are missed, for every rule alike). Fee efficiency = mean over days of (share in range ÷ width),
              a proxy for fees per dollar of capital; edge = mean per-pool log ratio, t from the per-pool differences. {amm.protocol.variants_tried} values of k
              tried, all shown. Ignores gas, swap costs of re-centring and impermanent loss.
            </p>
            <div className="note mt">
              <b>Honest reading.</b> Against a static range with the same liquidity per dollar, vol-scaling keeps the price in
              range {fixed(bt.vs_static_eq.in_range_diff * 100, 1)} pp more often (t {fixed(bt.vs_static_eq.in_range_t, 1)}) and
              beats the random-timing placebo by {fixed(bt.vs_shuffled.in_range_diff * 100, 1)} pp: the timing carries real
              information, but the gain is small. The big number against a same-average-width static range
              (+{fixed(bt.vs_static_mean.efficiency_gain * 100, 0)}%) mostly comes from varying the width at all (the placebo gets
              much of it), so we don&apos;t claim it. Treat vol-scaling as risk control (fewer out-of-range hours for the same capital),
              not as a yield booster; IL and re-centring costs are not in this test.
            </div>
          </div>
          {bt.pools?.length ? (
            <>
              <h2 className="mt">Coin by coin</h2>
              <AmmByCoin pools={bt.pools} k={k} coins={snap?.pools} />
            </>
          ) : null}
        </>
      )}

      <h2 className="mt">For market makers: spreads that follow the next hour&apos;s volatility</h2>
      <p className="lead">
        A maker quoting a long-tail token gets picked off when the price runs through its quotes. The oracle&apos;s hour feed
        gives the next hour&apos;s σ two ways, the EWMA and the market-corrected EWMA (own vol + BTC + SOL), in one account: quote
        at ±k·σ and the spread widens before the wild hours instead of after them.
      </p>
      <MmPanel series={detail && detail.pool === pool ? detail.series : null} symbol={detail?.symbol ?? ""} />

      <h2 className="mt" id="samples">Sample code</h2>
      <div className="filters">
        {(Object.keys(SAMPLES) as (keyof typeof SAMPLES)[]).map((key) => (
          <button key={key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>{SAMPLES[key][0]}</button>
        ))}
      </div>
      <pre className="code">{SAMPLES[tab][1]}</pre>
      <p className="muted small">
        The Rust sample is the core of <code>program/programs/example_amm</code>, compiled and tested in LiteSVM: its
        re-centre fails without a subscription or for anyone but its keeper, and returns ±808 ticks at σ24 = 4% and ±2408 at 12% (k = 2, spacing 8).
        The TS helpers are in <code>app/lib/oracle.ts</code> and <code>app/lib/range.ts</code>; the keeper is
        {" "}<code>npm run amm-range</code>.
      </p>

      {quotes && snap && <QuoteTable quotes={quotes} pools={candidates(snap, 12).map((p) => p.pool)} />}
      {lat && <LatencyPanel lat={lat} />}

      <LiveCheck pool={pool} k={k} />

      <div className="note warn mt">
        <b>What the gate covers.</b> <code>vol_range</code> answers only signers with a live subscription, in a real
        transaction or CPI, and the live API answers only subscribed wallets. Your AMM must gate who can trigger its
        CPI (the sample allows only its keeper), or callers could ride on its subscription. Solana accounts are public, though: the raw
        hourly VolFeed values can be read by anyone and the range formula is on this page, and a simulation without
        signature checks can name any signer. Paying protects the onchain composability (your AMM&apos;s CPI), the live
        recompute and the service, not the secrecy of the numbers.
      </div>
    </>
  );
}

function candidates(s: Snapshot, n = 8) {
  return s.pools
    .filter((p) => p.tier !== "D" && !p.flags.phantom_reserve && !p.flags.wash_volume)
    .sort((a, b) => (b.risk?.reserve_usd ?? 0) - (a.risk?.reserve_usd ?? 0))
    .slice(0, n);
}

/** Ask the devnet program for a range as the connected wallet: signed, so only subscribers get an answer. */
function LiveCheck({ pool, k }: { pool: string; k: number }) {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const { active } = useSubscription();
  const [out, setOut] = useState<{ ok: boolean; text: string; r?: VolRange } | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask() {
    if (!publicKey || !signTransaction || !pool) return;
    setBusy(true); setOut(null);
    try {
      const params = { horizon: 1, k_x100: Math.round(k * 100), min_half_width_bps: 100, max_half_width_bps: 5000, tick_spacing: 64 };
      const { blockhash } = await connection.getLatestBlockhash();
      const msg = new TransactionMessage({ payerKey: publicKey, recentBlockhash: blockhash, instructions: [volRangeIx(publicKey, new PublicKey(pool), params)] }).compileToV0Message();
      const tx = await signTransaction(new VersionedTransaction(msg)); // signed, never sent
      const res = await connection.simulateTransaction(tx, { sigVerify: true });
      if (res.value.err) {
        const log = (res.value.logs ?? []).find((l) => l.includes("Error Message")) ?? JSON.stringify(res.value.err);
        setOut({ ok: false, text: `refused: ${log.replace(/.*Error Message: /, "")}` });
        return;
      }
      const rd = res.value.returnData?.data?.[0];
      if (!rd) { setOut({ ok: false, text: "no return data" }); return; }
      const r = decodeVolRange(Uint8Array.from(atob(rd), (ch) => ch.charCodeAt(0)));
      const bnd = rangeBounds(1, r.halfWidthBps);
      setOut({ ok: true, r, text: `σ24 ${fixed(r.sigmaBps / 100, 2)}% · tier ${TIERS[r.tier]} → ±${fixed(r.halfWidthBps / 100, 2)}% = ±${r.tickHalfWidth} ticks (spacing 64); price range ×${bnd.lower.toFixed(4)} … ×${bnd.upper.toFixed(4)} · feed ${new Date(r.updatedAt * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` });
    } catch (e) {
      setOut({ ok: false, text: (e as Error).message });
    } finally { setBusy(false); }
  }

  return (
    <div className="panel mt">
      <h3>Try the gate on devnet</h3>
      <p className="muted small" style={{ lineHeight: 1.55 }}>
        Signs a <code>vol_range</code> transaction for the selected pool with your wallet and simulates it with signature
        verification (nothing is sent, no fee). {publicKey ? (active ? "Your wallet has a live subscription: expect a range." : "Your wallet has no live subscription: expect a refusal.") : <Link href="/subscribe#wallet">Connect a wallet on the Subscribe page →</Link>}
        {" "}Pools without an onchain feed are refused too (the publisher posts the top pools hourly).
      </p>
      <div className="row-flex">
        <button className="btn" disabled={!publicKey || !signTransaction || !pool || busy} onClick={ask}>{busy ? "Asking…" : "Ask the oracle as my wallet"}</button>
        {!active && <Link href="/subscribe" className="btn ghost">Subscribe</Link>}
      </div>
      {out && <p className={`mono small mt ${out.ok ? "good" : "bad"}`} style={{ overflowWrap: "anywhere" }}>{out.text}</p>}
    </div>
  );
}

const rng = (lo?: number, hi?: number) => (lo === undefined || hi === undefined ? "–" : `${px(lo)}–${px(hi)}`);

/** 24h bid/ask bands across the top pools: where takers actually traded on the DEX and where CEX books sat. */
function QuoteTable({ quotes, pools }: { quotes: Quotes; pools: string[] }) {
  const rows = pools.map((p) => [p, quotes.pools[p]] as const).filter(([, q]) => q);
  const cex = rows.some(([, q]) => q.cex?.best_bid); // the DEX-only collector leaves CEX out
  return (
    <>
      <h2 className="mt">24h bid / ask bands{cex ? ": DEX and CEX" : " on the DEX"}</h2>
      <p className="muted small" style={{ lineHeight: 1.55 }}>
        Besides σ, a market maker can bound its quotes by where the market actually traded today. DEX: the highest and
        lowest price takers paid (ask) and received (bid) in this pool over 24h, from CoinGecko trades, refreshed every
        2 min.{cex ? " CEX: the best bid and best ask across the most liquid exchanges, sampled from CoinGecko tickers." : ""}
        {" "}Uses: keep the range covering the day&apos;s bid–ask envelope, widen when the DEX ask runs above the CEX best
        ask (arbitrage flow is coming), and treat a quote outside the envelope as stale. Subscribers get these as <code>quotes_24h</code> in
        the API response.
      </p>
      <div className="panel">
        <div className="tablewrap">
          <table>
            <thead><tr><th>Pool</th><th className="num">DEX bid min–max</th><th className="num">DEX ask min–max</th>{cex && <><th className="num">CEX best bid</th><th className="num">CEX best ask</th></>}</tr></thead>
            <tbody>
              {rows.map(([p, q]) => (
                <tr key={p}>
                  <td><Link href={`/pool/${p}`}>{q.symbol}</Link></td>
                  <td className="num">{rng(q.dex.bid?.min, q.dex.bid?.max)}</td>
                  <td className="num">{rng(q.dex.ask?.min, q.dex.ask?.max)}</td>
                  {cex && <>
                    <td className="num">{rng(q.cex?.best_bid?.min, q.cex?.best_bid?.max)}</td>
                    <td className="num">{rng(q.cex?.best_ask?.min, q.cex?.best_ask?.max)}</td>
                  </>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          USD. As of {new Date(quotes.generated_at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC.{cex ? " CEX bid/ask are estimates (CoinGecko reports last price and spread per exchange, not the book); CEX ranges cover only the hours the collector has run so far." : ""}
          {" "}Times of each extreme on the pool pages.
        </p>
      </div>
    </>
  );
}

type Q = { n: number; median?: number; p10?: number; p90?: number; max?: number };
type Lag = { lag_s: number; err_bps_at_lag: number; err_bps_at_0: number; identified: boolean };
type Latency = {
  start: number; end: number; rounds: number; interval_s: number;
  cex: Record<string, { ticker_fetch_age_s: Q; ticker_trade_age_s: Q; simple_price_age_s: Q; ticker_vs_live_mid_bps: Q; simple_vs_live_mid_bps: Q; binance_spread_bps: Q; ticker_price_lag?: Lag; simple_price_lag?: Lag }>;
  dex: Record<string, { lag_s: Q; lag_lower_s: Q; newest_trade_age_s: Q; onchain_txs: number }>;
  summary?: string[];
};

const s0 = (x?: number) => (x === undefined ? "–" : `${fixed(x, 0)} s`);

/** How far behind real time CoinGecko's API is, measured against Binance and the Solana chain. */
function LatencyPanel({ lat }: { lat: Latency }) {
  const syms = Object.keys(lat.cex);
  return (
    <>
      <h2 className="mt">How fresh is the data?</h2>
      <div className="panel">
        <div className="tablewrap">
          <table>
            <thead><tr><th>Coin</th><th className="num">CEX ticker age</th><th className="num">ticker price lag</th><th className="num">/simple/price age</th><th className="num">DEX trade lag</th></tr></thead>
            <tbody>
              {syms.map((s) => {
                const c = lat.cex[s], d = lat.dex[s];
                return (
                  <tr key={s}>
                    <td>{s}</td>
                    <td className="num">{s0(c.ticker_fetch_age_s.median)} <span className="muted small">p90 {s0(c.ticker_fetch_age_s.p90)}</span></td>
                    <td className="num">{c.ticker_price_lag?.identified ? `${c.ticker_price_lag.lag_s} s` : "–"}</td>
                    <td className="num">{s0(c.simple_price_age_s.median)} <span className="muted small">p90 {s0(c.simple_price_age_s.p90)}</span></td>
                    <td className="num">{d?.lag_s.n ? `${fixed(d.lag_lower_s.median ?? 0, 0)}–${s0(d.lag_s.median)}` : "–"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {lat.summary && <ul className="small" style={{ lineHeight: 1.55, paddingLeft: 18 }}>{lat.summary.map((x) => <li key={x}>{x}</li>)}</ul>}
        <p className="muted small" style={{ lineHeight: 1.55 }}>
          Measured {new Date(lat.start * 1000).toISOString().slice(0, 16).replace("T", " ")}–{new Date(lat.end * 1000).toISOString().slice(11, 16)} UTC,
          {" "}{lat.rounds} rounds every {lat.interval_s} s. CEX ticker age = request time − CoinGecko&apos;s last fetch of Binance;
          price lag = the delay that best aligns CoinGecko&apos;s Binance price with Binance&apos;s own 1-second prices;
          DEX lag = time from a swap&apos;s block to its first appearance in CoinGecko&apos;s pool trades (Solana RPC as the
          truth), shown as median lower–upper bounds: polls every ~{lat.interval_s} s bracket each swap. A dash means no lag
          could be identified.
        </p>
      </div>
    </>
  );
}
