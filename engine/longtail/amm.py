"""Backtest for AMM ranges: vol-scaled vs static width.

Every `recenter_h` hours the LP re-centres a log-symmetric range [P e^-w, P e^+w] on the
current close. Dynamic: w_t = k * sigma_24h(t) (EWMA forecast known at t), clamped to
[1%, 50%]. Benchmarks, all per pool over the same periods:
  - static_mean: one width = arithmetic mean of the dynamic widths (same average width);
  - static_eq:   one width = harmonic mean of the dynamic widths, i.e. the same average
                 liquidity per unit of capital (1/w) as dynamic: the fair comparison, since
                 a concentrated position's depth per dollar scales with ~1/w;
  - shuffled:    the dynamic widths assigned to random periods (placebo: same widths, no timing).
Metrics: in_range = share of hourly closes inside the range set at the last
re-centre; efficiency = mean over periods of (in-range share / w), a proxy for fees per
unit of capital. Evaluated on each pool's hold-out (last 40%), the calibration split.
Static widths use the hold-out's own dynamic widths, which favours the benchmarks.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .calibrate import DESIGN_FRACTION
from .vol import bar_variances, forecasts

K_VALUES = (1.5, 2.0, 3.0)
MIN_W, MAX_W = 0.01, 0.50
RECENTER_H = 24
VARIANTS = ("dynamic", "static_mean", "static_eq", "shuffled")


def _score(dev: np.ndarray, w: np.ndarray) -> dict:
    inside = dev <= w[:, None]
    share = inside.mean(axis=1)
    return {"in_range": float(share.mean()), "efficiency": float((share / w).mean()), "mean_width": float(w.mean())}


def simulate(df: pd.DataFrame, k: float, recenter_h: int = RECENTER_H, seed: int = 0, model: str = "ewma") -> dict | None:
    sig = np.sqrt(forecasts(bar_variances(df), "24h")[model])
    x = pd.DataFrame({"lp": np.log(df["c"].reindex(sig.index)), "s": sig}).dropna()
    x = x.iloc[int(len(x) * DESIGN_FRACTION):]
    lp, s = x["lp"].to_numpy(), x["s"].to_numpy()
    starts = np.arange(0, len(lp) - recenter_h, recenter_h)
    if len(starts) < 20:
        return None
    dev = np.abs(np.stack([lp[st + 1: st + 1 + recenter_h] for st in starts]) - lp[starts, None])
    w = np.clip(k * s[starts], MIN_W, MAX_W)
    widths = {"dynamic": w, "static_mean": np.full_like(w, w.mean()),
              "static_eq": np.full_like(w, 1.0 / np.mean(1.0 / w)),
              "shuffled": np.random.default_rng(seed).permutation(w)}
    return {name: _score(dev, ww) for name, ww in widths.items()}


def _t(d: pd.Series) -> float:
    return float(d.mean() / (d.std(ddof=1) / np.sqrt(len(d)))) if len(d) > 1 and d.std(ddof=1) > 0 else 0.0


def run(frames: dict[str, pd.DataFrame], symbols: dict[str, str], model: str = "ewma") -> dict:
    out = {"protocol": {"model": model, "in_range": "hourly closes inside the range", "k_values": list(K_VALUES), "recenter_hours": RECENTER_H, "min_width": MIN_W,
                        "max_width": MAX_W, "period": "hold-out (last 40% of each pool's hours)",
                        "variants_tried": len(K_VALUES), "benchmarks": list(VARIANTS[1:])},
           "by_k": {}}
    for k in K_VALUES:
        rows = []
        for pool, df in frames.items():
            r = simulate(df, k, model=model)
            if r:
                rows.append({"pool": pool, "symbol": symbols.get(pool, pool[:6]),
                             **{f"{v}_{m}": r[v][m] for v in VARIANTS for m in r[v]}})
        t = pd.DataFrame(rows)
        if t.empty:
            continue
        res = {"n_pools": int(len(t)), "mean_width_dynamic": float(t["dynamic_mean_width"].mean())}
        for v in VARIANTS:
            res[f"in_range_{v}"] = float(t[f"{v}_in_range"].mean())
        for b in VARIANTS[1:]:
            d_in = t["dynamic_in_range"] - t[f"{b}_in_range"]
            d_eff = np.log(t["dynamic_efficiency"] / t[f"{b}_efficiency"])
            res[f"vs_{b}"] = {"in_range_diff": float(d_in.mean()), "in_range_t": _t(d_in),
                              "pools_more_in_range": float((d_in > 0).mean()),
                              "efficiency_gain": float(np.expm1(d_eff.mean())), "efficiency_t": _t(d_eff),
                              "pools_more_efficient": float((d_eff > 0).mean())}
        res["pools"] = t.round(5).to_dict("records")
        out["by_k"][str(k)] = res
    return out
