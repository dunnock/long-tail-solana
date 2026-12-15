"""24h bid/ask bands for market makers, from CoinGecko.

DEX (onchain): an AMM has no order book, so the touched ask is what takers paid when buying the
base token and the touched bid is what they received when selling it. From CoinGecko's pool
trades (`/onchain/.../pools/{pool}/trades?trading_period=1d`, paged with the cursor) we keep a
rolling 24h tape per pool (incremental: each round fetches pages until it reaches trades it
already has) and report max/min/last of each side. Anomalous trades (CoinGecko's flag) are dropped.

CEX: CoinGecko's `/coins/{id}/tickers` gives, per exchange, the last trade and the bid-ask spread
(%) at its last fetch, not the book itself and not its history. Each round we sample it and estimate
bid = last * (1 - spread/2), ask = last * (1 + spread/2) for USD-quoted, non-stale tickers with
>= $50k 24h volume and within 2% of the cross-venue median; the 24h max/min come from our samples (so their resolution is the sampling interval).
The consolidated book is the best bid (highest) and best ask (lowest) across the 5 most liquid venues.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import pandas as pd

from .cg import CACHE_DIR, CoinGecko

WINDOW_S = 24 * 3600
OVERLAP_S = 120
USD_TARGETS = {"USD", "USDT", "USDC", "FDUSD"}
MAX_SPREAD_PCT = 2.0
MIN_VOLUME_USD = 50_000
MAX_DEV_FROM_MEDIAN = 0.02
CONSOLIDATED_VENUES = 5  # best bid/ask across the most liquid venues only: thin venues' stale prints cross the book
# wrapped tokens' CoinGecko ids carry only DEX markets; their CEX markets are on the native coin
CEX_COIN_ALIASES = {"wrapped-solana": "solana"}
QUOTES_DIR = CACHE_DIR / "quotes"


# ---- DEX: rolling trade tape ---------------------------------------------------------------
def _trade(d: dict, base: str) -> dict | None:
    a = d["attributes"]
    if a.get("is_anomalous"):
        return None
    t = pd.Timestamp(a["block_timestamp"]).timestamp()
    if a["to_token_address"] == base:  # taker bought base: paid the ask
        side, px = "ask", a["price_to_in_usd"]
    elif a["from_token_address"] == base:  # taker sold base: hit the bid
        side, px = "bid", a["price_from_in_usd"]
    else:
        return None
    try:
        px = float(px)
    except (TypeError, ValueError):
        return None
    return {"tx": a["tx_hash"], "t": t, "side": side, "px": px, "usd": float(a.get("volume_in_usd") or 0)}


def _archive_record(d: dict, base: str) -> dict:
    a = d["attributes"]
    buy = a["to_token_address"] == base
    f = lambda k: float(a[k]) if a.get(k) not in (None, "") else None  # noqa: E731
    return {"tx": a["tx_hash"], "block": a.get("block_number"), "t": pd.Timestamp(a["block_timestamp"]).timestamp(),
            "side": "ask" if buy else ("bid" if a["from_token_address"] == base else None),
            "px_usd": f("price_to_in_usd") if buy else f("price_from_in_usd"),
            "base_amount": f("to_token_amount") if buy else f("from_token_amount"),
            "quote_amount": f("from_token_amount") if buy else f("to_token_amount"),
            "usd": f("volume_in_usd"), "wallet": a.get("tx_from_address"), "anomalous": bool(a.get("is_anomalous"))}


def archive_trades(rows: list[dict], pool: str, base: str, archive: Path) -> int:
    """Append raw trades to <archive>/<UTC date>/<pool>.jsonl (one file per pool and day)."""
    by_day: dict[str, list[str]] = {}
    for r in sorted((_archive_record(x, base) for x in rows), key=lambda r: r["t"]):
        day = pd.Timestamp(r["t"], unit="s", tz="UTC").strftime("%Y-%m-%d")
        by_day.setdefault(day, []).append(json.dumps(r, separators=(",", ":")))
    for day, lines in by_day.items():
        (archive / day).mkdir(parents=True, exist_ok=True)
        with (archive / day / f"{pool}.jsonl").open("a") as fh:
            fh.write("\n".join(lines) + "\n")
    return len(rows)


def update_tape(cg: CoinGecko, pool: str, base: str, now: float | None = None, max_pages: int = 40,
                store: Path = QUOTES_DIR / "dex", archive: Path | None = None) -> tuple[list[dict], bool]:
    """Bring the pool's 24h tape up to date. Returns (trades, complete) where complete means the tape
    reaches back 24h (or to the pool's first trade in that window)."""
    now = now or time.time()
    path = store / f"{pool}.json"
    old = json.loads(path.read_text()) if path.exists() else {"trades": [], "complete_from": None}
    skipped = {k: v for k, v in old.get("skipped", {}).items() if v >= now - WINDOW_S}  # tx -> t, not in the tape
    known = {t["tx"] for t in old["trades"]} | set(skipped)
    # CoinGecko lists a swap 1-25 s after its block, ordered by block time: a late listing can sort below
    # trades we already have, so keep paging OVERLAP_S past the newest known trade before stopping
    stop_below = max((t["t"] for t in old["trades"]), default=now) - OVERLAP_S
    new, raw_new, seen_new, cursor, reached_known, exhausted, oldest = [], [], set(), None, False, False, now
    for page in range(max_pages):
        params = {"trading_period": "1d"} | ({"cursor": cursor} if cursor else {})
        d = cg.get(f"/onchain/networks/solana/pools/{pool}/trades", ttl=0, **params)
        rows = d.get("data", [])
        for r in rows:
            oldest = min(oldest, pd.Timestamp(r["attributes"]["block_timestamp"]).timestamp())
            h = r["attributes"]["tx_hash"]
            if h in known:
                reached_known = True
                continue
            if h in seen_new:
                continue
            seen_new.add(h)
            raw_new.append(r)
            tr = _trade(r, base)
            if tr:
                new.append(tr)
            else:
                skipped[h] = pd.Timestamp(r["attributes"]["block_timestamp"]).timestamp()
        cursor = (d.get("meta") or {}).get("next_cursor")
        if not rows and page == 0 and old["trades"]:
            # an empty first page is a transient upstream answer, not "no trades": keep the stored tape as is
            trades = sorted([t for t in old["trades"] if t["t"] >= now - WINDOW_S], key=lambda t: t["t"])
            return trades, (old.get("complete_from") or now) <= now - WINDOW_S + 300
        if not cursor or not rows:
            exhausted = True
            break
        if (reached_known and oldest < stop_below) or oldest < now - WINDOW_S:
            break
    # complete_from: the earliest time from which the stored tape has no gaps
    if reached_known:
        complete_from = old.get("complete_from") or min((t["t"] for t in old["trades"]), default=oldest)
        trades = old["trades"] + new
    elif exhausted or oldest < now - WINDOW_S:
        complete_from, trades = now - WINDOW_S, new  # walked back over the whole window
    else:
        complete_from, trades = oldest, new  # page limit hit: older stored trades may have a gap, drop them
    trades = sorted([t for t in trades if t["t"] >= now - WINDOW_S], key=lambda t: t["t"])
    if archive is not None and raw_new:
        archive_trades(raw_new, pool, base, archive)
    store.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"trades": trades, "complete_from": complete_from, "skipped": skipped}))
    return trades, complete_from <= now - WINDOW_S + 300


