"""Backtest for a market maker: a spread scaled by the next-hour volatility forecast vs a fixed spread.

Each hour t the maker quotes one unit on each side around the close: bid = C_t e^-s, ask = C_t e^+s, live during
hour t+1. A side fills when the hour's low (high) reaches it; any fill is flattened at the close C_{t+1}, paying an
exit cost per fill. P&L per hour (log units, per unit quoted on each side):
    buy fill:  ln(C_{t+1} / bid) - cost = r_{t+1} + s - cost
    sell fill: ln(ask / C_{t+1}) - cost = s - r_{t+1} - cost
A narrow quote fills often but is picked off when the price runs through it (adverse selection); a wide one fills
rarely. Where the width should be depends on how far the price will move in the next hour: what the feed forecasts.

Main comparison, per pool on its hold-out (last 40% of its usable hours, the calibration split), for k = 1..4:
  - mc_ewma: s = k * sigma_1h of the market-corrected EWMA (mcewma.py, coefficients fitted on the design period);
  - ewma:    s = k * sigma_1h of the feed's EWMA;
  - fixed:   one constant s = the mean of the vol-scaled s over the same hours (same average spread; it uses the
             hold-out's own mean, which favours the fixed spread);
  - shuffled: the vol-scaled spreads assigned to random hours (placebo: same spreads, no timing).
So the question is not "which width" but "given a spread budget, does putting the width in the right hours pay".
Also reported (TUNED): each rule with its one parameter per pool chosen on the design period (fixed width from
FIXED_BPS, k from K_GRID), the honest test of a maker who would tune a fixed spread per pair.
Fills are detected from hourly high/low, which on DEX pools include single-trade spikes (sandwiches) that revert:
that flatters wide quotes most (a spike fill far from the close is a sure win), so it favours the tuned fixed rule,
which mostly quotes very wide. P&L is linear in the exit cost; break-even costs are reported. No inventory carried,
no queue position, no rebates.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import mcewma
from .calibrate import DESIGN_FRACTION

K_VALUES = (1.0, 2.0, 3.0, 4.0)
FIXED_BPS = (10, 20, 30, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000)
K_GRID = (0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0, 12.0, 16.0)
COST_BPS = 10.0  # exit cost per fill (fee + slippage of flattening), bps
MIN_S, MAX_S = 5e-4, 0.25  # half-spread clamp: 5 bps .. 25%
RULES = ("mc_ewma", "ewma")


def pnl(c0: np.ndarray, hi: np.ndarray, lo: np.ndarray, c1: np.ndarray, s: np.ndarray, cost: float) -> tuple[np.ndarray, np.ndarray]:
    """Per-hour P&L (log units) and fill count of a quote at half-spread s (log) around c0, live over (hi, lo, c1)."""
    s = np.clip(s, MIN_S, MAX_S)
    r = np.log(c1 / c0)
    buy = np.log(lo / c0) <= -s
    sell = np.log(hi / c0) >= s
    return buy * (r + s - cost) + sell * (s - r - cost), buy.astype(int) + sell.astype(int)


def panel(df: pd.DataFrame, mk: dict, model: dict) -> tuple[pd.DataFrame, pd.Timestamp | None]:
    """Per origin hour t: close, next hour's high/low/close, and the two next-hour sigma forecasts known at t;
    plus the first hold-out origin, the same positional cut as mcewma.run (so the design coefficients never saw it)."""
    px = mcewma.proxies(df, mk)
    x = pd.DataFrame(index=px.index)
    x["c0"] = df["c"].reindex(px.index)
    for a, b in (("hi", "h"), ("lo", "l"), ("c1", "c")):
        x[a] = df[b].shift(-1).reindex(px.index)
    x["s_ewma"] = np.sqrt(px["ewma"])
    x["s_mc_ewma"] = np.sqrt(mcewma.forecast(px, model))
    first = mcewma._first(max(mcewma.N_GRID))
    usable = np.arange(first, len(px) - 1)
    cut = px.index[int(usable[int(len(usable) * DESIGN_FRACTION)])] if len(usable) >= 300 else None
    x = x.iloc[mcewma._first(model["N"]):].replace([np.inf, -np.inf], np.nan).dropna()
    return x[(x[["c0", "hi", "lo", "c1"]] > 0).all(axis=1)], cut


def _t(d: np.ndarray) -> float:
    return float(d.mean() / (d.std(ddof=1) / np.sqrt(len(d)))) if len(d) > 1 and d.std(ddof=1) > 0 else 0.0


def _cmp(a: np.ndarray, b: np.ndarray) -> dict:
    d = a - b
    wins = int((d > 0).sum())
    return {"mean_gain_bps": float(d.mean()), "median_gain_bps": float(np.median(d)), "t": _t(d),
            "pools_better": wins / len(d), "sign_p": mcewma.sign_test(wins, len(d))}


def _best(x: pd.DataFrame, rule: str, cost: float) -> float:
    a = [x[c].to_numpy() for c in ("c0", "hi", "lo", "c1")]
    grid = FIXED_BPS if rule == "fixed" else K_GRID
    val = [pnl(*a, np.full(len(x), p / 1e4) if rule == "fixed" else p * x["s_" + rule].to_numpy(), cost)[0].mean() for p in grid]
    return grid[int(np.argmax(val))]


def run(frames: dict[str, pd.DataFrame], mk: dict, model: dict, symbols: dict[str, str], cost_bps: float = COST_BPS) -> dict:
    """model: the market-corrected EWMA fitted on the design period only. -> mm.json"""
    cost = cost_bps / 1e4
    by_k: dict[str, dict] = {f"{k:.1f}": {"pools": []} for k in K_VALUES}
    tuned = []
    for pool, df in frames.items():
        x, cut_t = panel(df, mk, model)
        if cut_t is None or len(x) < 500:
            continue
        des, ho = x[x.index < cut_t], x[x.index >= cut_t]
        if len(ho) < 200 or len(des) < 200:
            continue
        a = [ho[c].to_numpy() for c in ("c0", "hi", "lo", "c1")]
        sym = symbols.get(pool, pool[:6])
        for k in K_VALUES:
            row = {"pool": pool, "symbol": sym}
            for rule in RULES:
                s = np.clip(k * ho["s_" + rule].to_numpy(), MIN_S, MAX_S)
                v, f = pnl(*a, s, cost)
                vf, ff = pnl(*a, np.full(len(s), s.mean()), cost)
                day = pd.Series(v, index=ho.index).resample("1D").sum()
                dayf = pd.Series(vf, index=ho.index).resample("1D").sum()
                row[rule] = {"pnl_bps": float(v.mean() * 1e4), "fills": float(f.mean()), "spread_bps": float(s.mean() * 2e4),
                             "worst5_day_bps": float(day.quantile(0.05) * 1e4)}
                row["fixed_" + rule] = {"pnl_bps": float(vf.mean() * 1e4), "fills": float(ff.mean()),
                                        "worst5_day_bps": float(dayf.quantile(0.05) * 1e4)}
                if rule == "mc_ewma":
                    vs, _ = pnl(*a, np.random.default_rng(0).permutation(s), cost)
                    row["shuffled_mc_ewma"] = {"pnl_bps": float(vs.mean() * 1e4)}
            by_k[f"{k:.1f}"]["pools"].append(row)
        t = {"pool": pool, "symbol": sym}
        for rule in ("fixed",) + RULES:
            p = _best(des, rule, cost)
            s = np.full(len(ho), p / 1e4) if rule == "fixed" else p * ho["s_" + rule].to_numpy()
            t[rule] = {"param": p, "pnl_bps": float(pnl(*a, s, cost)[0].mean() * 1e4)}
        tuned.append(t)
    if not tuned:
        return {}

    for blk in by_k.values():
        rows = blk["pools"]
        col = lambda name: np.array([r[name]["pnl_bps"] for r in rows])  # noqa: E731
        blk["mean_pnl_bps"] = {n: float(col(n).mean()) for n in ("mc_ewma", "ewma", "fixed_mc_ewma", "fixed_ewma", "shuffled_mc_ewma")}
        blk["mean_spread_bps"] = {n: float(np.mean([r[n]["spread_bps"] for r in rows])) for n in RULES}
        blk["fills_per_hour"] = {n: float(np.mean([r[n]["fills"] for r in rows])) for n in RULES + ("fixed_mc_ewma", "fixed_ewma")}
        blk["median_worst5_day_bps"] = {n: float(np.median([r[n]["worst5_day_bps"] for r in rows]))
                                        for n in ("mc_ewma", "ewma", "fixed_mc_ewma", "fixed_ewma")}
        blk["vs"] = {"mc_ewma:fixed": _cmp(col("mc_ewma"), col("fixed_mc_ewma")),
                     "ewma:fixed": _cmp(col("ewma"), col("fixed_ewma")),
                     "mc_ewma:shuffled": _cmp(col("mc_ewma"), col("shuffled_mc_ewma")),
                     "mc_ewma:ewma": _cmp(col("mc_ewma"), col("ewma"))}
        # P&L is linear in the exit cost: the edge over the fixed spread shrinks by (extra fills/h) per bp of cost
        for rule in RULES:
            extra = blk["fills_per_hour"][rule] - blk["fills_per_hour"]["fixed_" + rule]
            g = blk["vs"][f"{rule}:fixed"]["mean_gain_bps"]
            blk["vs"][f"{rule}:fixed"]["breakeven_cost_bps"] = float(cost_bps + g / extra) if extra > 0 else None
    tc = lambda name: np.array([r[name]["pnl_bps"] for r in tuned])  # noqa: E731
    return {
        "protocol": {"quote": "one unit each side at C_t e^-s and C_t e^+s, live one hour, fills from the hour's high/low, "
                              "flattened at the next close", "cost_bps_per_fill": cost_bps, "k_values": list(K_VALUES),
                     "half_spread_clamp": [MIN_S, MAX_S], "period": "hold-out (last 40% of each pool's usable hours)",
                     "fixed": "same average spread as the vol-scaled rule over the same hours",
                     "variants_tried": len(K_VALUES), "tuned_grids": {"fixed_bps": list(FIXED_BPS), "k": list(K_GRID)}},
        "n_pools": len(tuned), "by_k": by_k,
        "tuned": {"mean_pnl_bps": {n: float(tc(n).mean()) for n in ("fixed",) + RULES},
                  "median_pnl_bps": {n: float(np.median(tc(n))) for n in ("fixed",) + RULES},
                  "pools_profitable": {n: float((tc(n) > 0).mean()) for n in ("fixed",) + RULES},
                  "fixed_at_grid_top": float(np.mean([r["fixed"]["param"] == FIXED_BPS[-1] for r in tuned])),
                  "median_fixed_half_spread_bps": float(np.median([r["fixed"]["param"] for r in tuned])),
                  "vs": {"mc_ewma:fixed": _cmp(tc("mc_ewma"), tc("fixed")), "ewma:fixed": _cmp(tc("ewma"), tc("fixed"))},
                  "pools": tuned},
    }
