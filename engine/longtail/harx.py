"""Next-hour volatility from the token's own, BTC's and SOL's recent realised variance, and its news.

Model: a pooled multiplicative VAR-X in variance, fitted by minimising QLIKE (a Gamma GLM
with a log link, Fisher scoring):
  v_own(t) = r(t)^2, the token's squared hourly log return (the forecast target itself)
  v_btc(t), v_sol(t) = per-hour Garman-Klass variance of BTC and SOL (CoinGecko hourly OHLC)
  E[v_own(t+1)] = mean168 v_own * exp( b0 + sum_{a in own,btc,sol} [ sum_{k=1..N} c_ak ln(v_a(t+1-k) / mean168 v_a)
                                                               + e_a ln(mean24 v_a / mean168 v_a) ]
                                       + n_6 1{coin news in the last 6 h} + n_24 1{coin news in the last 24 h} )
  i.e. scale-free: the pool's own 7-day level times a pooled model of the deviations (own, BTC, SOL)
  (logs of single hours are floored at (10 bp)^2.) E[v_btc(t+1)], E[v_sol(t+1)] have the same
  form with btc and sol terms only; they close the system.
One coefficient vector is shared by every pool. The 1h forecast is E[v_own(t+1)] itself.
Longer horizons are recursive: step j feeds the predicted variances of steps < j back in as
lags and into the trailing means, and the news inputs age by one hour per step (news not yet
published is unknown, so it counts as none). F_h = s_h * sum_{j<=h} E[v_own(t+j)], with s_h
(mean RV/G on the design period) correcting the recursion's Jensen bias; s_1h = 1.

News prior: a separate study (task t-20261212-7fb4) found moves run 1.2-1.3x normal size for
1-24 h after coin-specific news. The fitted news terms are this model's version of that; the
hold-out also scores the study's number applied as a fixed 1.25x multiplier ("news_prior").

Protocol: each pool's rows are split in time at 60% (as in calibrate.py). The design part alone
picks N for each spec (inner 2/3 - 1/3 split of the design period, 1h QLIKE) and fits every
coefficient and scale. The hold-out compares the published spec (own + BTC + SOL + news) with
the EWMA the feed publishes, the ablations (no news; own only), the news prior and the naive cc
baseline: QLIKE, Diebold-Mariano with Newey-West (lag h), a pool sign test, Holm over all tests.
Honest count: earlier model forms were scored on this hold-out and dropped (FORMS_TRIED).
The live coefficients are refitted on all data.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from .calibrate import DESIGN_FRACTION, calibration_curve, holm, newey_west_t, norm_p, qlike
from .vol import FLOOR_PER_HOUR, bar_variances, forecasts, realised

ASSETS = ("own", "btc", "sol")
WINDOWS = (24, 168)
NEWS_H = (6, 24)
N_GRID = (1, 2, 3, 6, 12, 24)
EVAL_HORIZONS = {"1h": 1, "24h": 24}
SPECS = {"harx": (True, True), "no_news": (True, False), "own_only": (False, False)}  # (market, news)
PUBLISHED = "harx"
NEWS_PRIOR = 1.25  # the study's 1.2-1.3x
COMPARE = ("ewma", "no_news", "own_only", "news_prior", "cc")
FLOOR = FLOOR_PER_HOUR
FORMS_TRIED = [  # model forms scored on the hold-out during development, in order
    "log-OLS on ln GK with Duan smearing and a GK->r^2 scale: 1h worse than EWMA (QLIKE -4.03 vs -4.32)",
    "QLIKE GLM on GK with a GK->r^2 scale: forecasts ~2x too high in most pools, lost to EWMA in 85% of pools",
    "QLIKE GLM on r^2 in levels: beat EWMA in most pools but shrank every pool toward the pooled level, "
    "under-forecasting the high-vol pools (aggregate RV/F 2.4 at 1h)",
    "QLIKE GLM on r^2, scale-free (inputs relative to each asset's 168 h mean, offset ln mean168): kept",
]
LAST_PANELS: dict[str, pd.DataFrame] = {}  # the last run's evaluation panels (for diagnostics)


# ---------------------------------------------------------------- data
def proxies(df: pd.DataFrame, mk: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """Per-hour GK variance of the pool and of BTC/SOL on the pool's hourly grid (hour t = bar [t, t+1h))."""
    bv = bar_variances(df)
    out = pd.DataFrame(index=bv.index)
    out["own"] = bv["cc"]  # the token's own variable is the forecast target itself: squared hourly return
    for k in ("btc", "sol"):
        g = bar_variances(mk[k])["gk"].clip(lower=FLOOR)
        # the newest market hour may lag the pool's by an hour or two: carry it forward at most twice
        # (interior gaps are already flat bars from to_frame)
        out[k] = g.reindex(bv.index.union(g.index)).ffill(limit=2).reindex(bv.index)
    out["cc"] = bv["cc"]
    return out


