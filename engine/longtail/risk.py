"""Risk add-ons from CoinGecko token info and pool stats, and the haircut/tier rule.

Every flag is a plain rule on a CoinGecko field so a reader can check it by hand.
"""
from __future__ import annotations

FLAG_BITS = {  # bit positions, mirrored in the onchain VolFeed.flags (u16)
    "mint_authority": 0,      # token can still be minted, and CoinGecko does not list it (no coin id)
    "freeze_authority": 1,    # holders can be frozen, and CoinGecko does not list it
    "honeypot": 2,            # CoinGecko says is_honeypot == yes
    "concentrated": 3,        # top-10 holders own > 80% of supply (top quartile of the real pools)
    "wash_volume": 4,         # 24h volume > 20x reserve (or reserve ~ 0): volume is not backed by liquidity
    "thin": 5,                # reserve < $50k
    "low_gt_score": 6,        # GeckoTerminal score < 30
    "young": 7,               # pool younger than 7 days
    "dev_holding": 8,         # developer wallet holds > 5%
    "phantom_reserve": 9,     # reserve >= 90% of the token's FDV, or > $1M reserve with < 50 trades a day:
                              # the pool's own price values (most of) the supply; liquidity is not real
    "issuer_mint": 10,        # mint authority live on a CoinGecko-listed token (bridge, DAO, RWA issuer): a warning
    "issuer_freeze": 11,      # freeze authority live on a CoinGecko-listed token (e.g. regulated stables, RWAs)
}
CRITICAL = {"mint_authority", "freeze_authority", "honeypot", "wash_volume", "phantom_reserve"}
TURNOVER_MAX = 20.0
CONCENTRATED_TOP10_PCT = 80.0
THIN_USD = 50_000.0


def _f(x, default=None):
    try:
        return float(x)
    except (TypeError, ValueError):
        return default


def slippage(size_usd: float, reserve_usd: float) -> float | None:
    """Price impact of selling `size_usd` into a constant-product pool holding reserve_usd
    (half per side). Concentrated-liquidity pools hold more depth near the price, so this
    is a conservative (upper) estimate for them."""
    if not reserve_usd or reserve_usd <= 0:
        return None
    half = reserve_usd / 2
    return size_usd / (half + size_usd)


def pool_flags(pool: dict, info: dict | None, age_days: float | None) -> dict:
    reserve = _f(pool.get("reserve_in_usd"), 0.0)
    vol24 = _f((pool.get("volume_usd") or {}).get("h24"), 0.0)
    turnover = vol24 / reserve if reserve > 0 else float("inf")
    fdv = _f(pool.get("fdv_usd"))
    tx = (pool.get("transactions") or {}).get("h24") or {}
    trades24 = (tx.get("buys") or 0) + (tx.get("sells") or 0)
    flags = {
        "wash_volume": turnover > TURNOVER_MAX,
        "phantom_reserve": (fdv is not None and fdv > 0 and reserve >= 0.9 * fdv)
                           or (reserve > 1_000_000 and trades24 < 50),
        "thin": reserve < THIN_USD,
        "young": age_days is not None and age_days < 7,
    }
    details = {"reserve_usd": reserve, "volume_24h_usd": vol24, "fdv_usd": fdv, "trades_24h": trades24,
               "turnover": None if turnover == float("inf") else turnover}
    if info:
        dist = (info.get("holders") or {}).get("distribution_percentage") or {}
        top10 = _f(dist.get("top_10"))
        gt = _f(info.get("gt_score"))
        dev = _f(info.get("developer_holding_percentage"))
        listed = bool(info.get("coingecko_coin_id"))
        mint, freeze = info.get("mint_authority") == "yes", info.get("freeze_authority") == "yes"
        flags.update({
            "mint_authority": mint and not listed,
            "freeze_authority": freeze and not listed,
            "issuer_mint": mint and listed,
            "issuer_freeze": freeze and listed,
            "honeypot": info.get("is_honeypot") == "yes",
            "concentrated": top10 is not None and top10 > CONCENTRATED_TOP10_PCT,
            "low_gt_score": gt is not None and gt < 30,
            "dev_holding": dev is not None and dev > 5,
        })
        details.update({
            "gt_score": gt, "gt_score_details": info.get("gt_score_details"),
            "top10_pct": top10, "holders": (info.get("holders") or {}).get("count"),
            "mint_authority": info.get("mint_authority"), "freeze_authority": info.get("freeze_authority"),
            "is_honeypot": info.get("is_honeypot"), "dev_holding_pct": dev,
            "coingecko_coin_id": info.get("coingecko_coin_id"),
        })
    return {"flags": flags, "details": details}


def flags_mask(flags: dict) -> int:
    return sum(1 << FLAG_BITS[k] for k, v in flags.items() if v and k in FLAG_BITS)


def haircut(sigma_24h: float | None, k99: float, reserve_usd: float, size_usd: float = 10_000.0) -> float | None:
    """Collateral haircut for a 24h liquidation horizon: the 99% move (k99 * sigma_24h,
    k99 calibrated out of sample) plus the price impact of liquidating `size_usd`. Capped at 100%."""
    if sigma_24h is None:
        return None
    move = 1 - pow(2.718281828459045, -k99 * sigma_24h)  # downside in price terms
    slip = slippage(size_usd, reserve_usd)
    if slip is None:
        return 1.0
    return min(1.0, move + slip)


def tier(sigma_24h: float | None, reserve_usd: float, flags: dict) -> str:
    """A: blue-chip-like, B: lendable with a haircut, C: speculative, D: do not accept as collateral."""
    if sigma_24h is None or any(flags.get(k) for k in CRITICAL):
        return "D"
    if sigma_24h < 0.05 and reserve_usd >= 1_000_000:
        return "A"
    if sigma_24h < 0.10 and reserve_usd >= 250_000 and not flags.get("concentrated"):
        return "B"
    if sigma_24h < 0.25 and reserve_usd >= THIN_USD:
        return "C"
    return "D"
