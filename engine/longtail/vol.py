"""Volatility estimators on hourly pool OHLCV.

All quantities are log-price variances. Forecasts made at the close of hour t use
bars <= t only. A horizon-h variance forecast is h times the per-hour forecast.

Models (parameters fixed a priori, not fitted; see MODELS):
  ewma     RiskMetrics EWMA of squared close-to-close returns, half-life matched to horizon
  cc       mean of squared close-to-close returns over a trailing window (the naive baseline)
  park     Parkinson high-low estimator over a trailing window
  gk       Garman-Klass (with the open-vs-previous-close gap term) over a trailing window
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

HORIZONS = {"1h": 1, "24h": 24, "7d": 168}
# trailing window (hours) and EWMA decay per horizon, fixed before looking at results
WINDOW = {"1h": 24, "24h": 168, "7d": 720}
LAMBDA = {"1h": 0.94, "24h": 0.99, "7d": 0.998}
MODELS = ("ewma", "cc", "park", "gk")
# every forecast is floored at (10 bp)^2 per hour: windowed estimators return 0 after a
# day without trades, which would claim a riskless token
FLOOR_PER_HOUR = 1e-6
HOURS_PER_YEAR = 24 * 365
LN2 = math.log(2.0)


def to_frame(rows: list[list[float]]) -> pd.DataFrame:
    """CoinGecko ohlcv_list rows -> hourly frame on a complete grid.

    Hours without trades are not returned by the API; they are filled with a flat
    bar at the previous close and zero volume (a zero return, which is what a
    holder of the token experienced)."""
    empty = pd.DataFrame(columns=["o", "h", "l", "c", "v"], dtype=float,
                         index=pd.DatetimeIndex([], tz="UTC", name="ts"))
    if not rows:
        return empty
    df = pd.DataFrame(rows, columns=["ts", "o", "h", "l", "c", "v"]).drop_duplicates("ts")
    df["ts"] = pd.to_datetime(df["ts"].astype("int64"), unit="s", utc=True)
    df = df.set_index("ts").sort_index().astype(float)
    df = df[(df[["o", "h", "l", "c"]] > 0).all(axis=1)]
    if df.empty:
        return empty
    grid = pd.date_range(df.index[0], df.index[-1], freq="h")
    df = df.reindex(grid)
    df["c"] = df["c"].ffill()
    for k in ("o", "h", "l"):
        df[k] = df[k].fillna(df["c"])
    df["v"] = df["v"].fillna(0.0)
    df.index.name = "ts"
    return df


def bar_variances(df: pd.DataFrame) -> pd.DataFrame:
    """Per-hour variance contributions of each estimator (log terms)."""
    c_prev = df["c"].shift(1)
    r = np.log(df["c"] / c_prev)
    hl = np.log(df["h"] / df["l"])
    co = np.log(df["c"] / df["o"])
    gap = np.log(df["o"] / c_prev)
    out = pd.DataFrame(index=df.index)
    out["r"] = r
    out["cc"] = r ** 2
    out["park"] = hl ** 2 / (4 * LN2)
    out["gk"] = (0.5 * hl ** 2 - (2 * LN2 - 1) * co ** 2).clip(lower=0) + gap.fillna(0) ** 2
    return out.iloc[1:]


def ewma(r2: pd.Series, lam: float, warmup: int = 24) -> pd.Series:
    """sigma^2 for hour t+1 known at the close of t (value indexed at t)."""
    x = r2.to_numpy()
    out = np.full(len(x), np.nan)
    if len(x) < warmup:
        return pd.Series(out, index=r2.index)
    s = float(np.mean(x[:warmup]))
    for i in range(len(x)):
        s = lam * s + (1 - lam) * x[i]
        if i >= warmup - 1:
            out[i] = s
    return pd.Series(out, index=r2.index)


def forecasts(bv: pd.DataFrame, horizon: str) -> pd.DataFrame:
    """Horizon variance forecasts per model, indexed by the forecast time t."""
    h, w = HORIZONS[horizon], WINDOW[horizon]
    f = pd.DataFrame(index=bv.index)
    f["ewma"] = ewma(bv["cc"], LAMBDA[horizon], warmup=min(w, 168)) * h
    for m in ("cc", "park", "gk"):
        f[m] = bv[m].rolling(w, min_periods=w).mean() * h
    return f.clip(lower=FLOOR_PER_HOUR * h)


def realised(bv: pd.DataFrame, horizon: str) -> pd.DataFrame:
    """Realised variance and cumulative return over (t, t+h], indexed at t."""
    h = HORIZONS[horizon]
    rv = bv["cc"][::-1].rolling(h, min_periods=h).sum()[::-1].shift(-1)
    ret = bv["r"][::-1].rolling(h, min_periods=h).sum()[::-1].shift(-1)
    return pd.DataFrame({"rv": rv, "ret": ret})


def latest(df: pd.DataFrame) -> dict:
    """Current sigma per horizon and model (as fractions of price, not annualised)."""
    bv = bar_variances(df)
    out = {}
    for hz in HORIZONS:
        f = forecasts(bv, hz)
        last = f.iloc[-1] if len(f) else pd.Series(dtype=float)
        out[hz] = {m: (math.sqrt(last[m]) if m in last and np.isfinite(last[m]) else None) for m in MODELS}
    return out


def annualise(sigma: float, horizon: str) -> float:
    return sigma * math.sqrt(HOURS_PER_YEAR / HORIZONS[horizon])
