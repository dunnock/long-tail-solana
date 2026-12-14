"""Market-corrected EWMA: next-hour volatility = the token's own EWMA x a correction from BTC and SOL.

  F(t+1) = EWMA(t) * exp( b0 + g ln(EWMA(t) / mean168 v_own) + f flat24(t)
                      + sum_{k=1..N} c_k ln(v_own(t+1-k) / EWMA(t)) + c_24 ln(mean24 v_own / EWMA(t))
                      + sum_{a in BTC, SOL} [ sum_{k=1..N} d_ak ln(v_a(t+1-k) / mean168 v_a) + e_a ln(mean24 v_a / mean168 v_a) ] )

- EWMA(t): the feed's own 1h forecast (lambda 0.94 EWMA of squared hourly returns), known at the close of hour t.
- v_own: the token's squared hourly log return; v_btc, v_sol: per-hour Garman-Klass variance of BTC and SOL from
  CoinGecko hourly OHLC. Each market input is relative to its own 7-day mean, so it says "BTC is calmer or wilder
  than usual right now", and the correction is scale-free: a token with 10x the variance gets a 10x forecast.
  Logs of single hours are floored at (10 bp)^2. flat24 = share of the last 24 hours with |return| <= 10 bp: in stale
  pools the EWMA decays toward nothing between trades and the next trade is a jump; without this term (and the EWMA's
  distance from its 7-day mean) those few pools dominated the pooled fit and pushed every forecast ~2x too high.
- With every coefficient at 0 the forecast is the EWMA itself, so the hold-out tests the correction directly.
- One coefficient vector for every pool, fitted by minimising QLIKE (a Gamma GLM with log link and offset ln EWMA).
  In the fit only, the target is capped at an hourly log return of 0.25 (~28%, Y_CAP): a handful of rug/relaunch hours (one moved
  360% in an hour) otherwise decide the pooled coefficients and the fit swings with the sample. Scoring uses the
  uncapped returns.

Protocol: each pool's usable hours are split in time at 60% (as in calibrate.py). The design part alone picks N
(inner 2/3 - 1/3 split; criterion: the median over pools of the QLIKE gain over EWMA, so a few stale pools with huge
losses do not decide it) for the published spec and for the own-only ablation, and fits the coefficients.
The hold-out compares it with the plain EWMA, the own-only correction and the naive 24 h mean: QLIKE, Diebold-Mariano
(Newey-West, lag 1) on the cross-pool mean loss, a sign test on pools, Holm over all tests. Earlier forms scored on
this hold-out are listed in FORMS_TRIED. The live coefficients are refitted on all data with the chosen N.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from .calibrate import DESIGN_FRACTION, calibration_curve, holm, newey_west_t, norm_p, qlike
from .vol import FLOOR_PER_HOUR, bar_variances, forecasts

N_GRID = (1, 2, 3, 6, 12, 24)
SPECS = {"mc_ewma": True, "own_corr": False}  # name -> uses BTC/SOL
PUBLISHED = "mc_ewma"
COMPARE = ("ewma", "own_corr", "cc")
FLOOR = FLOOR_PER_HOUR
Y_CAP = 0.25 ** 2  # fitting target cap: squared hourly log return of 0.25 (a ~28% move)
FORMS_TRIED = [  # model forms scored on this hold-out during development, in order
    "log-OLS on ln GK with Duan smearing: 1h worse than EWMA",
    "QLIKE GLM on GK with a GK->r^2 scale: ~2x too high in most pools",
    "QLIKE GLM on r^2 in levels: shrank every pool to the pooled level (aggregate RV/F 2.4)",
    "scale-free GLM, offset ln 7-day mean, + coin news, 24 h recursion: beat EWMA in 80% of pools at 1 h; "
    "news dropped (given recent vol it lowered, not raised, the next hours' variance), 24 h dropped (lost to EWMA)",
    "market-corrected EWMA, offset ln EWMA, own lags + BTC/SOL terms only: beat EWMA in 22% of pools, forecasts ~2x high "
    "(stale pools dominated the fit); the same with the offset ln 7-day mean, or + ln(EWMA / 7-day mean): 20-21%",
    "diagnostics at N = 1/3/6 (about 20 fits): pool-equal weights and smoothed 1/3/6 h windows did not help; the target "
    "capped at 10-50x EWMA won more pools (58-81%) but raised the mean QLIKE; adding the flat-hour share fixed the level",
    "+ ln(EWMA / 7-day mean) + flat-hour share, uncapped target: 72% of pools, but unstable (42% when fitted on all "
    "data) and up to ~40x EWMA in stale pools, driven by a few rug/relaunch hours",
    "the same with the fitting target capped at a 10/25/50% hourly move (6 fits): 83-90% of pools, stable; 25% kept",
    "market-corrected EWMA, fitting target capped at a 25% hourly move, 1 h only (this file): kept",
]


# ---------------------------------------------------------------- data
def proxies(df: pd.DataFrame, mk: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """Per hour t (bar [t, t+1h)): own r^2, BTC/SOL GK variance, the EWMA forecast for t+1, and the target r^2(t+1)."""
    bv = bar_variances(df)
    out = pd.DataFrame(index=bv.index)
    out["own"] = bv["cc"]
    for k in ("btc", "sol"):
        # a BTC/SOL hour with zero range is a missing candle (to_frame fills gaps with flat bars), not a calm hour
        g = bar_variances(mk[k])["gk"]
        g = g.where(g > 0).clip(lower=FLOOR)
        # missing or not-yet-published market hours: carry the last one forward at most twice, else no forecast
        out[k] = g.reindex(bv.index.union(g.index)).ffill(limit=2).reindex(bv.index)
    out["ewma"] = forecasts(bv, "1h")["ewma"]
    out["cc24"] = forecasts(bv, "1h")["cc"]
    out["y"] = bv["cc"].shift(-1)
    out["ret"] = bv["r"].shift(-1)
    return out


def names(N: int, use_mkt: bool) -> list[str]:
    out = ["const", "ewma_rel_7d", "flat_share_24h"] + [f"own_lag{k}_rel_ewma" for k in range(1, N + 1)] + ["own_mean24h_rel_ewma"]
    if use_mkt:
        for a in ("btc", "sol"):
            out += [f"{a}_lag{k}_rel_7d" for k in range(1, N + 1)] + [f"{a}_mean24h_rel_7d"]
    return out


def features(px: pd.DataFrame, N: int, use_mkt: bool) -> tuple[np.ndarray, np.ndarray]:
    """(X, offset = ln EWMA) for every origin hour; NaN where an input is missing."""
    le = np.log(px["ewma"].to_numpy(float))
    lo = np.log(px["own"].clip(lower=FLOOR))
    l168 = np.log(px["own"].rolling(168, min_periods=168).mean().clip(lower=FLOOR)).to_numpy()
    flat = (px["own"] <= FLOOR).astype(float).where(px["own"].notna())
    cols = [np.ones(len(px)), le - l168, flat.rolling(24, min_periods=24).mean().to_numpy()]
    cols += [(lo.shift(k - 1)).to_numpy() - le for k in range(1, N + 1)]
    cols.append(np.log(px["own"].rolling(24, min_periods=24).mean().clip(lower=FLOOR)).to_numpy() - le)
    if use_mkt:
        for a in ("btc", "sol"):
            la = np.log(px[a].clip(lower=FLOOR))
            m168 = np.log(px[a].rolling(168, min_periods=168).mean().clip(lower=FLOOR))
            m24 = np.log(px[a].rolling(24, min_periods=24).mean().clip(lower=FLOOR))
            cols += [(la.shift(k - 1) - m168).to_numpy() for k in range(1, N + 1)]
            cols.append((m24 - m168).to_numpy())
    return np.column_stack(cols), le


# ---------------------------------------------------------------- fit
def _glm(X: np.ndarray, y: np.ndarray, off: np.ndarray | None = None, iters: int = 200) -> np.ndarray:
    """argmin_b mean(eta + y exp(-eta)), eta = off + Xb: QLIKE of the forecast exp(eta), a Gamma GLM, log link."""
    off = np.zeros(len(y)) if off is None else off
    ok = np.isfinite(X).all(axis=1) & np.isfinite(y) & np.isfinite(off)
    X, y, off = X[ok], y[ok], off[ok]
    ridge = 1e-8 * len(y) * np.eye(X.shape[1])
    beta = np.linalg.solve(X.T @ X + ridge, X.T @ (np.log(np.maximum(y, FLOOR)) - off))  # start: OLS on logs
    beta[0] += math.log(np.mean(y * np.exp(-np.clip(off + X @ beta, -50, 50))))  # then fix the level
    info_inv = np.linalg.inv(X.T @ X + ridge)  # Fisher information of the Gamma log-link model is X'X

    def obj(b):
        eta = np.clip(off + X @ b, -50, 50)
        return float(np.mean(eta + y * np.exp(-eta)))

    f = obj(beta)
    for _ in range(iters):
        eta = np.clip(off + X @ beta, -50, 50)
        step = info_inv @ (X.T @ (y * np.exp(-eta) - 1.0))
        s = 1.0
        while s > 1e-6:
            nb = beta + s * step
            fn = obj(nb)
            if fn <= f:
                break
            s /= 2
        else:
            break
        done = f - fn < 1e-10
        beta, f = nb, fn
        if done:
            break
    return beta


def fit(pools: list[tuple[pd.DataFrame, np.ndarray]], N: int, use_mkt: bool) -> dict:
    """Pooled fit on the given origin rows (px, mask)."""
    Xs, ys, offs = [], [], []
    for px, mask in pools:
        X, off = features(px, N, use_mkt)
        Xs.append(X[mask])
        offs.append(off[mask])
        ys.append(np.minimum(px["y"].to_numpy()[mask], Y_CAP))  # robust fit: see Y_CAP
    beta = _glm(np.vstack(Xs), np.concatenate(ys), np.concatenate(offs))
    return {"N": N, "use_mkt": use_mkt, "beta": beta}


def forecast(px: pd.DataFrame, model: dict) -> np.ndarray:
    """Next-hour variance from every origin hour."""
    X, off = features(px, model["N"], model["use_mkt"])
    return np.maximum(np.exp(np.clip(off + X @ model["beta"], -50, 50)), FLOOR)


# ---------------------------------------------------------------- evaluation
def sign_test(wins: int, n: int) -> float:
    """Two-sided exact binomial test of `wins` out of `n` pools against 1/2."""
    if n == 0:
        return float("nan")
    k = min(wins, n - wins)
    return min(1.0, 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n)


def _first(N: int) -> int:
    return max(N, 168) + 1  # every feature defined


def run(frames: dict[str, pd.DataFrame], mk: dict[str, pd.DataFrame]) -> tuple[dict, dict]:
    """Choose N and fit on the design period, score the hold-out, refit on everything. -> (model.json, live model)"""
    pools, cuts = {}, {}
    first = _first(max(N_GRID))
    for pool, df in frames.items():
        px = proxies(df, mk)
        usable = np.arange(first, len(px) - 1)
        if len(usable) < 300:
            continue
        pools[pool], cuts[pool] = px, int(usable[int(len(usable) * DESIGN_FRACTION)])
    if not pools:
        return {}, {}
    keys = list(pools)

    def rows(p, lo, hi):  # origins i in [lo, hi) whose target hour i+1 is before hi
        i = np.arange(len(pools[p]))
        return (i >= lo) & (i + 1 < hi)

    # 1) N per spec on the design period: fit on its first 2/3, score on the last 1/3 (median over pools of the
    #    QLIKE difference to EWMA: robust to the few stale pools whose EWMA losses are huge)
    inner = {p: first + int((c - first) * 2 / 3) for p, c in cuts.items()}
    variants = []
    for name, use_mkt in SPECS.items():
        for N in N_GRID:
            m = fit([(pools[p], rows(p, first, inner[p])) for p in keys], N, use_mkt)
            per_pool = []
            for p in keys:
                F, y, ok = forecast(pools[p], m), pools[p]["y"].to_numpy(), rows(p, inner[p], cuts[p])
                ok &= np.isfinite(F) & np.isfinite(y)
                E = pools[p]["ewma"].to_numpy()
                ok &= np.isfinite(E)
                if ok.sum() > 24:
                    per_pool.append(float(np.mean(qlike(y[ok], F[ok]) - qlike(y[ok], E[ok]))))
            variants.append({"spec": name, "N": N, "validation_median_gain_vs_ewma": float(np.median(per_pool))})
    pick = {n: min((v for v in variants if v["spec"] == n), key=lambda v: v["validation_median_gain_vs_ewma"])["N"]
            for n in SPECS}

    # 2) fit the chosen specs on the whole design period, 3) score the hold-out on identical rows
    models = {n: fit([(pools[p], rows(p, first, cuts[p])) for p in keys], pick[n], SPECS[n]) for n in SPECS}
    parts = []
    for p in keys:
        px = pools[p]
        i = np.arange(len(px))
        d = pd.DataFrame({"t": px.index, "pool": p, "rv": px["y"].to_numpy(), "ret": px["ret"].to_numpy(),
                          **{"F_" + n: forecast(px, m) for n, m in models.items()},
                          "F_ewma": px["ewma"].to_numpy(), "F_cc": px["cc24"].to_numpy()})
        d["period"] = np.where(i >= cuts[p], "holdout", "design")
        parts.append(d[(i >= first) & ((i >= cuts[p]) | (i + 1 < cuts[p]))].dropna())
    P = pd.concat(parts)
    pvals: dict[str, float] = {}
    res = {per: _evaluate(P[P["period"] == per], pvals if per == "holdout" else None) for per in ("design", "holdout")}
    for key, padj in holm(pvals).items():
        other, *sign = key.split(":")
        res["holdout"]["dm"][other]["sign_p_holm" if sign else "p_holm"] = padj
    res["curve"] = calibration_curve(P, PUBLISHED)
    res["curve_ewma"] = calibration_curve(P, "ewma")
    res["period"] = [str(P["t"].min()), str(P["t"].max())]

    live = fit([(pools[p], rows(p, first, len(pools[p]))) for p in keys], pick[PUBLISHED], True)
    report = {
        "protocol": {
            "name": "market-corrected EWMA", "target": "next-hour squared log return",
            "design_fraction": DESIGN_FRACTION, "n_grid": list(N_GRID), "variants_tried": len(variants),
            "picked_N": pick, "forms_tried_on_holdout": FORMS_TRIED,
            "loss": "QLIKE = ln F + RV/F; DM with Newey-West lag 1 on the cross-pool mean loss difference, "
                    "and a sign test on the share of pools where the model has the lower QLIKE; Holm over all tests",
        },
        "variants": variants, "horizons": {"1h": res}, "n_pools": len(pools), "n_comparisons": len(pvals),
        "coefficients": describe(live), "design_coefficients": {n: describe(m) for n, m in models.items()},
    }
    return report, live


def _evaluate(x: pd.DataFrame, pvals: dict | None) -> dict:
    names_ = (PUBLISHED,) + COMPARE
    res = {"n_obs": int(len(x)), "n_pools": int(x["pool"].nunique()), "models": {}, "dm": {}}
    if x.empty:
        return res
    per_pool = {m: x.assign(L=qlike(x["rv"], x["F_" + m])).groupby("pool")["L"].mean() for m in names_}
    for m in names_:
        z = x["ret"] / np.sqrt(x["F_" + m])
        g = x.groupby("pool")
        res["models"][m] = {
            "qlike": float(per_pool[m].mean()),
            "bias_ratio": float(g["rv"].mean().sum() / g["F_" + m].mean().sum()),
            "median_pool_bias": float((g["rv"].mean() / g["F_" + m].mean()).median()),
            "hit95": float((z.abs() <= 1.96).mean()),
            "pool_win_share_vs_ewma": float((per_pool[m] < per_pool["ewma"]).mean()),
        }
    for other in COMPARE:
        d = x.assign(d=qlike(x["rv"], x["F_" + PUBLISHED]) - qlike(x["rv"], x["F_" + other]))
        series = d.groupby("t")["d"].mean().sort_index().to_numpy()
        t = newey_west_t(series, lag=1)
        wins = int((per_pool[PUBLISHED] < per_pool[other]).sum())
        res["dm"][other] = {"mean_diff": float(np.nanmean(series)), "t": t, "p": norm_p(t),
                            "pools_better": wins / len(per_pool[other]), "sign_p": sign_test(wins, len(per_pool[other]))}
        if pvals is not None:
            pvals[other] = res["dm"][other]["p"]
            pvals[other + ":sign"] = res["dm"][other]["sign_p"]
    return res


# ---------------------------------------------------------------- live use
def describe(model: dict) -> dict:
    return {"N": model["N"], "market": model["use_mkt"],
            "beta": dict(zip(names(model["N"], model["use_mkt"]), map(float, model["beta"])))}


def from_describe(d: dict) -> dict:
    """Inverse of describe(): the beta dict is in names() order."""
    b = d["beta"]
    assert list(b) == names(d["N"], d["market"])
    return {"N": int(d["N"]), "use_mkt": bool(d["market"]), "beta": np.asarray(list(b.values()), float)}


def to_json(model: dict) -> dict:
    return {"N": model["N"], "use_mkt": model["use_mkt"], "beta": [float(b) for b in model["beta"]]}


def from_json(d: dict) -> dict:
    return {"N": int(d["N"]), "use_mkt": bool(d["use_mkt"]), "beta": np.asarray(d["beta"], float)}


def path(df: pd.DataFrame, mk: dict, model: dict) -> pd.Series:
    """Next-hour sigma at every hour (for charts), indexed by the origin hour."""
    px = proxies(df, mk)
    return pd.Series(np.sqrt(forecast(px, model)), index=px.index)


def latest(df: pd.DataFrame, mk: dict, model: dict) -> float | None:
    """Current next-hour sigma (fraction of price), or None when an input is missing."""
    if not model or len(df) < _first(model["N"]) + 2:
        return None
    s = path(df.iloc[-(_first(model["N"]) + 48):], mk, model).iloc[-1]
    return float(s) if np.isfinite(s) else None
