"use client";
// Hold-out evaluation of the BTC/SOL/news next-hour model (engine/longtail/harx.py -> /data/model.json).
import { useEffect, useState } from "react";
import { CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fixed, pct } from "@/lib/format";

type M = { qlike: number; bias_ratio: number; hit95: number; pool_win_share_vs_ewma: number };
type DM = { t: number; p: number; p_holm?: number; pools_better: number; sign_p: number; sign_p_holm?: number; mean_diff: number };
type NewsCell = { n_obs: number; n_pools: number; rv_over_f_no_news: number; rv_over_f_ewma: number; rv_over_f_harx: number };
type Curve = { forecast_sigma: number; realised_sigma: number; n: number }[];
type H = {
  holdout: { n_obs: number; n_pools: number; models: Record<string, M>; dm: Record<string, DM> };
  news: { no_news?: NewsCell; after_news?: NewsCell }; curve: Curve; curve_ewma: Curve; period: string[];
};
export type ModelReport = {
  protocol: { picked_N: Record<string, number>; variants_tried: number; news_prior: number; forms_tried_on_holdout: string[] };
  horizons: Record<string, H>; n_pools: number; n_pools_with_news: number; n_comparisons: number; generated_at: number;
  coefficients: { N: number; eqs: { own: Record<string, number> } };
};

const pv = (p: number | null | undefined) => (p == null ? "–" : p < 0.001 ? p.toExponential(0) : p.toFixed(3));

const NAMES: Record<string, string> = {
  harx: "Model", no_news: "No news", own_only: "Own vol only", news_prior: "Study prior", ewma: "EWMA (feed)", cc: "Naive cc",
};