def hours_since_news(index: pd.DatetimeIndex, events: list[int] | None) -> np.ndarray:
    """Hours from the latest coin news posted by the close of bar t (t + 1h) to that close; inf if none."""
    close = np.asarray((index - pd.Timestamp(0, tz="UTC")) // pd.Timedelta(seconds=1), dtype=np.int64) + 3600
    if not events:
        return np.full(len(index), np.inf)
    ev = np.asarray(sorted(events), dtype=np.int64)
    k = np.searchsorted(ev, close, side="right") - 1
    return np.where(k >= 0, (close - ev[np.clip(k, 0, None)]) / 3600.0, np.inf)


def _shift(a: np.ndarray, s: int) -> np.ndarray:
    if s == 0:
        return a
    out = np.full_like(a, np.nan)
    if s < len(a):
        out[s:] = a[:-s]
    return out


class Series:
    """Arrays of one pool (or of the market alone) for fast recursive features."""

    def __init__(self, px: pd.DataFrame, assets=ASSETS, events: list[int] | None = None):
        self.index = px.index
        self.assets = assets
        self.v = {a: px[a].to_numpy(float) for a in assets}
        self.lx = {a: np.log(np.maximum(self.v[a], FLOOR)) for a in assets}
        # C0[i+1] - C0[p] = sum of v over hours p..i; K0 counts missing hours, so a missing hour
        # voids only the windows that contain it
        self.C0 = {a: np.concatenate([[0.0], np.cumsum(np.nan_to_num(self.v[a]))]) for a in assets}
        self.K0 = {a: np.concatenate([[0], np.cumsum(~np.isfinite(self.v[a]))]) for a in assets}
        self.T = len(px)
        self.hs = hours_since_news(px.index, events)


def _asset_feats(s: Series, a: str, j: int, N: int, plx: dict, pv: dict) -> list[np.ndarray]:
    """Features of asset a for the step-j forecast from every origin i (hour i+j is predicted).

    lag k is hour i+j-k: predicted if j-k >= 1, else the actual value at i-(k-j).
    the W-hour mean covers hours i+j-W .. i+j-1: actual up to i, predicted after."""
    cols = []
    for k in range(1, N + 1):
        cols.append(plx[a][j - k - 1] if j - k >= 1 else _shift(s.lx[a], k - j))
    idx = np.arange(s.T)
    for W in WINDOWS:
        lo = idx + j - W
        lo0 = np.clip(lo, 0, None)
        gap = s.K0[a][idx + 1] - s.K0[a][lo0] > 0
        act = np.where((lo >= 0) & ~gap, s.C0[a][idx + 1] - s.C0[a][lo0], np.nan)
        pred = sum(pv[a][m] for m in range(j - 1)) if j > 1 else 0.0
        cols.append(np.log(np.maximum((act + pred) / W, FLOOR)))
    return cols


def _X(s: Series, eq: str, spec: tuple[bool, bool], j: int, N: int, plx: dict, pv: dict) -> tuple[np.ndarray, np.ndarray]:
    """(X, offset). Scale-free form: every asset enters relative to its own trailing 168 h mean
    (ln lag - ln mean168, ln mean24 - ln mean168), and the offset ln mean168 of the predicted
    asset carries its level with coefficient 1. A pool with 10x the variance gets a 10x forecast."""
    use_mkt, use_news = spec
    if eq == "own":
        assets = ("own", "btc", "sol") if use_mkt else ("own",)
    else:
        assets = (eq, "sol" if eq == "btc" else "btc")
    cols, off = [np.ones(s.T)], None
    for a in assets:
        f = _asset_feats(s, a, j, N, plx, pv)
        level = f[-1]  # ln mean168
        off = level if off is None else off
        cols += [c - level for c in f[:-1]]
    if eq == "own" and use_news:
        cols += [(s.hs + (j - 1) < H).astype(float) for H in NEWS_H]
    return np.column_stack(cols), off


# ---------------------------------------------------------------- fit
def _glm(X: np.ndarray, y: np.ndarray, off: np.ndarray | None = None, iters: int = 200) -> np.ndarray:
    """argmin_b mean(eta + y exp(-eta)), eta = off + Xb: QLIKE of the forecast exp(eta), a Gamma GLM, log link."""
    off = np.zeros(len(y)) if off is None else off
    ok = np.isfinite(X).all(axis=1) & np.isfinite(y) & np.isfinite(off)
    X, y, off = X[ok], y[ok], off[ok]
    ridge = 1e-8 * len(y) * np.eye(X.shape[1])
    # start: OLS on logs, then fix the level
    beta = np.linalg.solve(X.T @ X + ridge, X.T @ (np.log(np.maximum(y, FLOOR)) - off))
    beta[0] += math.log(np.mean(y * np.exp(-np.clip(off + X @ beta, -50, 50))))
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


def fit_eq(series: list[tuple[Series, np.ndarray]], eq: str, spec: tuple[bool, bool], N: int) -> np.ndarray:
    """Pooled one-step fit. series: (Series, mask of usable origins). Target v(i+1)."""
    Xs, ys, offs = [], [], []
    for s, mask in series:
        X, off = _X(s, eq, spec, 1, N, {}, {})
        y = np.append(s.v[eq][1:], np.nan)
        Xs.append(X[mask])
        ys.append(y[mask])
        offs.append(off[mask])
    return _glm(np.vstack(Xs), np.concatenate(ys), np.concatenate(offs))


def fit(series: list[tuple[Series, np.ndarray]], mkt: tuple[Series, np.ndarray] | None,
        N: int, spec: tuple[bool, bool]) -> dict:
    model = {"N": N, "spec": spec, "eqs": {"own": fit_eq(series, "own", spec, N)}, "scale": {}}
    if spec[0] and mkt is not None:
        for eq in ("btc", "sol"):
            model["eqs"][eq] = fit_eq([mkt], eq, (True, False), N)
    return model


def recursive(s: Series, model: dict, h: int) -> np.ndarray:
    """Sum over steps 1..h of the predicted own GK variance, from every origin (length T)."""
    N, spec = model["N"], model["spec"]
    eqs = ("own", "btc", "sol") if (spec[0] and h > 1) else ("own",)
    plx = {a: [] for a in ASSETS}
    pv = {a: [] for a in ASSETS}
    total = np.zeros(s.T)
    for j in range(1, h + 1):
        step = {}
        for eq in eqs:
            X, off = _X(s, eq, spec if eq == "own" else (True, False), j, N, plx, pv)
            step[eq] = np.clip(off + X @ model["eqs"][eq], -50, 50)
        for eq in eqs:
            plx[eq].append(step[eq])
            pv[eq].append(np.exp(step[eq]))
        total += np.exp(step["own"])
    return total


def scales(series: list[tuple[Series, np.ndarray]], rv: list[dict], model: dict, hzs=EVAL_HORIZONS) -> dict:
    """1h: 1 (the GLM fits the target directly). Longer h: s_h = mean over pools of mean(RV_h / G_h)
    on the given rows (the QLIKE-optimal correction of the recursion's Jensen bias)."""
    out = {"1h": 1.0}
    for hz in hzs:
        if hz == "1h":
            continue
        per_pool = []
        for (s, mask), r in zip(series, rv):
            ratio = r[hz] / recursive(s, model, EVAL_HORIZONS[hz])
            ok = mask & np.isfinite(ratio)
            if ok.sum() > 24:
                per_pool.append(float(np.mean(ratio[ok])))
        out[hz] = float(np.mean(per_pool)) if per_pool else 1.0
    return out


def forecast(s: Series, model: dict, hz: str) -> np.ndarray:
    G = recursive(s, model, EVAL_HORIZONS[hz])
    return np.maximum(G * model["scale"][hz], FLOOR * EVAL_HORIZONS[hz])


def prior_multiplier(hs: np.ndarray, h: int) -> np.ndarray:
    """The study's 1.25x on the hours of (t, t+h] that fall within 24 h after the latest news."""
    inside = np.clip(24.0 - hs, 0, h)  # hours t+1.. still inside the 24 h window
    return 1.0 + (NEWS_PRIOR - 1.0) * inside / h


# ---------------------------------------------------------------- evaluation
def _cut(s: Series) -> int:
    """Index of the first hold-out origin: 60% of the origins that have every feature and target."""
    first = max(N_GRID) + max(WINDOWS)
    usable = np.arange(first, s.T - max(EVAL_HORIZONS.values()))
    return int(usable[int(len(usable) * DESIGN_FRACTION)]) if len(usable) > 200 else -1


def _qlike_1h(series, rv, model) -> float:
    per_pool = []
    for (s, mask), r in zip(series, rv):
        F = forecast(s, model, "1h")
        ok = mask & np.isfinite(F) & np.isfinite(r["1h"])
        if ok.sum() > 24:
            per_pool.append(float(np.mean(qlike(r["1h"][ok], F[ok]))))
    return float(np.mean(per_pool))


def run(frames: dict[str, pd.DataFrame], mk: dict[str, pd.DataFrame],
        events: dict[str, list[int]] | None = None) -> tuple[dict, dict]:
    """Choose N and fit on the design period, evaluate on the hold-out, refit on everything.

    events: pool address -> coin news times (s). Returns (report for model.json, live model)."""
    events = events or {}
    pools, cuts = {}, {}
    for pool, df in frames.items():
        s = Series(proxies(df, mk), events=events.get(pool))
        c = _cut(s)
        if c < 0:
            continue
        bv = bar_variances(df)
        rr = {hz: realised(bv, hz).reindex(s.index) for hz in EVAL_HORIZONS}
        base = {hz: forecasts(bv, hz).reindex(s.index) for hz in EVAL_HORIZONS}
        pools[pool] = (s, {hz: rr[hz]["rv"].to_numpy() for hz in EVAL_HORIZONS},
                       {hz: rr[hz]["ret"].to_numpy() for hz in EVAL_HORIZONS}, base)
        cuts[pool] = c
    if not pools:
        return {}, {}
    first = max(N_GRID) + max(WINDOWS)
    keys = list(pools)
    rvs = [pools[p][1] for p in keys]

    def rows(p, lo, hi, h):  # origins in [lo, hi) whose target window (i, i+h] ends before hi
        i = np.arange(pools[p][0].T)
        return (i >= lo) & (i + h < hi)

    # market-only series for the BTC/SOL equations: design = before the earliest pool cut
    mpx = pd.DataFrame({k: bar_variances(mk[k])["gk"].clip(lower=FLOOR) for k in ("btc", "sol")}).dropna()
    ms = Series(mpx, assets=("btc", "sol"))
    first_cut_t = min(pools[p][0].index[c] for p, c in cuts.items())
    mi = np.arange(ms.T)
    m_design = (mi >= first) & (mi + 1 < np.searchsorted(ms.index, first_cut_t))
    m_all = (mi >= first) & (mi + 1 < ms.T)

    # 1) N per spec on the design period: fit on its first 2/3, score 1h QLIKE on the last 1/3
    inner = {p: first + int((c - first) * 2 / 3) for p, c in cuts.items()}
    tr = [(pools[p][0], rows(p, first, inner[p], 1)) for p in keys]
    va = [(pools[p][0], rows(p, inner[p], cuts[p], 1)) for p in keys]
    variants = []
    for name, spec in SPECS.items():
        for N in N_GRID:
            m = fit(tr, (ms, m_design), N, spec)
            m["scale"] = scales(tr, rvs, m, ("1h",))
            variants.append({"spec": name, "N": N, "validation_qlike_1h": _qlike_1h(va, rvs, m)})
    pick = {name: min((v for v in variants if v["spec"] == name), key=lambda v: v["validation_qlike_1h"])["N"]
            for name in SPECS}

    # 2) chosen specs fitted on the whole design period (24 h embargo before the hold-out)
    des = [(pools[p][0], rows(p, first, cuts[p], 24)) for p in keys]
    models = {}
    for name, spec in SPECS.items():
        models[name] = fit(des, (ms, m_design), pick[name], spec)
        models[name]["scale"] = scales(des, rvs, models[name])

    # 3) hold-out (and design) panel with every forecast on the same rows
    parts = {hz: [] for hz in EVAL_HORIZONS}
    for p in keys:
        s, rv, ret, base = pools[p]
        i = np.arange(s.T)
        for hz, h in EVAL_HORIZONS.items():
            d = pd.DataFrame({"t": s.index, "pool": p, "rv": rv[hz], "ret": ret[hz],
                              **{"F_" + n: forecast(s, m, hz) for n, m in models.items()},
                              "F_ewma": base[hz]["ewma"].to_numpy(), "F_cc": base[hz]["cc"].to_numpy(),
                              "news24": (s.hs < 24).astype(int)})
            d["F_news_prior"] = d["F_no_news"] * prior_multiplier(s.hs, h)
            d["period"] = np.where(i >= cuts[p], "holdout", "design")
            d = d[(i >= first) & ((i >= cuts[p]) | (i + h < cuts[p]))]
            parts[hz].append(d.dropna())
    LAST_PANELS.clear()
    LAST_PANELS.update({hz: pd.concat(v) for hz, v in parts.items()})
    report = {"protocol": {
        "target": "realised variance over the next 1 h / 24 h = sum of squared hourly log returns",
        "published_spec": PUBLISHED, "design_fraction": DESIGN_FRACTION, "n_grid": list(N_GRID),
        "windows_h": list(WINDOWS), "news_windows_h": list(NEWS_H), "news_prior": NEWS_PRIOR,
        "variants_tried": len(variants), "picked_N": pick, "forms_tried_on_holdout": FORMS_TRIED,
        "loss": "QLIKE = ln F + RV/F; DM with Newey-West lag h on the cross-pool mean loss difference, "
                "and a sign test on the share of pools where the model has the lower QLIKE; Holm over all tests",
    }, "variants": variants, "horizons": {}}
    pvals = {}
    for hz, h in EVAL_HORIZONS.items():
        P = pd.concat(parts[hz])
        res = {per: _evaluate(P[P["period"] == per], h, pvals if per == "holdout" else None, hz)
               for per in ("design", "holdout")}
        H = P[P["period"] == "holdout"]
        res["news"] = _news_effect(H)
        res["curve"] = calibration_curve(P, PUBLISHED)
        res["curve_ewma"] = calibration_curve(P, "ewma")
        res["period"] = [str(P["t"].min()), str(P["t"].max())]
        report["horizons"][hz] = res
    for key, padj in holm(pvals).items():
        hz, other, *sign = key.split(":")
        report["horizons"][hz]["holdout"]["dm"][other]["sign_p_holm" if sign else "p_holm"] = padj
    report["n_comparisons"] = len(pvals)
    report["n_pools"] = len(pools)
    report["n_pools_with_news"] = sum(1 for p in keys if np.isfinite(pools[p][0].hs).any())

    # 4) live model: the published spec, refitted on all rows (scales too)
    allr = [(pools[p][0], rows(p, first, pools[p][0].T, 24)) for p in keys]
    live = fit(allr, (ms, m_all), pick[PUBLISHED], SPECS[PUBLISHED])
    live["scale"] = scales(allr, rvs, live)
    report["coefficients"] = describe(live)
    report["design_coefficients"] = {n: describe(m) for n, m in models.items()}
    return report, live


def _evaluate(x: pd.DataFrame, h: int, pvals: dict | None, hz: str) -> dict:
    names = (PUBLISHED,) + COMPARE
    res = {"n_obs": int(len(x)), "n_pools": int(x["pool"].nunique()), "models": {}, "dm": {}}
    if x.empty:
        return res
    per_pool = {m: x.assign(L=qlike(x["rv"], x["F_" + m])).groupby("pool")["L"].mean() for m in names}
    for m in names:
        z = x["ret"] / np.sqrt(x["F_" + m])
        res["models"][m] = {
            "qlike": float(per_pool[m].mean()),
            "bias_ratio": float(x.groupby("pool")["rv"].mean().sum() / x.groupby("pool")["F_" + m].mean().sum()),
            "hit95": float((z.abs() <= 1.96).mean()),
            "pool_win_share_vs_ewma": float((per_pool[m] < per_pool["ewma"]).mean()),
        }
    for other in COMPARE:
        d = x.assign(d=qlike(x["rv"], x["F_" + PUBLISHED]) - qlike(x["rv"], x["F_" + other]))
        series = d.groupby("t")["d"].mean().sort_index().to_numpy()
        t = newey_west_t(series, lag=h)
        wins = int((per_pool[PUBLISHED] < per_pool[other]).sum())
        res["dm"][other] = {"mean_diff": float(np.nanmean(series)), "t": t, "p": norm_p(t),
                            "pools_better": wins / len(per_pool[other]),
                            "sign_p": sign_test(wins, len(per_pool[other]))}
        if pvals is not None:
            pvals[f"{hz}:{other}"] = norm_p(t)
            pvals[f"{hz}:{other}:sign"] = res["dm"][other]["sign_p"]
    return res


def sign_test(wins: int, n: int) -> float:
    """Two-sided binomial test of `wins` out of `n` pools against 1/2 (exact)."""
    if n == 0:
        return float("nan")
    k = min(wins, n - wins)
    tail = sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n
    return min(1.0, 2 * tail)


def _news_effect(x: pd.DataFrame) -> dict:
    """Realised variance after news relative to the no-news forecast and to EWMA (hold-out)."""
    out = {}
    for flag, g in x.groupby("news24"):
        out["after_news" if flag else "no_news"] = {
            "n_obs": int(len(g)), "n_pools": int(g["pool"].nunique()),
            "rv_over_f_no_news": float(g["rv"].sum() / g["F_no_news"].sum()),
            "rv_over_f_ewma": float(g["rv"].sum() / g["F_ewma"].sum()),
            "rv_over_f_harx": float(g["rv"].sum() / g["F_" + PUBLISHED].sum()),
        }
    return out


# ---------------------------------------------------------------- live use
def names(N: int, spec: tuple[bool, bool], eq: str = "own") -> list[str]:
    use_mkt, use_news = spec
    assets = (("own", "btc", "sol") if use_mkt else ("own",)) if eq == "own" else (eq, "sol" if eq == "btc" else "btc")
    out = ["const"]  # + offset ln mean168 of the predicted asset (coefficient 1)
    for a in assets:  # each relative to the asset's own ln mean168
        out += [f"{a}_lag{k}_rel" for k in range(1, N + 1)] + [f"{a}_mean24h_rel"]
    if eq == "own" and use_news:
        out += [f"news_{H}h" for H in NEWS_H]
    return out


def describe(model: dict) -> dict:
    return {"N": model["N"], "market": model["spec"][0], "news": model["spec"][1], "scale": model["scale"],
            "eqs": {eq: dict(zip(names(model["N"], model["spec"] if eq == "own" else (True, False), eq),
                                 map(float, b))) for eq, b in model["eqs"].items()}}


def to_json(model: dict) -> dict:
    return {"N": model["N"], "spec": list(model["spec"]), "scale": model["scale"],
            "eqs": {k: [float(x) for x in b] for k, b in model["eqs"].items()}}


def from_json(d: dict) -> dict:
    return {"N": int(d["N"]), "spec": tuple(d["spec"]), "scale": d["scale"],
            "eqs": {k: np.asarray(b, float) for k, b in d["eqs"].items()}}


def path_1h(df: pd.DataFrame, mk: dict, model: dict, events: list[int] | None = None) -> pd.Series:
    """The model's next-hour sigma at every past hour (for charts)."""
    s = Series(proxies(df, mk), events=events)
    return pd.Series(np.sqrt(forecast(s, model, "1h")), index=s.index)


def latest(df: pd.DataFrame, mk: dict, model: dict, events: list[int] | None = None) -> dict:
    """Current model sigma for 1h and 24h (fractions of price), or None when inputs are missing."""
    if not model or len(df) < model["N"] + max(WINDOWS) + 2:
        return {hz: None for hz in EVAL_HORIZONS}
    df = df.iloc[-(model["N"] + max(WINDOWS) + 48):]  # enough history for every feature of the last hour
    s = Series(proxies(df, mk), events=events)
    out = {}
    for hz in EVAL_HORIZONS:
        F = forecast(s, model, hz)[-1]
        out[hz] = math.sqrt(F) if np.isfinite(F) else None
    out["news_hours_ago"] = float(s.hs[-1]) if np.isfinite(s.hs[-1]) else None
    for eq in ("btc", "sol"):  # the system's own next-hour forecasts of its inputs (GK variance)
        e = model["eqs"].get(eq)
        if e is None:
            out[eq + "_1h"] = None
            continue
        X, off = _X(s, eq, (True, False), 1, model["N"], {}, {})
        v = float(np.exp(off[-1] + X[-1] @ e))
        out[eq + "_1h"] = math.sqrt(v) if np.isfinite(v) else None
    return out
