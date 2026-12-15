"""Pool universe: liquid, older Solana pools of volatile tokens (stablecoins, LSTs and
tokenised stocks removed), one pool per token, plus the top pool of a few well-known
long-tail tokens. Pools are kept even if they later die (no survivorship filter on history)."""
from __future__ import annotations

from datetime import datetime, timezone

from .cg import CoinGecko, _with_included

STABLE_OR_PEGGED = {
    "USDC", "USDT", "USDG", "PYUSD", "EURC", "OUSD", "HYUSD", "JUPUSD", "USD1", "CASH", "SLUSD", "USDS",
    "USDE", "FDUSD", "UXD", "USDH", "SUSD", "AUSD", "USX", "USDY", "ONYC",
    "JITOSOL", "JUPSOL", "BSOL", "MSOL", "PSOL", "INF", "HSOL", "BNSOL", "DSOL", "JSOL", "VSOL", "STSOL",
    "WBTC", "CBBTC", "ZBTC", "WETH", "JLP", "92C",
}
CURATED_MINTS = {
    "BONK": "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    "WIF": "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    "POPCAT": "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
    "JUP": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    "JTO": "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
    "PYTH": "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
    "FARTCOIN": "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump",
    "PENGU": "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv",
    "TRUMP": "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
    "GOAT": "CzLSujWBLFsSjncfkh59rUFqvafWcY5tzedWJSuypump",
    "PNUT": "2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump",
    "MOODENG": "ED5nyyWEzpPPiWimP8vYm7sD7TD3LAt3Q3gRTWHzPJBY",
    "RENDER": "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof",
    "DRIFT": "DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7",
    "W": "85VBFQZC9TZkfaptBWjvUw7YbZjy52A6mjtPGjstQAmQ",
    "MEW": "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5",
    "GIGA": "63LfDmNb3MQ8mw9MtZ2To9bEA2M71kZUUGq5tiJxcqj9",
    "TNSR": "TNSRxcUxoT9xBG3de7PiJyTDYu7kskLqcpddxnEJAS6",
    "ORCA": "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
    "RAY": "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
}
SOL_USDC_ORCA = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE"


def _sym(p: dict) -> str:
    return (p.get("base_token") or {}).get("symbol", p["name"].split(" / ")[0]).upper()


def _xstock(sym: str) -> bool:
    return len(sym) > 2 and sym.endswith("X") and sym[:-1].isalpha() and sym[:-1].isupper() and sym not in {"MAX"}


def eligible(p: dict) -> bool:
    s = _sym(p)
    if p["address"] == SOL_USDC_ORCA:
        return True
    return s not in STABLE_OR_PEGGED and not _xstock(s) and s not in {"SOL", "WSOL"}


def age_days(p: dict) -> float | None:
    try:
        t = datetime.fromisoformat(p["pool_created_at"].replace("Z", "+00:00"))
        return (datetime.now(timezone.utc) - t).total_seconds() / 86400
    except Exception:
        return None


def build(cg: CoinGecko, pages: int = 10, min_reserve: float = 100_000, min_age_days: int = 45) -> list[dict]:
    best: dict[str, dict] = {}

    def add(p, source):
        if not eligible(p):
            return
        b = p.get("base_token_id") or p["address"]
        if b not in best or float(p.get("reserve_in_usd") or 0) > float(best[b].get("reserve_in_usd") or 0):
            best[b] = {**p, "source": source}

    add(cg.pool(SOL_USDC_ORCA), "reference")
    # by trade count first (spoofed pools have huge reserves but few trades), then by volume
    for sort in ("h24_tx_count_desc", "h24_volume_usd_desc"):
        for page in range(1, pages + 1):
            d = cg.get("/onchain/pools/megafilter", ttl=6 * 3600, networks="solana", reserve_in_usd_min=min_reserve,
                       h24_volume_usd_min=10_000, pool_created_hour_min=24 * min_age_days, sort=sort,
                       include="base_token,quote_token,dex", page=page)
            rows = _with_included(d)
            for p in rows:
                add(p, "megafilter")
            if len(rows) < 20:
                break
    for sym, mint in CURATED_MINTS.items():
        try:
            d = cg.get(f"/onchain/networks/solana/tokens/{mint}/pools", ttl=6 * 3600,
                       include="base_token,quote_token,dex", sort="h24_volume_usd_liquidity_desc")
        except Exception as e:  # unknown mint etc.
            print(f"  skip {sym}: {e}")
            continue
        rows = [p for p in _with_included(d) if p.get("base_token_id") == f"solana_{mint}"]
        if rows:
            add(max(rows, key=lambda p: float(p.get("reserve_in_usd") or 0)), "curated")
    out = sorted(best.values(), key=lambda p: -float(p.get("reserve_in_usd") or 0))
    for p in out:
        p["symbol"] = _sym(p)
        p["age_days"] = age_days(p)
    return out
