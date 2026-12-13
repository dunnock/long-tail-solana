"""Hourly BTC and SOL bars (CoinGecko /coins/{id}/ohlc/range, interval=hourly).

CoinGecko stamps each candle with its END time; the frames here are indexed by the bar
START, like the GeckoTerminal pool bars (bar t covers [t, t+1h)). The open hour is dropped.
History is fetched in fixed 30-day chunks so closed chunks are cached for good.
"""
from __future__ import annotations

import time

import pandas as pd

from .cg import CoinGecko
from .vol import to_frame

MARKETS = {"btc": "bitcoin", "sol": "solana"}
CHUNK_S = 30 * 86400


def fetch(cg: CoinGecko, coin_id: str, start: int, end: int | None = None) -> pd.DataFrame:
    """Hourly bars of a CoinGecko coin in USD over [start, end), indexed by bar start (UTC)."""
    now = int(time.time())
    end = min(end or now, now)
    rows = []
    c0 = start // CHUNK_S * CHUNK_S
    for a in range(c0, end, CHUNK_S):
        b = a + CHUNK_S
        closed = b < now - 3 * 3600
        d = cg.get(f"/coins/{coin_id}/ohlc/range", ttl=None if closed else 120, vs_currency="usd",
                   interval="hourly", **{"from": a, "to": b if closed else min(b, now // 600 * 600)})  # 10-min key: few cache files
        # [ms end-of-candle, o, h, l, c] -> [s start-of-candle, o, h, l, c, v]
        rows += [[int(r[0]) // 1000 - 3600, r[1], r[2], r[3], r[4], 0.0] for r in d]
    df = to_frame(rows)
    now_hour = now // 3600 * 3600
    return df[(df.index >= pd.Timestamp(start, unit="s", tz="UTC"))
              & (df.index < pd.Timestamp(min(end, now_hour), unit="s", tz="UTC"))]


def load(cg: CoinGecko, start: int, end: int | None = None) -> dict[str, pd.DataFrame]:
    return {k: fetch(cg, cid, start, end) for k, cid in MARKETS.items()}
