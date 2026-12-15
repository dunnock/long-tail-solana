"""Hourly OHLCV history per pool, paged back with before_timestamp and stored as CSV."""
from __future__ import annotations

import time
from pathlib import Path

import pandas as pd

from .cg import CoinGecko
from .vol import to_frame

BARS_DIR = Path(__file__).resolve().parents[1] / "cache" / "bars"


def fetch_rows(cg: CoinGecko, pool: str, max_pages: int = 8) -> list[list[float]]:
    rows: list[list[float]] = []
    before = None
    for _ in range(max_pages):
        page = cg.ohlcv(pool, "hour", before=before)
        if not page:
            break
        rows.extend(page)
        oldest = int(min(r[0] for r in page))
        if len(page) < 1000 or (before is not None and oldest >= before):
            break
        before = oldest
    return rows


def load(cg: CoinGecko, pool: str, max_pages: int = 8, refresh: bool = True) -> pd.DataFrame:
    """Hourly bars on a full grid. The newest (still open) hour is dropped."""
    path = BARS_DIR / f"{pool}.csv"
    if path.exists() and not refresh:
        df = pd.read_csv(path, index_col="ts", parse_dates=["ts"])
        if df.empty:
            df.index = pd.DatetimeIndex([], tz="UTC", name="ts")
    else:
        df = to_frame(fetch_rows(cg, pool, max_pages))
        BARS_DIR.mkdir(parents=True, exist_ok=True)
        df.to_csv(path)
    # bars known up to when they were fetched: a cached file is not evidence of flat hours after it was written
    fetched = int(path.stat().st_mtime) if path.exists() else int(time.time())
    now_hour = pd.Timestamp(min(int(time.time()), fetched) // 3600 * 3600, unit="s", tz="UTC")
    df = df[df.index < now_hour]
    if len(df):  # carry the last close forward to the last closed hour before the fetch (no trades = flat)
        grid = pd.date_range(df.index[0], now_hour - pd.Timedelta(hours=1), freq="h")
        df = df.reindex(grid)
        df["c"] = df["c"].ffill()
        for k in ("o", "h", "l"):
            df[k] = df[k].fillna(df["c"])
        df["v"] = df["v"].fillna(0.0)
        df.index.name = "ts"
    return df
