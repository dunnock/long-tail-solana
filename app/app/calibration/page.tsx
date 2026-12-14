"use client";
import { useEffect, useState } from "react";
import { CartesianGrid, Legend, Line, ResponsiveContainer, ComposedChart, Tooltip, XAxis, YAxis } from "recharts";
import { pct, fixed } from "@/lib/format";
import { ModelPanel } from "@/components/ModelPanel";
import { Sig } from "@/components/Sigma";
import { asset } from "@/lib/base";

type M = { qlike: number; mse_var: number; bias_ratio: number; median_rv_over_f: number; hit95: number; hit99: number; q99_absz: number; hit99_k99?: number; pool_win_share_vs_cc?: number };
type Eval = { n_obs: number; n_pools: number; models: Record<string, M>; dm_vs_cc: Record<string, { mean_diff: number; t: number; p: number; p_holm?: number }> };
type H = { picked_model: string; k99_design: number; design: Eval; holdout: Eval; curve: { forecast_sigma: number; realised_sigma: number; n: number }[]; curve_baseline: { forecast_sigma: number; realised_sigma: number; n: number }[]; period: string[] };
type Calib = { protocol: Record<string, unknown>; horizons: Record<string, H>; n_comparisons: number; pools: { symbol: string; hours: number }[]; excluded_phantom_or_wash: number; generated_at: number };

const NAMES: Record<string, string> = { ewma: "EWMA", cc: "Close-to-close (naive)", park: "Parkinson", gk: "Garman-Klass" };

