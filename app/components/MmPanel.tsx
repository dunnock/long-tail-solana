"use client";
// Market-maker backtest (engine/longtail/mm.py -> /data/mm.json) and the spread chart for one pool.
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fixed, pct } from "@/lib/format";
import { Sig } from "@/components/Sigma";
import { asset } from "@/lib/base";

type Cmp = { mean_gain_bps: number; median_gain_bps: number; t: number; pools_better: number; sign_p: number; breakeven_cost_bps?: number | null };
type K = {
  mean_pnl_bps: Record<string, number>; mean_spread_bps: Record<string, number>; fills_per_hour: Record<string, number>;
  median_worst5_day_bps: Record<string, number>; vs: Record<string, Cmp>;
};
export type MmReport = {
  protocol: { cost_bps_per_fill: number; k_values: number[] }; n_pools: number; by_k: Record<string, K>;
  tuned: { mean_pnl_bps: Record<string, number>; vs: Record<string, Cmp>; pools_profitable?: Record<string, number>; median_fixed_half_spread_bps?: number; fixed_at_grid_top?: number };
};
export type MmPt = { t: number; price: number | null; sigma1_ewma?: number | null; sigma1_mc_ewma?: number | null };

const sgn = (v: number, d = 1) => (v > 0 ? "+" : "") + fixed(v, d);

export function useMm() {
  const [mm, setMm] = useState<MmReport | null>(null);
  useEffect(() => { fetch(asset("/data/mm.json")).then((r) => (r.ok ? r.json() : null)).then(setMm).catch(() => setMm(null)); }, []);
  return mm;
}

/** Last 7 days of one pool: price and the quotes a maker would post at ±k·σ1h (both forecasts) vs a fixed spread. */
export function SpreadChart({ series, symbol, k, hours = 168, title, note }: { series: MmPt[]; symbol: string; k: number; hours?: number; title?: string; note?: string }) {
  const rows = useMemo(() => {
    const clamp = (s: number) => Math.min(0.25, Math.max(5e-4, s)); // as the engine: 5 bp .. 25%
    const win = series.slice(-(hours + 1));
    // the quote posted at the previous close is live during this hour; hours without both forecasts get no quote
    const live = win.slice(1).map((p, i) => ({ p, prev: win[i] }))
      .filter(({ p, prev }) => p.price && prev.price && prev.sigma1_mc_ewma && prev.sigma1_ewma);
    if (live.length < Math.min(24, hours)) return null;
    const fixedHalf = live.reduce((a, { prev }) => a + clamp(k * (prev.sigma1_mc_ewma as number)), 0) / live.length; // same average spread
    const byT = new Map(live.map((x) => [x.p.t, x.prev]));
    return {
      fixedHalf,
      data: win.slice(1).map((p) => {
        const prev = byT.get(p.t);
        if (!prev) return { t: p.t * 1000, price: p.price };
        const c = prev.price as number, m = clamp(k * (prev.sigma1_mc_ewma as number)), e = clamp(k * (prev.sigma1_ewma as number));
        return { t: p.t * 1000, price: p.price, ma: c * Math.exp(m), mb: c * Math.exp(-m), ea: c * Math.exp(e), eb: c * Math.exp(-e),
          fa: c * Math.exp(fixedHalf), fb: c * Math.exp(-fixedHalf) };
      }),
    };
  }, [series, k, hours]);
  if (!rows) return <p className="muted small">No next-hour forecasts for this pool yet.</p>;
  return (
    <>
      <h3><Sig>{title ?? `${symbol}: quotes at ±${k}σ next hour, last 7 days`}</Sig></h3>
      <div className="chart" style={{ height: 300 }}>
        <ResponsiveContainer>
          <ComposedChart data={rows.data}>
            <CartesianGrid stroke="#232d3b" />
            <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} stroke="#8b98a9" fontSize={11}
              ticks={hours <= 48 ? rows.data.filter((r) => (r.t / 3_600_000) % 6 === 0).map((r) => r.t) : undefined}
              tickFormatter={(v) => hours <= 48 ? new Date(v).toISOString().slice(11, 16) : new Date(v).toISOString().slice(5, 10)} />
            <YAxis scale="log" domain={["auto", "auto"]} stroke="#8b98a9" fontSize={11} width={56} tickFormatter={(v) => Number(v).toPrecision(3)} allowDataOverflow />
            <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} labelFormatter={(v) => new Date(Number(v)).toISOString().slice(0, 13).replace("T", " ")} formatter={(v) => Number(v).toPrecision(5)} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Line dataKey="fa" stroke="#f2b84b" strokeDasharray="4 3" dot={false} name="fixed spread" isAnimationActive={false} strokeWidth={1.1} />
            <Line dataKey="fb" stroke="#f2b84b" strokeDasharray="4 3" dot={false} legendType="none" isAnimationActive={false} strokeWidth={1.1} />
            <Line dataKey="ea" stroke="#8b98a9" dot={false} name="EWMA" isAnimationActive={false} strokeWidth={1} />
            <Line dataKey="eb" stroke="#8b98a9" dot={false} legendType="none" isAnimationActive={false} strokeWidth={1} />
            <Line dataKey="ma" stroke="#5ec8a0" dot={false} name="market-corrected EWMA" isAnimationActive={false} strokeWidth={1.6} />
            <Line dataKey="mb" stroke="#5ec8a0" dot={false} legendType="none" isAnimationActive={false} strokeWidth={1.6} />
            <Line dataKey="price" stroke="#e6edf3" dot={false} name="price" isAnimationActive={false} strokeWidth={1.2} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="muted small">Each hour the maker posts bid and ask around the last close; a side fills when the hour&apos;s high or low
        reaches it (the chart shows closes only).
        The fixed spread (±{fixed(rows.fixedHalf * 100, 2)}%) has the same average width as the market-corrected one: the
        difference is only <i>when</i> the quotes are wide.{note ? ` ${note}` : ""}</p>
    </>
  );
}

