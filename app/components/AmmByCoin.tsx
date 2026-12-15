"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fixed, pct, price, usd } from "@/lib/format";
import type { PoolRec } from "@/lib/types";

/** One pool's hold-out backtest at one k (engine/longtail/amm.py, amm.json by_k[k].pools). */
export type AmmPoolRow = {
  pool: string; symbol: string;
  dynamic_in_range: number; dynamic_efficiency: number; dynamic_mean_width: number;
  static_eq_in_range: number; static_eq_efficiency: number;
};

type Row = { pool: string; symbol: string; dyn: number; sta: number; dIn: number; dEff: number; width: number };
type Metric = "dIn" | "dEff";
const METRICS: Record<Metric, { label: string; unit: string }> = {
  dIn: { label: "Extra time in range", unit: "pp" },
  dEff: { label: "Fees/$ edge", unit: "%" },
};

export function rows(pools: AmmPoolRow[]): Row[] {
  return pools
    .filter((p) => p.static_eq_efficiency > 0 && p.dynamic_efficiency > 0)
    .map((p) => ({
      pool: p.pool, symbol: p.symbol, dyn: p.dynamic_in_range, sta: p.static_eq_in_range,
      dIn: (p.dynamic_in_range - p.static_eq_in_range) * 100,
      dEff: (p.dynamic_efficiency / p.static_eq_efficiency - 1) * 100,
      width: p.dynamic_mean_width,
    }));
}

/** Per-coin benefit of the vol-scaled range over a static range with the same liquidity per dollar. */
export default function AmmByCoin({ pools, k, holdout = "same hold-out as the table above", coins }: { pools: AmmPoolRow[]; k: number; holdout?: string; coins?: PoolRec[] }) {
  const [metric, setMetric] = useState<Metric>("dIn");
  const [all, setAll] = useState(false);
  const data = useMemo(() => rows(pools).sort((a, b) => b[metric] - a[metric]), [pools, metric]);
  if (!data.length) return null;
  const better = data.filter((r) => r[metric] > 0).length;
  const median = [...data].sort((a, b) => a[metric] - b[metric])[Math.floor(data.length / 2)][metric];
  const shown = all ? data : [...data.slice(0, 6), ...data.slice(-4)];
  const m = METRICS[metric];
  const sgn = (v: number, d = 1) => (v > 0 ? "+" : "") + fixed(v, d);
  const byPool = new Map((coins ?? []).map((c) => [c.pool, c]));

  return (
    <div className="panel">
      <div className="filters" style={{ marginBottom: 8 }}>
        {(Object.keys(METRICS) as Metric[]).map((key) => (
          <button key={key} className={metric === key ? "on" : ""} onClick={() => setMetric(key)}>{METRICS[key].label}</button>
        ))}
      </div>
      <div className="grid g3">
        <div className="stat"><div className={`v ${better * 2 > data.length ? "good" : "amber"}`}>{better} / {data.length}</div><div className="l">coins where vol-scaling wins ({m.label.toLowerCase()})</div></div>
        <div className="stat"><div className="v">{sgn(median, 2)} {m.unit}</div><div className="l">median coin</div></div>
        <div className="stat"><div className="v" style={{ fontSize: 17 }}>{data[0].symbol} {sgn(data[0][metric])} · {data[data.length - 1].symbol} {sgn(data[data.length - 1][metric])}</div><div className="l">best · worst coin ({m.unit})</div></div>
      </div>
      <div className="chart" style={{ height: 200 }}>
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} barCategoryGap={1}>
            <CartesianGrid stroke="#232d3b" vertical={false} />
            <XAxis dataKey="symbol" tick={false} stroke="#8b98a9" height={6} />
            <YAxis stroke="#8b98a9" fontSize={11} width={40} tickFormatter={(v) => `${v}${m.unit === "%" ? "%" : ""}`} />
            <ReferenceLine y={0} stroke="#8b98a9" />
            <Tooltip cursor={{ fill: "rgba(139,152,169,0.12)" }} allowEscapeViewBox={{ x: false, y: true }}
              content={({ active, payload }) => (active && payload?.length
                ? <CoinTip r={payload[0].payload as Row} c={byPool.get((payload[0].payload as Row).pool)} k={k} sgn={sgn} /> : null)} />
            <Bar dataKey={metric} isAnimationActive={false}>
              {data.map((r) => <Cell key={r.pool} fill={r[metric] > 0 ? "#5ec8a0" : r[metric] < 0 ? "#e5534b" : "#8b98a9"} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="muted small">One bar per coin (one real pool each), sorted; hover or tap a bar for the coin and what the vol-scaled range gains its AMM. k = {k}, {holdout}.</p>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Coin</th><th className="num">in range</th><th className="num">Δ pp</th><th className="num">fees/$</th></tr></thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={r.pool} style={!all && i === 6 ? { borderTop: "2px dashed #232d3b" } : undefined}>
                <td><Link href={`/pool/${r.pool}`}>{r.symbol}</Link></td>
                <td className="num">{pct(r.dyn)}<div className="muted small">static {pct(r.sta)}</div></td>
                <td className={`num ${r.dIn > 0 ? "good" : r.dIn < 0 ? "bad" : ""}`}>{sgn(r.dIn)}</td>
                <td className={`num ${r.dEff > 0 ? "good" : r.dEff < 0 ? "bad" : ""}`}>{sgn(r.dEff)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="filters mt"><button onClick={() => setAll(!all)}>{all ? "Show best and worst only" : `Show all ${data.length} coins`}</button></div>
      <p className="muted small" style={{ lineHeight: 1.55 }}>
        Static = a fixed range with the same liquidity per dollar (harmonic-mean width). Δ pp = extra share of hourly closes
        in range; fees/$ = ratio of (share in range ÷ width), a proxy for fees per dollar. Each coin has only its own
        hold-out days, so single coins are noisy: read the spread, not any one bar.
      </p>
    </div>
  );
}

/** Hover card for one coin: market stats from the snapshot, then the vol-scaled range against the static one. */
function CoinTip({ r, c, k, sgn }: { r: Row; c?: PoolRec; k: number; sgn: (v: number, d?: number) => string }) {
  const tone = (v: number) => (v > 0 ? "good" : v < 0 ? "bad" : "");
  const kv = (l: string, v: string, cls = "") => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span className="muted">{l}</span><span className={cls}>{v}</span></div>
  );
  return (
    <div className="panel small" style={{ margin: 0, padding: "8px 10px", minWidth: 200, maxWidth: 240, lineHeight: 1.5 }}>
      <div style={{ fontWeight: 600 }}>{r.symbol}{c ? <span className="muted"> · {c.dex}{c.tier ? ` · tier ${c.tier}` : ""}</span> : null}</div>
      {c ? (
        <>
          {kv("price", price(c.price_usd))}
          {kv("liquidity", usd(c.risk.reserve_usd))}
          {kv("24h volume", usd(c.risk.volume_24h_usd))}
          {kv("σ next 24h", pct(c.sigma["24h"]))}
        </>
      ) : null}
      <div className="muted" style={{ marginTop: 6 }}>Vol-scaled range (±{k}σ) vs static</div>
      {kv("avg width", `±${fixed(r.width * 100, 1)}%`)}
      {kv("in range", `${pct(r.dyn)} vs ${pct(r.sta)}`)}
      {kv("extra time in range", `${sgn(r.dIn)} pp`, tone(r.dIn))}
      {kv("fees per $ edge", `${sgn(r.dEff)}%`, tone(r.dEff))}
    </div>
  );
}