export default function Calibration() {
  const [c, setC] = useState<Calib | null>(null);
  const [hz, setHz] = useState("24h");
  useEffect(() => { fetch(asset("/data/calibration.json")).then((r) => r.json()).then(setC); }, []);
  if (!c) return <p className="muted" style={{ marginTop: 30 }}>Loading…</p>;
  const h = c.horizons[hz];
  const ho = h.holdout;
  const curve = h.curve.map((p, i) => ({
    f: p.forecast_sigma * 100, r: p.realised_sigma * 100,
    fb: h.curve_baseline[i] ? h.curve_baseline[i].forecast_sigma * 100 : null,
    rb: h.curve_baseline[i] ? h.curve_baseline[i].realised_sigma * 100 : null,
  }));
  const maxv = Math.max(...curve.map((p) => Math.max(p.f, p.r)));
  const diag = [{ f: 0, d: 0 }, { f: maxv, d: maxv }];
  const best = ho.models[h.picked_model];
  const park = ho.models.park, gk = ho.models.gk;

  return (
    <>
      <h1>Performance: are the forecasts right?</h1>
      <p className="lead">
        Every forecast uses only data available at the forecast hour. Each pool&apos;s history is split in time:
        the first 60% (design) picks the published model and the tail multiplier k99; the last 40% (hold-out) is
        scored once. {c.pools.length} pools with ≥ 60 days of hourly bars; {c.excluded_phantom_or_wash} phantom or wash pools
        excluded because their price is not a market. {c.n_comparisons} model-vs-baseline tests, Holm-adjusted.
      </p>

      <div className="filters">
        {Object.keys(c.horizons).map((k) => (
          <button key={k} className={hz === k ? "on" : ""} onClick={() => setHz(k)}>{k} horizon</button>
        ))}
        <span className="muted small">hold-out {h.period[0].slice(0, 10)} → {h.period[1].slice(0, 10)} (per-pool split) · {ho.n_obs.toLocaleString("en-US")} pool-hours</span>
      </div>

      <div className="grid g4">
        <div className="panel stat"><div className="v">{NAMES[h.picked_model]}</div><div className="l">picked on the design period (lowest QLIKE)</div></div>
        <div className="panel stat"><div className={`v ${Math.abs(best.hit95 - 0.95) < 0.015 ? "good" : "amber"}`}>{pct(best.hit95)}</div><div className="l">hold-out moves inside ±1.96σ (target 95%)</div></div>
        <div className="panel stat"><div className={`v ${Math.abs((best.hit99_k99 ?? 0) - 0.99) < 0.006 ? "good" : "amber"}`}>{pct(best.hit99_k99 ?? null)}</div><div className="l">inside ±k99·σ, k99 = {fixed(h.k99_design)} from design (target 99%); a Gaussian 2.576σ gives {pct(best.hit99)}</div></div>
        <div className="panel stat"><div className="v">{fixed(best.bias_ratio, 2)}</div><div className="l">mean realised / mean forecast variance (1 = unbiased); median ratio {fixed(best.median_rv_over_f, 2)}</div></div>
      </div>

      <div className="grid g2 mt">
        <div className="panel">
          <h3><Sig>{`Calibration curve, hold-out: forecast σ deciles vs realised σ (${hz}, %)`}</Sig></h3>
          <div className="chart" style={{ height: 300 }}>
            <ResponsiveContainer>
              <ComposedChart data={curve}>
                <CartesianGrid stroke="#232d3b" />
                <XAxis type="number" dataKey="f" domain={[0, "auto"]} stroke="#8b98a9" fontSize={11} tickFormatter={(v) => v.toFixed(1)} name="forecast σ" />
                <YAxis type="number" stroke="#8b98a9" fontSize={11} width={40} domain={[0, "auto"]} />
                <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} formatter={(v) => `${Number(v).toFixed(2)}%`} labelFormatter={(v) => `forecast ${Number(v).toFixed(2)}%`} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line data={diag} dataKey="d" stroke="#8b98a9" strokeDasharray="4 4" dot={false} name="perfect" isAnimationActive={false} />
                <Line dataKey="r" stroke="#5ec8a0" strokeWidth={2} dot={{ r: 3, fill: "#5ec8a0" }} name={`${NAMES[h.picked_model]} (realised)`} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <p className="muted small">Each point: one decile of forecasts; y = √(mean realised variance) in that decile. On the dashed line the forecast is right on average.</p>
        </div>
        <div className="panel">
          <h3>Hold-out scores by model ({hz})</h3>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Model</th><th className="num">QLIKE</th><th className="num">bias</th><th className="num">±1.96σ</th><th className="num">pools beat naive</th><th className="num">DM t</th><th className="num">p (Holm)</th></tr></thead>
              <tbody>
                {Object.entries(ho.models).map(([m, v]) => {
                  const dm = ho.dm_vs_cc[m];
                  return (
                    <tr key={m}>
                      <td>{NAMES[m]}{m === h.picked_model ? " ★" : ""}</td>
                      <td className="num">{fixed(v.qlike, 3)}</td>
                      <td className="num">{fixed(v.bias_ratio, 2)}</td>
                      <td className="num">{pct(v.hit95)}</td>
                      <td className="num">{m === "cc" ? "–" : pct(v.pool_win_share_vs_cc ?? null, 0)}</td>
                      <td className="num">{dm ? fixed(dm.t, 2) : "–"}</td>
                      <td className="num">{dm ? fixed(dm.p_holm ?? null, 3) : "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">QLIKE = ln F + RV/F, lower is better, robust to the noisy realised-variance proxy. DM t &lt; 0 means the model beats the naive close-to-close baseline (Newey-West, lag = horizon).</p>
        </div>
      </div>

      <div className="grid g2 mt">
        <div className="note">
          <b>Finding 1: range estimators overstate DEX volatility.</b> Parkinson and Garman-Klass use the hourly high and
          low. On AMM pools those extremes are set by single trades (sandwiches, large swaps that revert), so their
          variance comes out {fixed(1 / park.bias_ratio, 1)}x and {fixed(1 / gk.bias_ratio, 1)}x the realised variance in the hold-out. On a simulated
          random walk the same code is unbiased (engine tests), so this is a property of DEX data, not a bug.
        </div>
        <div className="note warn">
          <b>Finding 2: tails are fat; Gaussian bands are not enough.</b> A ±2.576σ band holds only {pct(best.hit99)} of
          hold-out moves instead of 99%. The feed uses k99 = {fixed(h.k99_design)}σ, set on the design period, which gives {pct(best.hit99_k99 ?? null)} out
          of sample. That multiplier, not a normal quantile, sizes the haircut.
        </div>
        <div className="note warn">
          <b>Limits.</b> The panel holds pools that are still liquid today (old dead pools are not in the screen), so
          rug pulls are under-represented and the tail multiplier is likely optimistic for brand-new tokens. Differences
          between EWMA and the naive baseline are modest; after Holm adjustment they are {Object.values(ho.dm_vs_cc).every((d) => (d.p_holm ?? 1) > 0.05) ? "not significant at 5%" : "partly significant"} for this horizon.
        </div>
        <div className="note">
          <b>Protocol.</b> Models: EWMA (λ by horizon: 0.94 / 0.99 / 0.998), close-to-close, Parkinson, Garman-Klass;
          windows 24 h / 7 d / 30 d. All parameters fixed before the first run; floor (10 bp)² per hour for every model.
          Realised variance = sum of squared hourly log returns over the next h hours. Code: <code>engine/longtail/calibrate.py</code>.
        </div>
      </div>

      <ModelPanel />
    </>
  );
}