export function MmPanel({ series, symbol }: { series: MmPt[] | null; symbol: string }) {
  const mm = useMm();
  const [k, setK] = useState(1);
  const b = mm?.by_k?.[k.toFixed(1)];
  if (!mm || !b?.vs?.["mc_ewma:fixed"]) return null;
  const vf = b.vs["mc_ewma:fixed"], ve = b.vs["mc_ewma:ewma"], vsh = b.vs["mc_ewma:shuffled"];
  const tf = mm.tuned.vs["mc_ewma:fixed"];
  const rows: [string, string, string][] = [
    ["Market-corrected", "mc_ewma", "mc_ewma"], ["EWMA", "ewma", "ewma"],
    ["Fixed (same avg)", "fixed_mc_ewma", "mc_ewma"], ["Placebo (shuffled)", "shuffled_mc_ewma", "mc_ewma"],
  ];
  return (
    <>
      <div className="filters">
        {mm.protocol.k_values.map((kk) => <button key={kk} className={k === kk ? "on" : ""} onClick={() => setK(kk)}>±{kk}σ</button>)}
      </div>
      <div className="grid g3">
        <div className="panel stat"><div className={`v ${vf.mean_gain_bps > 0 ? "good" : "amber"}`}>{sgn(vf.mean_gain_bps, 1)} bp/h</div>
          <div className="l">cost saved per hour vs a fixed spread with the same average width, per unit quoted each side ({pct(vf.pools_better, 0)} of {mm.n_pools} coins better, t {fixed(vf.t, 1)}; at a {mm.protocol.cost_bps_per_fill} bp cost per fill{vf.breakeven_cost_bps ? `, holds up to ~${fixed(vf.breakeven_cost_bps, 0)} bp` : ""})</div></div>
        <div className="panel stat"><div className="v">{fixed(b.median_worst5_day_bps.mc_ewma, 0)} vs {fixed(b.median_worst5_day_bps.fixed_mc_ewma, 0)}</div>
          <div className="l">bp, a bad day (5% worst, median coin): market-corrected vs fixed</div></div>
        <div className="panel stat"><div className={`v ${ve.mean_gain_bps > 0 ? "good" : "amber"}`}>{sgn(ve.mean_gain_bps, 1)} bp/h</div>
          <div className="l">market-corrected EWMA vs plain EWMA at the same k ({pct(ve.pools_better, 0)} of coins better, t {fixed(ve.t, 1)})</div></div>
      </div>
      {series && <div className="panel mt"><SpreadChart series={series} symbol={symbol} k={k} /></div>}
      <div className="panel mt">
        <div className="tablewrap">
          <table>
            <thead><tr><th>Rule, ±{k}σ</th><th className="num">bp/h</th><th className="num">spread</th></tr></thead>
            <tbody>
              {rows.map(([label, key, sp]) => (
                <tr key={key}><td>{label}</td><td className={`num ${b.mean_pnl_bps[key] >= 0 ? "good" : "bad"}`}>{fixed(b.mean_pnl_bps[key], 2)}</td>
                  <td className="num">{fixed(b.mean_spread_bps[sp] / 100, 1)}%</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ lineHeight: 1.55 }}>
          bp/h = P&amp;L per hour per unit quoted each side; spread = average bid-ask width. Backtest on {mm.n_pools} pools, each pool&apos;s hold-out (last 40% of its hours). Every hour the maker quotes one unit
          each side at ±kσ around the close; a side fills when the hour&apos;s high or low reaches it, and the fill is flattened at
          the next close paying {mm.protocol.cost_bps_per_fill} bp. P&amp;L = mean per hour, averaged over coins. The market-corrected
          coefficients were fitted on the design period only. Fills come from hourly highs and lows, which on DEX pools include
          single-trade spikes that revert, which favours wide quotes most. No inventory, queue position or rebates.
        </p>
        <div className="note mt">
          <b>What the forecast buys a maker.</b> The main cost of quoting a long-tail token is informed flow: fills just before
          the price runs. With the same spread budget, putting the width in the hours the oracle expects to be wild saves{" "}
          {sgn(vf.mean_gain_bps, 1)} bp per hour at ±{k}σ (cost {fixed(-b.mean_pnl_bps.mc_ewma, 1)} vs {fixed(-b.mean_pnl_bps.fixed_mc_ewma, 1)} bp/h at
          a {mm.protocol.cost_bps_per_fill} bp cost per fill), and the real timing beats the same spreads placed in random hours by{" "}
          {sgn(vsh.mean_gain_bps, 1)} bp/h, so the saving comes from the forecast. A lower cost base is room to quote tighter or
          charge lower fees than a fixed-spread maker. The saving is largest for tight quotes, fades by ±3σ, and holds while costs
          stay below{vf.breakeven_cost_bps ? ` ~${fixed(vf.breakeven_cost_bps, 0)}` : ""} bp per fill (vol-scaled quotes fill more often). On real Solana swaps (follow-up test: 95 pools, 3–13 Dec, pool fees, price impact and transaction fees counted), with each pool tuned on earlier days, vol-scaled quotes cost 20% less than the best fixed spread (5.2 vs 6.5 bp/hour).
          Tuned per coin on past data (one spread or one k per coin, picked on the design period), on bar fills: fixed {sgn(mm.tuned.mean_pnl_bps.fixed, 2)}, market-corrected {sgn(mm.tuned.mean_pnl_bps.mc_ewma, 2)},
          EWMA {sgn(mm.tuned.mean_pnl_bps.ewma, 2)} bp/h (market-corrected beats the tuned fixed spread in {pct(tf.pools_better, 0)} of
          coins). Tuned fixed spreads are wide (median ±{fixed((mm.tuned.median_fixed_half_spread_bps ?? 0) / 100, 1)}%) and live on fills
          from single-trade spikes that revert, which hourly highs and lows over-count.
        </div>
      </div>
    </>
  );
}