def _side(trs: list[dict], side: str) -> dict | None:
    s = [t for t in trs if t["side"] == side]
    if not s:
        return None
    hi = max(s, key=lambda t: t["px"])
    lo = min(s, key=lambda t: t["px"])
    return {"max": hi["px"], "max_t": hi["t"], "min": lo["px"], "min_t": lo["t"], "last": s[-1]["px"], "last_t": s[-1]["t"],
            "n": len(s), "usd": sum(t["usd"] for t in s)}


def dex_bands(trades: list[dict], complete: bool, now: float | None = None) -> dict:
    now = now or time.time()
    trs = [t for t in trades if t["t"] >= now - WINDOW_S]
    return {"ask": _side(trs, "ask"), "bid": _side(trs, "bid"), "trades": len(trs),
            "covers_hours": round((now - min((t["t"] for t in trs), default=now)) / 3600, 2), "complete_24h": complete,
            "source": "CoinGecko onchain pool trades (taker buys = ask, taker sells = bid)"}


# ---- CEX: sampled tickers --------------------------------------------------------------------
def cex_sample(cg: CoinGecko, coin_id: str, now: float | None = None) -> dict:
    now = now or time.time()
    d = cg.get(f"/coins/{coin_id}/tickers", ttl=0, order="volume_desc", depth="true")
    cand = []
    for t in d.get("tickers", []):
        s = t.get("bid_ask_spread_percentage")
        usd = (t.get("converted_last") or {}).get("usd")
        vol = (t.get("converted_volume") or {}).get("usd") or 0
        # CoinGecko's trust_score comes back null, so: USD-quoted, live, sane spread, real volume
        if (t.get("target") in USD_TARGETS and not t.get("is_stale") and not t.get("is_anomaly") and usd
                and s is not None and 0 < s <= MAX_SPREAD_PCT and vol >= MIN_VOLUME_USD):
            cand.append((t, s, usd, vol))
    if cand:  # drop prints far from the cross-venue median (stale or mispriced books)
        med = float(pd.Series([c[2] for c in cand]).median())
        cand = [c for c in cand if abs(c[2] / med - 1) <= MAX_DEV_FROM_MEDIAN]
    ex = {}
    for t, s, usd, vol in cand:
        name = t["market"]["name"]
        if name in ex and ex[name]["vol_usd"] >= vol:  # keep each exchange's most liquid USD pair
            continue
        ex[name] = {"bid": usd * (1 - s / 200), "ask": usd * (1 + s / 200), "last": usd, "spread_pct": s, "vol_usd": vol,
                    "fetch_age_s": now - pd.Timestamp(t["last_fetch_at"]).timestamp() if t.get("last_fetch_at") else None,
                    "depth_up_2pct_usd": t.get("cost_to_move_up_usd"), "depth_down_2pct_usd": t.get("cost_to_move_down_usd")}
    return {"t": now, "exchanges": ex}