export function ModelPanel() {
  const [m, setM] = useState<ModelReport | null>(null);
  const [hz, setHz] = useState("1h");
  useEffect(() => { fetch("/data/model.json").then((r) => (r.ok ? r.json() : null)).then(setM).catch(() => setM(null)); }, []);
  if (!m) return null;
  const h = m.horizons[hz];
  const ho = h.holdout;
  const curve = h.curve.map((p, i) => ({
    f: p.forecast_sigma * 100, r: p.realised_sigma * 100,
    fe: h.curve_ewma[i] ? h.curve_ewma[i].forecast_sigma * 100 : null, re: h.curve_ewma[i] ? h.curve_ewma[i].realised_sigma * 100 : null,
  }));
  const maxv = Math.max(...curve.map((p) => Math.max(p.f, p.r)));
  const vsEwma = ho.dm.ewma;
  const news = h.news.after_news;
  const quiet = h.news.no_news;
  const c = m.coefficients.eqs.own;
  const newsMult6 = Math.exp((c.news_6h ?? 0) + (c.news_24h ?? 0)), newsMult24 = Math.exp(c.news_24h ?? 0);

  return (
    <>
      <h2 className="mt">Next-hour model: the token&apos;s own vol + BTC + SOL + news</h2>
      <p className="lead">
        One model for every pool predicts the next hour&apos;s variance from the past {m.coefficients.N} hours of the token&apos;s own
        squared returns, BTC&apos;s and SOL&apos;s hourly realised variance (CoinGecko hourly OHLC), their 24 h / 7 d averages and whether
        coin-specific CoinGecko news came out in the last 6 / 24 h. It is fitted by minimising QLIKE on the design period and run
        recursively for longer horizons. It is published to its own onchain account while at least one subscription is active.
      </p>
      <div className="filters">
        {Object.keys(m.horizons).map((k) => (
          <button key={k} className={hz === k ? "on" : ""} onClick={() => setHz(k)}>{k} horizon</button>
        ))}
        <span className="muted small">hold-out · {ho.n_pools} pools · {ho.n_obs.toLocaleString("en-US")} pool-hours</span>
      </div>
      <div className="grid g4">
        <div className="panel stat"><div className={`v ${vsEwma.pools_better > 0.5 ? "good" : "amber"}`}>{pct(vsEwma.pools_better, 0)}</div>
          <div className="l">pools where the model beats EWMA (sign test p {pv(vsEwma.sign_p_holm ?? vsEwma.sign_p)}, Holm)</div></div>
        <div className="panel stat"><div className={`v ${vsEwma.t < 0 ? "good" : "amber"}`}>{fixed(vsEwma.t, 2)}</div>
          <div className="l">DM t vs EWMA on the cross-pool mean loss, &lt; 0 = model better (p Holm {fixed(vsEwma.p_holm ?? null, 2)})</div></div>
        <div className="panel stat"><div className={`v ${Math.abs(Math.log(ho.models.harx.bias_ratio)) < 0.2 ? "good" : "amber"}`}>{fixed(ho.models.harx.bias_ratio, 2)}</div>
          <div className="l">mean realised / mean forecast variance across pools (EWMA {fixed(ho.models.ewma.bias_ratio, 2)}; 1 = unbiased)</div></div>
        <div className="panel stat"><div className="v">{fixed(ho.dm.no_news.t, 2)}</div>
          <div className="l">DM t vs the same model without news ({pct(ho.dm.no_news.pools_better, 0)} of pools better)</div></div>
        <div className="panel stat"><div className="v">{fixed(newsMult6, 2)}× / {fixed(newsMult24, 2)}×</div>
          <div className="l">fitted effect of news (0–6 h / 6–24 h), given the token&apos;s recent vol</div></div>
      </div>
      <div className="grid g2 mt">
        <div className="panel">
          <h3>Calibration, hold-out: forecast σ deciles vs realised σ ({hz}, %)</h3>
          <div className="chart" style={{ height: 280 }}>
            <ResponsiveContainer>
              <ComposedChart data={curve}>
                <CartesianGrid stroke="#232d3b" />
                <XAxis type="number" dataKey="f" domain={[0, "auto"]} stroke="#8b98a9" fontSize={11} tickFormatter={(v) => v.toFixed(1)} />
                <YAxis type="number" stroke="#8b98a9" fontSize={11} width={40} domain={[0, "auto"]} />
                <Tooltip contentStyle={{ background: "#121821", border: "1px solid #232d3b" }} formatter={(v) => `${Number(v).toFixed(2)}%`} labelFormatter={(v) => `forecast ${Number(v).toFixed(2)}%`} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line data={[{ f: 0, d: 0 }, { f: maxv, d: maxv }]} dataKey="d" stroke="#8b98a9" strokeDasharray="4 4" dot={false} name="perfect" isAnimationActive={false} />
                <Line dataKey="r" stroke="#5ec8a0" strokeWidth={2} dot={{ r: 3, fill: "#5ec8a0" }} name="model" isAnimationActive={false} />
                <Line data={curve.map((p) => ({ f: p.fe, re: p.re }))} dataKey="re" stroke="#8b98a9" strokeWidth={1} dot={{ r: 2, fill: "#8b98a9" }} name="EWMA" isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="panel">
          <h3>Hold-out scores ({hz})</h3>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Forecast</th><th className="num">QLIKE</th><th className="num">beats EWMA</th><th className="num">DM t</th><th className="num">sign p</th></tr></thead>
              <tbody>
                {Object.entries(ho.models).map(([k, v]) => {
                  const d = ho.dm[k];
                  return (
                    <tr key={k}>
                      <td>{NAMES[k] ?? k}{k === "harx" ? " ★" : ""}</td>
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
          <p className="muted small">Model = own + BTC + SOL + news. No news / Own vol only: the same form without those inputs.
            Study prior: the no-news model × {m.protocol.news_prior} for 24 h after news. Naive cc: mean squared return.
            DM t &lt; 0: the model has the lower loss than that row; the sign test counts pools where it does.</p>
        </div>
      </div>
      <div className="grid g2 mt">
        <div className="note">
          <b>News, given recent vol.</b> A separate study of 49 Solana coins found moves 1.2–1.3× normal size for
          1–24 h after coin-specific news. Here, in the hold-out hours within 24 h of news ({news?.n_obs.toLocaleString("en-US") ?? 0} pool-hours, {news?.n_pools ?? 0} pools),
          realised variance was {fixed(news?.rv_over_f_no_news ?? null, 2)}× the no-news model&apos;s forecast, against {fixed(quiet?.rv_over_f_no_news ?? null, 2)}× in other hours.
          News tends to follow the move, so the token&apos;s own recent vol already carries part of it; given that vol, the fitted
          news multipliers are {fixed(newsMult6, 2)}× and {fixed(newsMult24, 2)}×.
          Applying the study&apos;s {m.protocol.news_prior}× on top {ho.models.news_prior.qlike < ho.models.no_news.qlike ? "lowers" : "does not lower"} the
          hold-out loss (row &quot;study prior&quot;).
        </div>
        <div className="note warn">
          <b>Limits.</b> At this horizon the model beats EWMA in {pct(ho.models.harx.pool_win_share_vs_ewma, 0)} of pools;
          the main feed&apos;s calibrated σ stays the published risk number and the model feed is a separate account.
          The model is pooled: one set of coefficients for {m.n_pools} pools ({m.n_pools_with_news} with news).{" "}
          {m.protocol.forms_tried_on_holdout.length - 1} earlier model forms were scored on this hold-out and dropped, so it is not
          untouched: {m.protocol.forms_tried_on_holdout.slice(0, -1).join("; ")}. {m.protocol.variants_tried} lag-length variants
          were chosen on the design period only.
        </div>
      </div>
    </>
  );
}
