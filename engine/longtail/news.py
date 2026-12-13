"""Coin-specific news times from CoinGecko /news and /insights (for the volatility model).

A separate study (task t-20261212-7fb4, 49 Solana coins, Jun-Dec 2026) found that after
coin-specific news, absolute moves run 1.2-1.3x their normal size for 1-24 h, with no
reliable direction, and that news tends to follow the move. Here the news times become a
model input; the model, not this prior, decides on the design period how much they add.

Items are kept when the title names the coin (its name or ticker), the classifier of that
study: recaps, sector round-ups and items that only tag the coin are dropped.
- /insights takes from/to dates, so history is pulled in date windows (complete back to `since`).
- /news returns only the newest 400 items per coin (20 pages of 20); its items are used as they come.
An item counts from its `posted_at` (when CoinGecko lists it, i.e. when it is knowable).
"""
from __future__ import annotations

import datetime as dt
import re

from .cg import CoinGecko

PER_PAGE, MAX_PAGES = 20, 20
RECAP = re.compile(r"(?i)\b(market|sector|daily|weekly|top \d+|altcoins|memecoins|meme coins|cryptocurrencies|"
                   r"tokens to watch|crypto news today)\b")
CJK = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")
COMMON_WORDS = {"W", "ME", "BP", "ACT", "BAN", "ORE", "NOS", "IO", "CASH", "GOAT", "CARDS", "MET", "THE", "AI", "A",
                "SOL", "USD", "ONE", "IT", "ON", "UP", "GO", "BUY", "HOLD"}


def alias_rx(name: str, symbol: str) -> re.Pattern | None:
    """Coin name (case-insensitive) or ticker (case-sensitive, optional $). Short/common tickers need the $."""
    parts = []
    name = (name or "").strip()
    if len(name) >= 4 and name.upper() not in COMMON_WORDS:
        parts.append(r"(?i:\b%s\b)" % re.escape(name))
    tick = (symbol or "").strip().lstrip("$").upper()
    if tick:
        if len(tick) >= 3 and tick not in COMMON_WORDS:
            parts.append(r"(?<![A-Za-z])\$?%s\b" % re.escape(tick))
        else:
            parts.append(r"\$%s\b" % re.escape(tick))
    return re.compile("|".join(parts)) if parts else None


def is_specific(item: dict, rx: re.Pattern | None) -> bool:
    t = item.get("title") or ""
    if rx is None or CJK.search(t) or not rx.search(t):
        return False
    return not RECAP.search(rx.sub(" ", t)) and len(item.get("related_coin_ids") or []) < 4


def _ts(item: dict) -> int | None:
    try:
        return int(dt.datetime.fromisoformat(item["posted_at"].replace("Z", "+00:00")).timestamp())
    except (KeyError, ValueError, AttributeError):
        return None


def _day(t: int) -> str:
    return dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%d")


def _insights_window(cg: CoinGecko, coin: str, a: int, b: int, ttl, depth: int = 0) -> list[dict]:
    """Every insight in days [a, b]; a window that fills all 20 pages is split in two."""
    out = []
    for page in range(1, MAX_PAGES + 1):
        d = cg.get("/insights", ttl=ttl, coin_id=coin, per_page=PER_PAGE, page=page,
                   **{"from": _day(a), "to": _day(b)})
        if not isinstance(d, list):
            break
        out += d
        if len(d) < PER_PAGE:
            return out
    if b - a > 2 * 86400 and depth < 8:  # truncated: split the window
        mid = (a + b) // 2 // 86400 * 86400
        return (_insights_window(cg, coin, a, mid, ttl, depth + 1)
                + _insights_window(cg, coin, mid + 86400, b, ttl, depth + 1))
    return out


def history(cg: CoinGecko, coin: str, since: int, now: int, live_ttl: float = 3600) -> list[dict]:
    """All /insights since `since` (closed 90-day windows cached for good) plus the newest /news pages."""
    items = []
    span = 90 * 86400
    a = since // span * span  # fixed 90-day windows on the epoch grid: closed ones stay cached
    while a <= now:
        b = min(a + span - 86400, now)
        closed = b < now - 2 * 86400
        items += _insights_window(cg, coin, a, b, None if closed else live_ttl)
        a += span
    for page in range(1, MAX_PAGES + 1):
        d = cg.get("/news", ttl=live_ttl, coin_id=coin, type="news", per_page=PER_PAGE, page=page)
        if not isinstance(d, list):
            break
        items += d
        if len(d) < PER_PAGE or (_ts(d[-1]) or 0) < since:
            break
    return items


def recent(cg: CoinGecko, coin: str, now: int, ttl: float = 1800) -> list[dict]:
    """Items of the last ~2 days only (2 calls): enough for the live 24 h news input."""
    items = cg.get("/insights", ttl=ttl, coin_id=coin, per_page=PER_PAGE, page=1,
                   **{"from": _day(now - 2 * 86400), "to": _day(now)})
    news = cg.get("/news", ttl=ttl, coin_id=coin, type="news", per_page=PER_PAGE, page=1)
    return (items if isinstance(items, list) else []) + (news if isinstance(news, list) else [])


def event_times(items: list[dict], name: str, symbol: str) -> list[int]:
    """Sorted unique posting times (s) of the coin-specific items (same title = one event)."""
    rx = alias_rx(name, symbol)
    seen, out = set(), []
    for it in items:
        key = (it.get("title") or "").strip().lower()
        t = _ts(it)
        if t is None or key in seen or not is_specific(it, rx):
            continue
        seen.add(key)
        out.append(t)
    return sorted(out)
