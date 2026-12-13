"use client";
// Hold-out evaluation of the market-corrected EWMA, next hour (engine/longtail/mcewma.py -> /data/model.json).
import { useEffect, useState } from "react";
import { CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fixed, pct } from "@/lib/format";

type M = { qlike: number; bias_ratio: number; median_pool_bias: number; hit95: number; pool_win_share_vs_ewma: number };
type DM = { t: number; p: number; p_holm?: number; pools_better: number; sign_p: number; sign_p_holm?: number; mean_diff: number };
type Curve = { forecast_sigma: number; realised_sigma: number; n: number }[];
type H = { holdout: { n_obs: number; n_pools: number; models: Record<string, M>; dm: Record<string, DM> }; curve: Curve; curve_ewma: Curve; period: string[] };
export type ModelReport = {
  protocol: { picked_N: Record<string, number>; variants_tried: number; forms_tried_on_holdout: string[] };
  horizons: { "1h": H }; n_pools: number; n_comparisons: number;
  coefficients: { N: number; market: boolean; beta: Record<string, number> };
};

const pv = (p: number | null | undefined) => (p == null ? "–" : p < 0.001 ? p.toExponential(0) : p.toFixed(3));
const NAMES: Record<string, string> = { mc_ewma: "MC-EWMA", ewma: "EWMA", own_corr: "Own only", cc: "Naive cc" };