def record_cex(sample: dict, coin_id: str, store: Path = QUOTES_DIR / "cex") -> list[dict]:
    store.mkdir(parents=True, exist_ok=True)
    path = store / f"{coin_id}.jsonl"
    lines = path.read_text().splitlines() if path.exists() else []
    samples = [json.loads(x) for x in lines if x.strip()] + [sample]
    samples = [s for s in samples if s["t"] >= sample["t"] - WINDOW_S]
    path.write_text("".join(json.dumps(s, separators=(",", ":")) + "\n" for s in samples))
    return samples


def cex_bands(samples: list[dict], top: int = 8) -> dict:
    if not samples:
        return {}
    best_bid, best_ask = [], []
    per: dict[str, dict] = {}
    for s in samples:
        ex = dict(sorted(s["exchanges"].items(), key=lambda kv: -kv[1]["vol_usd"])[:CONSOLIDATED_VENUES])
        if ex:
            b = max(ex.items(), key=lambda kv: kv[1]["bid"])
            a = min(ex.items(), key=lambda kv: kv[1]["ask"])
            best_bid.append((s["t"], b[1]["bid"], b[0]))
            best_ask.append((s["t"], a[1]["ask"], a[0]))
        for name, q in s["exchanges"].items():
            p = per.setdefault(name, {"bids": [], "asks": [], "vol_usd": 0.0})
            p["bids"].append(q["bid"])
            p["asks"].append(q["ask"])
            p["vol_usd"] = q["vol_usd"]
    def mm(xs):
        if not xs:
            return None
        hi, lo = max(xs, key=lambda x: x[1]), min(xs, key=lambda x: x[1])
        return {"max": hi[1], "max_t": hi[0], "max_venue": hi[2], "min": lo[1], "min_t": lo[0], "min_venue": lo[2],
                "last": xs[-1][1], "last_venue": xs[-1][2]}
    last = samples[-1]["exchanges"]
    venues = sorted(per.items(), key=lambda kv: -kv[1]["vol_usd"])[:top]
    return {
        "best_bid": mm(best_bid), "best_ask": mm(best_ask),
        # best ask - best bid now, in bps of the bid; negative = crossed (estimation noise or a real cross-venue arb)
        "consolidated_spread_bps": (best_ask[-1][1] / best_bid[-1][1] - 1) * 1e4 if best_bid and best_ask else None,
        "exchanges": [{"name": n, "bid_max": max(p["bids"]), "bid_min": min(p["bids"]), "ask_max": max(p["asks"]),
                       "ask_min": min(p["asks"]), "bid": last.get(n, {}).get("bid"), "ask": last.get(n, {}).get("ask"),
                       "spread_pct": last.get(n, {}).get("spread_pct"), "vol_usd": p["vol_usd"], "n": len(p["bids"])}
                      for n, p in venues],
        "samples": len(samples), "covers_hours": round((samples[-1]["t"] - samples[0]["t"]) / 3600, 2),
        "source": "CoinGecko /coins/{id}/tickers, sampled; bid/ask = last ∓ half the reported spread",
    }


# ---- one round for the published pools --------------------------------------------------------
def run_round(cg: CoinGecko, pools: list[dict], coin_ids: dict[str, str], now: float | None = None,
              cex: bool = True, archive: Path | None = None) -> dict:
    """pools: snapshot records (pool, symbol, base_mint); coin_ids: base_mint -> CoinGecko coin id.
    cex=False: DEX only (no ticker sampling); archive: also append every new trade to daily files."""
    now = now or time.time()
    out, done_coins = {}, {}
    for p in pools:
        try:
            trades, complete = update_tape(cg, p["pool"], p["base_mint"], now, archive=archive)
            rec = {"symbol": p["symbol"], "dex": dex_bands(trades, complete, now)}
        except Exception as e:
            rec = {"symbol": p["symbol"], "dex": {"error": str(e)[:200]}}
        cid = coin_ids.get(p["base_mint"]) if cex else None
        if cid:
            if cid not in done_coins:
                try:
                    done_coins[cid] = cex_bands(record_cex(cex_sample(cg, cid, now), cid))
                except Exception as e:
                    done_coins[cid] = {"error": str(e)[:200]}
            rec["coin_id"] = cid
            rec["cex"] = done_coins[cid]
        out[p["pool"]] = rec
    return {"generated_at": int(now), "window_hours": 24, "pools": out}
