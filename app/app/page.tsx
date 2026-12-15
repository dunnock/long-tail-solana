"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Snapshot, PoolRec } from "@/lib/types";
import { pct, usd, ago } from "@/lib/format";
import { CRITICAL } from "@/lib/risk";
import { Flags, Tier } from "@/components/Flags";
import Link from "next/link";
import { SpreadChart, useMm, type MmPt } from "@/components/MmPanel";
import { RUST_MM } from "@/lib/amm-samples";
import { fixed } from "@/lib/format";
import AmmByCoin, { type AmmPoolRow } from "@/components/AmmByCoin";
import { asset } from "@/lib/base";

type Filter = "real" | "lendable" | "flagged" | "all";
type Value = {
  model: { better: number; n: number } | null;
  amm: { pp: number; share: number; n: number } | null;
  mm: { bps: number; cut: number | null; share: number; n: number; cost: number; be: number | null } | null;
};
type SortKey = "reserve" | "sigma" | "haircut" | "tier";

const isPhantom = (p: PoolRec) => p.flags.phantom_reserve || p.flags.wash_volume;

export default function Home() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [calib, setCalib] = useState<{ horizons: Record<string, { picked_model: string; k99_design: number; holdout: { models: Record<string, { hit95: number; hit99_k99?: number; bias_ratio: number }> } }> } | null>(null);
  const [filter, setFilter] = useState<Filter>("real");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("reserve");
  const router = useRouter();
  const [value, setValue] = useState<Value | null>(null);
  const [demo, setDemo] = useState<{ symbol: string; day: string; series: MmPt[] } | null>(null);
  const [k, setK] = useState(1);
  const [ammPools, setAmmPools] = useState<AmmPoolRow[] | null>(null);
  const mm = useMm();

  useEffect(() => {
    fetch(asset("/data/snapshot.json")).then((r) => r.json()).then(setSnap);
    // market-maker example: one fixed day (a static file, not regenerated with the feed)
    fetch(asset("/example/mm-day.json")).then((r) => (r.ok ? r.json() : null)).then((d) => d && setDemo(d)).catch(() => setDemo(null));
    fetch(asset("/data/calibration.json")).then((r) => r.json()).then(setCalib);
    const get = (u: string) => fetch(asset(u)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([get("/data/model.json"), get("/data/amm.json"), get("/data/mm.json")]).then(([m, a, mm]) => {
      setAmmPools(a?.by_k?.["2.0"]?.pools ?? null);
      setValue({
      model: m?.horizons?.["1h"]?.holdout?.dm?.ewma ? { better: m.horizons["1h"].holdout.dm.ewma.pools_better, n: m.n_pools } : null,
      amm: a?.by_k?.["2.0"]?.vs_static_eq ? { pp: a.by_k["2.0"].vs_static_eq.in_range_diff * 100, share: a.by_k["2.0"].vs_static_eq.pools_more_in_range, n: a.by_k["2.0"].n_pools } : null,
      mm: mm?.by_k?.["1.0"]?.vs?.["mc_ewma:fixed"] ? { bps: mm.by_k["1.0"].vs["mc_ewma:fixed"].mean_gain_bps,
        // cost cut vs the same-width fixed spread: (fixed cost - vol-scaled cost) / fixed cost
        cut: mm.by_k["1.0"].mean_pnl_bps.fixed_mc_ewma < 0 ? (mm.by_k["1.0"].mean_pnl_bps.mc_ewma - mm.by_k["1.0"].mean_pnl_bps.fixed_mc_ewma) / -mm.by_k["1.0"].mean_pnl_bps.fixed_mc_ewma : null,
        share: mm.by_k["1.0"].vs["mc_ewma:fixed"].pools_better,
        n: mm.n_pools, cost: mm.protocol.cost_bps_per_fill, be: mm.by_k["1.0"].vs["mc_ewma:fixed"].breakeven_cost_bps ?? null } : null,
      });
    });
  }, []);

  const stats = useMemo(() => {
    if (!snap) return null;
    const ps = snap.pools;
    const phantom = ps.filter(isPhantom).length;
    const real = ps.filter((p) => !isPhantom(p));
    const crit = real.filter((p) => Object.entries(p.flags).some(([k, v]) => v && CRITICAL.has(k))).length;
    const lendable = ps.filter((p) => p.tier !== "D").length;
    return { n: ps.length, phantom, real: real.length, crit, lendable };
  }, [snap]);

  const rows = useMemo(() => {
    if (!snap) return [];
    let ps = snap.pools;
    if (filter === "real") ps = ps.filter((p) => !isPhantom(p));
    if (filter === "lendable") ps = ps.filter((p) => p.tier !== "D");
    if (filter === "flagged") ps = ps.filter(isPhantom);
    const s = q.trim().toLowerCase();
    if (s) ps = ps.filter((p) => p.symbol.toLowerCase().includes(s) || p.name.toLowerCase().includes(s) || p.pool.toLowerCase() === s || p.base_mint.toLowerCase() === s);
    const key = (p: PoolRec) =>
      sort === "reserve" ? -p.risk.reserve_usd : sort === "sigma" ? -(p.sigma["24h"] ?? 0) : sort === "haircut" ? (p.haircut ?? 1) : "ABCD".indexOf(p.tier);
    return [...ps].sort((a, b) => key(a) - key(b));
  }, [snap, filter, q, sort]);

  const h24 = calib?.horizons?.["24h"];
  const pick = h24?.picked_model ?? "ewma";

  return (
    <>
      <section className="liquidity-hero" aria-labelledby="liquidity-title">
        <div className="liquidity-pitch">
          <h1 id="liquidity-title">Less sting. More edge.</h1>
          <p className="hero-evidence">
            <strong>{value?.mm ? `${value.mm.bps > 0 ? "+" : ""}${value.mm.bps.toFixed(1)}` : "+1.8"} bp/hour</strong>
            {" "}saved per unit quoted in the market-maker backtest.
          </p>
          <p className="lead">
            On-chain volatility forecasts for long-tail Solana pools let a maker quote by σ: about{" "}
            <b>20% lower market-making cost</b> than a fixed spread (19% vs the same width in the 112-pool backtest; 20% vs a
            tuned spread on real Solana swaps). Room to quote tighter or charge lower fees, and win the flow.
          </p>
          <div className="hero-actions">
            <a className="btn" href="#how-to-use">How to use ↓</a>
            <a className="btn ghost" href="#maker">How it works ↓</a>
          </div>
          <p className="hero-method">
            Same-width backtest: ±1σ quotes, {value?.mm?.n ?? 112} pools, {value?.mm?.cost ?? 10} bp per fill.
            Both strategies lost money; volatility-aware quotes lost less. <Link href="/amm">Backtests →</Link>
          </p>
        </div>
        <figure className="hero-film">
          <video controls playsInline preload="none" poster={asset("/demo/poster.png")}
            width={1080} height={1080} aria-label="Long Tail: a one-minute animated demo of volatility-aware liquidity">
            <source src={asset("/demo/long-tail-60s.mp4")} type="video/mp4" />
            <a href={asset("/demo/long-tail-60s.mp4")}>Download the one-minute Long Tail demo</a>
          </video>
          <figcaption>Forecast the weather. Find your calm. <span>60 seconds · sound optional</span></figcaption>
        </figure>
      </section>

      <div className="grid g4">
        <div className="panel stat"><div className="v">{stats?.n ?? "…"}</div><div className="l">pools tracked (older than 45 days, reserve ≥ $100k, plus curated)</div></div>
        <div className="panel stat"><div className="v bad">{stats?.phantom ?? "…"}</div><div className="l">phantom / wash pools: the reserve or volume CoinGecko lists is not real liquidity</div></div>
        <div className="panel stat"><div className="v good">{stats?.lendable ?? "…"}</div><div className="l">pools in tiers A–C (acceptable as collateral with the haircut shown)</div></div>
        <div className="panel stat">
          <div className="v">{h24 ? pct(h24.holdout.models[pick].hit95, 1) : "…"}</div>
          <div className="l">of 24h moves fell inside the ±1.96σ band out of sample (target 95%). <Link href="/calibration">Performance →</Link></div>
        </div>
      </div>

      {value && (value.model || value.amm || value.mm) && (
        <>
          <h2 className="mt">What the forecast is worth (backtests on each pool&apos;s last 40% of hours)</h2>
          <div className="grid g3">
            {value.model && (
              <div className="panel stat">
                <div className="v good">{pct(value.model.better, 0)}</div>
                <div className="l">of {value.model.n} pools where the market-corrected EWMA (own vol + BTC + SOL) predicted the next hour&apos;s volatility better than the plain EWMA</div>
              </div>
            )}
            {value.amm && (
              <div className="panel stat">
                <div className="v good">+{value.amm.pp.toFixed(1)} pp</div>
                <div className="l">AMM / LP: more of the hours with the price inside the range (±2σ, vol-scaled) than a fixed range with the same liquidity per dollar; {pct(value.amm.share, 0)} of {value.amm.n} pools</div>
              </div>
            )}
            {value.mm && (
              <div className="panel stat">
                <div className={`v ${value.mm.bps > 0 ? "good" : "amber"}`}>{value.mm.cut !== null ? `−${(value.mm.cut * 100).toFixed(0)}% cost` : `${value.mm.bps > 0 ? "+" : ""}${value.mm.bps.toFixed(1)} bp/hour`}</div>
                <div className="l">Market maker: lower market-making cost with ±1σ vol-scaled quotes than with a fixed spread of the same average width ({value.mm.bps > 0 ? "+" : ""}{value.mm.bps.toFixed(1)} bp per hour saved per unit quoted, {pct(value.mm.share, 0)} of {value.mm.n} pools). Real Solana swaps, each pool tuned: 20% lower too. The saving holds up to ~{value.mm.be ? value.mm.be.toFixed(0) : "–"} bp in fees per fill: room to quote tighter and win flow</div>
              </div>
            )}
          </div>
          <p className="small">How these were measured: <Link href="/calibration">forecast performance →</Link> · <Link href="/amm">AMM and market-maker backtests →</Link></p>
        </>
      )}

      {demo && (
        <>
          <h2 className="mt" id="maker" style={{ scrollMarginTop: 72 }}>How a market maker uses it</h2>
          <p className="lead">
            Every hour the maker quotes bid and ask around the price at ±k·σ, where σ is the oracle&apos;s next-hour forecast.
            Calm hours get tight quotes, wild hours wide ones. A fixed spread with the same average width is wide when it
            doesn&apos;t need to be and tight when it gets picked off.
          </p>
          <div className="filters">
            {[1, 2].map((kk) => <button key={kk} className={k === kk ? "on" : ""} onClick={() => setK(kk)}>±{kk}σ</button>)}
          </div>
          <div className="grid g2">
            <div className="panel">
              <SpreadChart series={demo.series} symbol={demo.symbol} k={k} hours={24}
                title={`Example: ${demo.symbol} on Monday ${new Date(demo.day + "T00:00:00Z").toUTCString().slice(5, 16)} (UTC), quotes at ±${k}σ`}
                note="This is one fixed example day, not live data and not updated." />
            </div>
            <div className="panel">
              <h3 id="how-to-use" style={{ scrollMarginTop: 72 }}>How to use: on-chain market maker (Solana program, Rust)</h3>
              <p className="muted small" style={{ marginTop: 0 }}>
                Read one account, the pool&apos;s feed PDA, and scale your quotes by σ. Off-chain bots read the same feed
                or the <Link href="/subscribe">API →</Link>
              </p>
              <pre className="code" style={{ maxHeight: 360, overflow: "auto" }}>{RUST_MM}</pre>
              <p className="muted small">
                <code>program/programs/example_mm</code>: reads the oracle&apos;s next-hour σ on-chain and stores bid and ask; it pulls
                its quotes on a stale forecast or a tier-D pool (tested with LiteSVM). The same rule as an off-chain bot (TypeScript) is in the{" "}
                <Link href="/amm#samples">samples →</Link>
              </p>
            </div>
          </div>
          {mm?.by_k && (
            <div className="panel mt">
              <h3>Backtest of this rule: {mm.n_pools} pools, hold-out, {mm.protocol.cost_bps_per_fill} bp cost per fill</h3>
              <div className="tablewrap"><table style={{ fontSize: 13 }}>
                <thead><tr><th>Quotes</th><th className="num">vs fixed</th><th className="num" style={{ whiteSpace: "normal" }}>pools<br />better</th><th className="num">P&amp;L</th></tr></thead>
                <tbody>
                  {mm.protocol.k_values.map((kk) => {
                    const b = mm.by_k[kk.toFixed(1)], v = b?.vs?.["mc_ewma:fixed"];
                    if (!v) return null;
                    return (
                      <tr key={kk} style={kk === k ? { background: "var(--panel2)" } : undefined}>
                        <td>±{kk}σ</td>
                        <td className={`num ${v.mean_gain_bps > 0 && v.t >= 2 ? "good" : ""}`}>{v.mean_gain_bps >= 0.05 ? "+" : ""}{fixed(v.mean_gain_bps, 1)}</td>
                        <td className="num">{pct(v.pools_better, 0)}</td>
                        <td className="num">{fixed(b.mean_pnl_bps.mc_ewma, 1)}<span className="muted"> / {fixed(b.mean_pnl_bps.fixed_mc_ewma, 1)}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table></div>
              <p className="muted small">
                All in bp per hour per unit quoted, at {mm.protocol.cost_bps_per_fill} bp cost per fill. &quot;vs fixed&quot;: cost saved against a constant spread with the same average width; t-stats by
                row: {mm.protocol.k_values.map((kk) => fixed(mm.by_k[kk.toFixed(1)]?.vs?.["mc_ewma:fixed"]?.t, 1)).join(", ")} (green: t ≥ 2); &quot;P&amp;L&quot;:
                vol-scaled / fixed. Fitting the width to the forecast cuts what a maker pays to informed flow, most at ±1σ: a lower cost
                base a maker can pass on as tighter quotes or lower fees, which makes it more competitive against fixed-spread makers.
                On real Solana swaps (follow-up test: 95 pools, 3–13 Dec, pool fees, price impact and transaction fees counted), with each pool tuned on earlier days, vol-scaled quotes cost 20% less than the best fixed spread (5.2 vs 6.5 bp/hour).{" "}
                <Link href="/amm">Full market-maker backtest and caveats →</Link> · <Link href="/calibration">Forecast performance →</Link>
              </p>
            </div>
          )}
        </>
      )}

      {ammPools?.length ? (
        <>
          <h2 className="mt">Coin by coin: AMM ranges</h2>
          <p className="lead">
            For each coin, a liquidity range re-centred daily at ±2σ (24h forecast) against a static range with the same
            liquidity per dollar, on the hold-out hours: does the vol-scaled range keep the price in range more often?
            Green bars: yes. <Link href="/amm">Method and the market-maker view →</Link>
          </p>
          <AmmByCoin pools={ammPools} k={2} holdout="each pool's last 40% of hours (hold-out)" coins={snap?.pools} />
          <h2 className="mt">All pools</h2>
        </>
      ) : null}

      <div className="filters">
        {(["real", "lendable", "flagged", "all"] as Filter[]).map((f) => (
          <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
            {f === "real" ? "Real pools" : f === "lendable" ? "Tier A–C" : f === "flagged" ? "Phantom / wash" : "All"}
          </button>
        ))}
        <span className="spacer" />
        <select className="in" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="reserve">Sort: reserve</option>
          <option value="sigma">Sort: typical move 24h</option>
          <option value="haircut">Sort: haircut</option>
          <option value="tier">Sort: tier</option>
        </select>
        <input className="search" placeholder="Search symbol, pool or mint" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="panel tablewrap" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              <th>Tier</th><th>Pool</th><th>DEX</th>
              <th className="num" title="forecast standard deviation of the price move">Typical move 1h</th><th className="num">24h</th><th className="num">7d</th>
              <th className="num">Haircut @$10k</th><th className="num">Reserve</th><th className="num">Vol 24h</th><th>Flags</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 300).map((p) => (
              <tr key={p.pool} className="row" onClick={() => router.push(`/pool/${p.pool}`)}>
                <td><Tier t={p.tier} /></td>
                <td><b>{p.symbol}</b> <span className="muted small">{p.name}</span></td>
                <td className="muted">{p.dex}</td>
                <td className="num">{pct(p.sigma["1h"], 2)}</td>
                <td className="num">{pct(p.sigma["24h"])}</td>
                <td className="num">{pct(p.sigma["7d"])}</td>
                <td className="num">{pct(p.haircut, 0)}</td>
                <td className="num">{usd(p.risk.reserve_usd)}</td>
                <td className="num">{usd(p.risk.volume_24h_usd)}</td>
                <td><Flags flags={p.flags} max={3} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!snap && <div className="muted" style={{ padding: 16 }}>Loading…</div>}
      </div>
      <p className="muted small">
        Typical move = the forecast standard deviation (σ) of the price change over the next hour, day or week, not annualised:
        for normally distributed moves about 2 in 3 would be smaller; DEX hours are often flat, so more are (model picked on
        the design period: {pick}). Haircut = 99% downside move over 24h (k99 = {h24?.k99_design.toFixed(2) ?? "…"}σ, calibrated out of
        sample) + price impact of selling $10k into the pool. Snapshot {snap ? ago(snap.generated_at) : "…"}.
      </p>
    </>
  );
}