export function ModelPanel() {
  const [m, setM] = useState<ModelReport | null>(null);
  useEffect(() => { fetch("/data/model.json").then((r) => (r.ok ? r.json() : null)).then(setM).catch(() => setM(null)); }, []);
  if (!m?.horizons?.["1h"]?.holdout?.models?.mc_ewma) return null;
  const h = m.horizons["1h"];
  const ho = h.holdout;
  const mc = ho.models.mc_ewma, ew = ho.models.ewma;
  const vsEwma = ho.dm.ewma, vsOwn = ho.dm.own_corr;
  const curve = h.curve.map((p, i) => ({
    f: p.forecast_sigma * 100, r: p.realised_sigma * 100,
    fe: h.curve_ewma[i] ? h.curve_ewma[i].forecast_sigma * 100 : null, re: h.curve_ewma[i] ? h.curve_ewma[i].realised_sigma * 100 : null,
  }));
  const maxv = Math.max(...curve.map((p) => Math.max(p.f, p.r)));
  const b = m.coefficients.beta;
  // BTC and SOL both running at 2x their 7-day level over the last 24 h (lags at that level too)
  const mkt2x = Math.exp(Math.log(2) * Object.entries(b).filter(([k]) => /^(btc|sol)_/.test(k)).reduce((s, [, v]) => s + v, 0));
  const wins = vsEwma.pools_better > 0.5;

  return (
    <>
      <h2 className="mt">Market-corrected EWMA: next hour, with BTC and SOL</h2>
      <p className="lead">
        The feed&apos;s EWMA, multiplied by a correction fitted on {m.n_pools} pools: the token&apos;s {m.coefficients.N === 1 ? "last hour's squared return" : `last ${m.coefficients.N} hourly squared returns`}{" "}
        and 24 h mean relative to its EWMA, the EWMA&apos;s distance from its 7-day mean, the share of flat hours in
        the last day, and BTC&apos;s and SOL&apos;s hourly realised variance relative to their own 7-day level (CoinGecko hourly OHLC).
        One coefficient set for every pool, fitted by minimising QLIKE. Both next-hour numbers, EWMA and market-corrected EWMA, go
        onchain in one <code>publish_hour</code> call while at least one subscription is active.
      </p>
      <p className="muted small">hold-out · {ho.n_pools} pools · {ho.n_obs.toLocaleString("en-US")} pool-hours · {h.period.map((s) => s.slice(0, 10)).join(" → ")} (whole panel)</p>
      <div className="grid g4">
        <div className="panel stat"><div className={`v ${wins ? "good" : "amber"}`}>{pct(vsEwma.pools_better, 0)}</div>
          <div className="l">pools where MC-EWMA has the lower loss than EWMA (sign test p {pv(vsEwma.sign_p_holm ?? vsEwma.sign_p)}, Holm)</div></div>
        <div className="panel stat"><div className={`v ${vsEwma.t < 0 ? "good" : "amber"}`}>{fixed(vsEwma.t, 2)}</div>
          <div className="l">DM t vs EWMA on the cross-pool mean loss, &lt; 0 = MC-EWMA better (p Holm {pv(vsEwma.p_holm)})</div></div>
        <div className="panel stat"><div className={`v ${Math.abs(Math.log(mc.median_pool_bias)) < 0.2 ? "good" : "amber"}`}>{fixed(mc.median_pool_bias, 2)}</div>
          <div className="l">realised ÷ forecast variance, median pool (EWMA {fixed(ew.median_pool_bias, 2)}; 1 = unbiased)</div></div>
        <div className="panel stat"><div className={`v ${Math.abs(Math.log(mc.bias_ratio)) < 0.1 ? "good" : "amber"}`}>{fixed(mc.bias_ratio, 2)}</div>
          <div className="l">realised ÷ forecast variance, all pools summed (EWMA {fixed(ew.bias_ratio, 2)}): &gt; 1 = too low in the wildest pools</div></div>
        <div className="panel stat"><div className="v">{pct(vsOwn.pools_better, 0)}</div>
          <div className="l">pools where MC-EWMA beats the own-only version (no BTC/SOL, {m.protocol.picked_N.own_corr} lags vs {m.protocol.picked_N.mc_ewma}; DM t {fixed(vsOwn.t, 2)})</div></div>
      </div>
      <div className="grid g2 mt">
        <div className="panel">
          <h3>Calibration, hold-out: forecast σ deciles vs realised σ (1 h, %)</h3>
          <div className="chart" style={{ height: 280 }}>
            <ResponsiveContainer>
              <ComposedChart data={curve}>
                <CartesianGrid stroke="#232d3b" />
                <XAxis type="number" dataKey="f" domain={[0, "auto"]} stroke="#8b98a9" fontSize={11} tickFormatter={(v) => v.toFixed(1)} />
                <YAxis type="number" stroke="#8b98a9" fontSize={11} width={40} domain={[0, "auto"]} />
                <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} formatter={(v) => `${Number(v).toFixed(2)}%`} labelFormatter={(v) => `forecast ${Number(v).toFixed(2)}%`} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line data={[{ f: 0, d: 0 }, { f: maxv, d: maxv }]} dataKey="d" stroke="#8b98a9" strokeDasharray="4 4" dot={false} name="perfect" isAnimationActive={false} />
                <Line dataKey="r" stroke="#5ec8a0" strokeWidth={2} dot={{ r: 3, fill: "#5ec8a0" }} name="MC-EWMA" isAnimationActive={false} />
                <Line data={curve.map((p) => ({ f: p.fe, re: p.re }))} dataKey="re" stroke="#8b98a9" strokeWidth={1} dot={{ r: 2, fill: "#8b98a9" }} name="EWMA" isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="panel">
          <h3>Hold-out scores (next hour)</h3>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Forecast</th><th className="num">QLIKE</th><th className="num">beats EWMA</th><th className="num">DM t</th><th className="num">sign p</th></tr></thead>
              <tbody>
                {Object.entries(ho.models).map(([k, v]) => {
                  const d = ho.dm[k];
                  return (
                    <tr key={k}>
                      <td>{NAMES[k] ?? k}{k === "mc_ewma" ? " ★" : ""}</td>
                      <td className="num">{fixed(v.qlike, 3)}</td>
                      <td className="num">{k === "ewma" ? "–" : pct(v.pool_win_share_vs_ewma, 0)}</td>
                      <td className="num">{d ? fixed(d.t, 2) : "–"}</td>
                      <td className="num">{d ? pv(d.sign_p_holm ?? d.sign_p) : "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">MC-EWMA = market-corrected EWMA (published). EWMA = the feed&apos;s λ 0.94 forecast. Own only: the same
            correction without BTC/SOL. Naive cc: mean squared return of the last 24 h. QLIKE: mean over pools, lower is better.
            DM t &lt; 0: MC-EWMA has the lower loss than that row; the sign test counts pools where it does.</p>
        </div>
      </div>
      <div className="grid g2 mt">
        <div className="note">
          <b>What the market terms do.</b> With BTC and SOL both running at 2× their 7-day level, the correction multiplies the
          token&apos;s next-hour variance by {fixed(mkt2x, 2)}×, on top of what its own returns say: a small effect. The bigger
          terms are the token&apos;s own: the share of flat hours (in stale pools the EWMA decays toward zero between trades and
          the next trade is a jump, so flat days raise the forecast) and the EWMA&apos;s distance from its 7-day mean.
        </div>
        <div className="note warn">
          <b>Limits.</b> MC-EWMA {wins ? "beats" : "does not beat"} EWMA in {pct(vsEwma.pools_better, 0)} of pools, but the
          hour-by-hour test (DM t {fixed(vsEwma.t, 1)}) favours EWMA: in most hold-out hours only a few long-history pools are in
          their hold-out, so that test mostly describes them. Summed over pools MC-EWMA forecasts too little variance
          ({fixed(mc.bias_ratio, 2)}×), mainly in the wildest pools (the fit caps rug-size hours). Each pool is split at 60% of its
          own history but one coefficient set is fitted on all pools, so other pools&apos; design hours overlap this hold-out in
          calendar time and the BTC/SOL terms are partly fitted on the hours they are scored on. The main feed&apos;s calibrated σ
          stays the published risk number; the hour feed is a separate account. The hold-out was used during development
          ({m.protocol.forms_tried_on_holdout.length - 1} forms, about 30 fits, the fitting cap among them):{" "}
          {m.protocol.forms_tried_on_holdout.slice(0, -1).join("; ")}. {m.protocol.variants_tried} lag-length variants were
          chosen on the design period only.
        </div>
      </div>
    </>
  );
}
