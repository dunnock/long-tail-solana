"""Out-of-sample calibration of the vol forecasts against realised variance.

Protocol (fixed before running):
- Every forecast uses bars <= t only; realised = sum of squared hourly returns over (t, t+h].
- Each pool's sample is split in time: the first 60% is the DESIGN period, the last 40%
  the HOLD-OUT. The design period alone picks the published model per horizon (lowest
  QLIKE) and the tail multiplier k99 (|z| quantile). The hold-out is evaluated once.
- Forecasts are floored at (10 bp)^2 per hour for every model alike (windowed estimators
  return 0 after a day without trades, which QLIKE punishes without bound).
- Losses: QLIKE  L = ln F + RV/F  (robust to the noisy RV proxy, Patton 2011) and MSE on
  variance. Model comparisons are Diebold-Mariano tests on the cross-pool average loss
  differential with Newey-West (lag = h) standard errors; p-values Holm-adjusted over all
  comparisons made. (The DM series averages the pools present at each hour, so pools with
  longer hold-outs weigh more than in the equal-weight QLIKE table.)
- Design rows whose realised window reaches into the hold-out are dropped (an h-hour embargo).
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from .vol import HORIZONS, MODELS, bar_variances, forecasts, realised

DESIGN_FRACTION = 0.6
BASELINE = "cc"


def panel(frames: dict[str, pd.DataFrame], horizon: str) -> pd.DataFrame:
    """Long frame: pool, t, period, rv, ret, F_<model> (rows with all forecasts and realised)."""
    parts = []
    for pool, df in frames.items():
        bv = bar_variances(df)
        f = forecasts(bv, horizon)
        x = pd.concat([f.add_prefix("F_"), realised(bv, horizon)], axis=1).dropna()
        if len(x) < 200:
            continue
        cut = x.index[int(len(x) * DESIGN_FRACTION)]
        x["period"] = np.where(x.index < cut, "design", "holdout")
        # embargo: a design row's realised window (t, t+h] must end before the hold-out starts
        x = x[~((x["period"] == "design") & (x.index + pd.Timedelta(hours=HORIZONS[horizon]) >= cut))]
        x["pool"] = pool
        parts.append(x)
    if not parts:
        return pd.DataFrame()
    return pd.concat(parts).rename_axis("t").reset_index()


def qlike(rv, f):
    return np.log(f) + rv / f


def newey_west_t(d: np.ndarray, lag: int) -> float:
    d = d[np.isfinite(d)]
    n = len(d)
    if n < 10:
        return float("nan")
    u = d - d.mean()
    s = u @ u / n
    for k in range(1, min(lag, n - 1) + 1):
        s += 2 * (1 - k / (lag + 1)) * (u[k:] @ u[:-k]) / n
    return float(d.mean() / math.sqrt(s / n)) if s > 0 else float("nan")


def norm_p(t: float) -> float:
    return math.erfc(abs(t) / math.sqrt(2)) if np.isfinite(t) else float("nan")


def holm(pvals: dict[str, float]) -> dict[str, float]:
    items = sorted((p, k) for k, p in pvals.items() if np.isfinite(p))
    m, out, running = len(items), {}, 0.0
    for i, (p, k) in enumerate(items):
        running = max(running, min(1.0, (m - i) * p))
        out[k] = running
    return out


def evaluate(p: pd.DataFrame, horizon: str, period: str, model_pick: str | None = None,
             k99: dict[str, float] | None = None) -> dict:
    h = HORIZONS[horizon]
    x = p[p["period"] == period]
    res = {"n_obs": int(len(x)), "n_pools": int(x["pool"].nunique()), "models": {}}
    if x.empty:
        return res
    # equal weight per pool: average loss per pool-hour, then across pools at each t
    for m in MODELS:
        F = x["F_" + m]
        z = x["ret"] / np.sqrt(F)
        res["models"][m] = {
            "qlike": float(x.assign(L=qlike(x["rv"], F)).groupby("pool")["L"].mean().mean()),
            "mse_var": float(x.assign(L=(x["rv"] - F) ** 2).groupby("pool")["L"].mean().mean()),
            "bias_ratio": float(x.groupby("pool")["rv"].mean().sum() / x.groupby("pool")[F.name].mean().sum()),
            "median_rv_over_f": float(np.median(x["rv"] / F)),
            "hit95": float((z.abs() <= 1.96).mean()),
            "hit99": float((z.abs() <= 2.576).mean()),
            "q99_absz": float(z.abs().quantile(0.99)),
        }
        if k99 and m in k99:
            res["models"][m]["hit99_k99"] = float((z.abs() <= k99[m]).mean())
    # robust to a few extreme pools: share of pools where the model beats the baseline
    per_pool = {m: x.assign(L=qlike(x["rv"], x["F_" + m])).groupby("pool")["L"].mean() for m in MODELS}
    for m in MODELS:
        res["models"][m]["pool_win_share_vs_" + BASELINE] = float((per_pool[m] < per_pool[BASELINE]).mean())
    # DM tests vs the naive baseline
    tests = {}
    for m in MODELS:
        if m == BASELINE:
            continue
        d = x.assign(d=qlike(x["rv"], x["F_" + m]) - qlike(x["rv"], x["F_" + BASELINE]))
        series = d.groupby("t")["d"].mean().sort_index().to_numpy()
        t = newey_west_t(series, lag=h)
        tests[m] = {"mean_diff": float(np.nanmean(series)), "t": t, "p": norm_p(t)}
    res["dm_vs_" + BASELINE] = tests
    if model_pick:
        res["picked"] = model_pick
    return res


def calibration_curve(p: pd.DataFrame, model: str, period: str = "holdout", bins: int = 10) -> list[dict]:
    """Forecast-sigma deciles vs realised sigma (sqrt of mean RV in the bin)."""
    x = p[p["period"] == period].copy()
    if x.empty:
        return []
    x["fs"] = np.sqrt(x["F_" + model])
    x["bin"] = pd.qcut(x["fs"], bins, labels=False, duplicates="drop")
    g = x.groupby("bin").agg(forecast=("F_" + model, "mean"), realised=("rv", "mean"), n=("rv", "size"))
    return [{"forecast_sigma": math.sqrt(r.forecast), "realised_sigma": math.sqrt(r.realised), "n": int(r.n)}
            for r in g.itertuples()]


def run(frames: dict[str, pd.DataFrame]) -> dict:
    out = {"protocol": {"design_fraction": DESIGN_FRACTION, "baseline": BASELINE, "models": list(MODELS),
                        "horizons": HORIZONS, "loss": "QLIKE = ln F + RV/F; DM with Newey-West lag h; Holm"},
           "horizons": {}}
    pvals = {}
    for hz in HORIZONS:
        p = panel(frames, hz)
        if p.empty:
            continue
        design = evaluate(p, hz, "design")
        pick = min(design["models"], key=lambda m: design["models"][m]["qlike"])
        k99 = {m: design["models"][m]["q99_absz"] for m in MODELS}
        hold = evaluate(p, hz, "holdout", model_pick=pick, k99=k99)
        for m, tst in hold["dm_vs_" + BASELINE].items():
            pvals[f"{hz}:{m}"] = tst["p"]
        out["horizons"][hz] = {
            "picked_model": pick, "k99_design": k99[pick],
            "design": design, "holdout": hold,
            "curve": calibration_curve(p, pick),
            "curve_baseline": calibration_curve(p, BASELINE),
            "period": [str(p["t"].min()), str(p["t"].max())],
        }
    adj = holm(pvals)
    for key, padj in adj.items():
        hz, m = key.split(":")
        out["horizons"][hz]["holdout"]["dm_vs_" + BASELINE][m]["p_holm"] = padj
    out["n_comparisons"] = len(pvals)
    return out
