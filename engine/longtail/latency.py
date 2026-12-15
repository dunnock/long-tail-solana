"""How far behind real time is CoinGecko's API, for CEX and for Solana DEX data?

`sample` polls in rounds (target `interval` seconds apart) and appends one JSON line per round:
  - CEX: CoinGecko /coins/{id}/tickers (Binance tickers only) and /simple/price, next to Binance's
    own bookTicker fetched in the same round (the real-time reference).
  - DEX: CoinGecko /onchain/.../pools/{pool}/trades (newest page) next to the pool's newest
    signatures from a Solana mainnet RPC (getSignaturesForAddress: the onchain truth).
`analyse` turns the log into lag statistics:
  - CEX staleness: request time - last_fetch_at / last_traded_at / simple-price last_updated_at.
  - CEX price lag: the delay d that best aligns CoinGecko's Binance `last` with Binance 1-second
    klines (argmin over d of the mean |log CG - log close(t - d)|); "identified" only if the best
    delay cuts the error by 30% vs d = 0 (a flat curve means no measurable lag).
  - DEX lag, interval-censored per swap: upper bound = first poll whose CoinGecko trades show the
    tx minus its block time; lower bound = the last earlier poll (after the block) that did not.
"""
from __future__ import annotations

import json
import time
from email.utils import parsedate_to_datetime
from pathlib import Path

import numpy as np
import pandas as pd
import requests

from .cg import CoinGecko

BINANCE = "https://api.binance.com/api/v3"
SOLANA_RPC = "https://api.mainnet-beta.solana.com"

# (symbol, CoinGecko coin id, Binance symbol, a liquid Solana pool from the snapshot)
ASSETS = [
    ("SOL", "solana", "SOLUSDT", "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE"),
    ("PUMP", "pump-fun", "PUMPUSDT", "2uF4Xh61rDwxnG9woyxsVQP7zuA6kLFpb3NvnRQeoiSd"),
    ("BOME", "book-of-meme", "BOMEUSDT", "DSUvc5qf5LJHHV5e2tD184ixotSnCnwj7i4jJa4Xsrmt"),
    ("RAY", "raydium", "RAYUSDT", "6UmmUiYoBjSrhakAobJw8BvkmJtDVxaeBtbt7rxWo1mg"),
    ("WIF", "dogwifcoin", "WIFUSDT", "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx"),
]


def _ts(s: str | None) -> float | None:
    return pd.Timestamp(s).timestamp() if s else None


def _cg_raw(cg: CoinGecko, path: str, **params) -> tuple[dict, dict]:
    """Uncached GET with timing and the cache headers."""
    t0 = time.time()
    r = cg.session.get(cg.base + path, params=params, headers={cg.header: cg.key}, timeout=30)
    t1 = time.time()
    cg.calls += 1
    r.raise_for_status()
    meta = {"t0": t0, "t1": t1, "date": parsedate_to_datetime(r.headers["date"]).timestamp() if "date" in r.headers else None,
            "cf": r.headers.get("cf-cache-status"), "age": r.headers.get("age"), "cc": r.headers.get("cache-control")}
    return r.json(), meta


def _rpc(session: requests.Session, method: str, params: list) -> dict:
    r = session.post(SOLANA_RPC, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, timeout=30)
    r.raise_for_status()
    return r.json()["result"]


def sample_round(cg: CoinGecko, http: requests.Session) -> dict:
    out: dict = {"t": time.time(), "cex": {}, "dex": {}}
    syms = json.dumps([a[2] for a in ASSETS], separators=(",", ":"))
    t0 = time.time()
    book = {b["symbol"]: b for b in http.get(f"{BINANCE}/ticker/bookTicker", params={"symbols": syms}, timeout=15).json()}
    t_book = (t0 + time.time()) / 2
    sp, sp_meta = _cg_raw(cg, "/simple/price", ids=",".join(a[1] for a in ASSETS), vs_currencies="usd",
                          include_last_updated_at="true", precision="full")
    for sym, cid, bsym, pool in ASSETS:
        rec: dict = {"binance": {"t": t_book, "bid": float(book[bsym]["bidPrice"]), "ask": float(book[bsym]["askPrice"])},
                     "simple": {"meta": sp_meta, "price": sp.get(cid, {}).get("usd"), "updated": sp.get(cid, {}).get("last_updated_at")}}
        try:
            tk, meta = _cg_raw(cg, f"/coins/{cid}/tickers", exchange_ids="binance")
            t = next((x for x in tk["tickers"] if x["target"] == "USDT" and x["base"].upper() == sym), None)
            if t:
                rec["cg_binance"] = {"meta": meta, "last": t["last"], "spread_pct": t.get("bid_ask_spread_percentage"),
                                     "last_traded_at": _ts(t.get("last_traded_at")), "last_fetch_at": _ts(t.get("last_fetch_at")),
                                     "timestamp": _ts(t.get("timestamp"))}
        except Exception as e:  # keep sampling through transient errors
            rec["error"] = str(e)[:200]
        out["cex"][sym] = rec
        try:
            tr, meta = _cg_raw(cg, f"/onchain/networks/solana/pools/{pool}/trades")
            sigs = _rpc(http, "getSignaturesForAddress", [pool, {"limit": 40, "commitment": "confirmed"}])
            out["dex"][sym] = {
                "cg_meta": meta,
                "cg": [[d["attributes"]["tx_hash"], _ts(d["attributes"]["block_timestamp"])] for d in tr["data"][:120]],
                "chain": [[s["signature"], s["blockTime"]] for s in sigs if s.get("err") is None and s.get("blockTime")],
                "chain_t": time.time(),
            }
        except Exception as e:
            out["dex"][sym] = {"error": str(e)[:200]}
    return out


def sample(path: Path, minutes: float, interval: float = 10.0) -> None:
    cg, http = CoinGecko(), requests.Session()
    path.parent.mkdir(parents=True, exist_ok=True)
    end = time.time() + minutes * 60
    with path.open("a") as f:
        while time.time() < end:
            t = time.time()
            try:
                f.write(json.dumps(sample_round(cg, http)) + "\n")
                f.flush()
            except Exception as e:
                print("round failed:", str(e)[:200])
            time.sleep(max(0.0, interval - (time.time() - t)))
    print(f"done: {cg.calls} CoinGecko calls -> {path}")


def _klines_1s(http: requests.Session, symbol: str, start: float, end: float) -> pd.Series:
    rows, t = [], int(start * 1000)
    while t < end * 1000:
        k = http.get(f"{BINANCE}/klines", params={"symbol": symbol, "interval": "1s", "startTime": t, "limit": 1000}, timeout=30).json()
        if not k:
            break
        rows += k
        t = k[-1][0] + 1000
    s = pd.Series({r[0] / 1000: float(r[4]) for r in rows}).sort_index()
    full = np.arange(int(s.index.min()), int(s.index.max()) + 1)
    return s.reindex(full).ffill()  # seconds without trades keep the last close


def _q(x) -> dict:
    a = np.asarray([v for v in x if v is not None and np.isfinite(v)], dtype=float)
    if not len(a):
        return {"n": 0}
    return {"n": int(len(a)), "median": float(np.median(a)), "p10": float(np.percentile(a, 10)),
            "p90": float(np.percentile(a, 90)), "max": float(a.max())}


def best_lag(times, prices, closes: pd.Series, max_lag: int = 600) -> dict:
    """The delay d (s) at which CoinGecko's price best matches the exchange's 1s close at t - d."""
    t = np.asarray(times, dtype=float)
    lp = np.log(np.asarray(prices, dtype=float))
    idx = closes.index.to_numpy()
    lc = np.log(closes.to_numpy())
    errs = []
    for d in range(0, max_lag + 1):
        # the last 1s bar that CLOSED by t - d (a bar opened at s closes at s + 1): no look-ahead
        j = np.searchsorted(idx, t - d - 1, side="right") - 1
        ok = j >= 0
        errs.append(np.mean(np.abs(lp[ok] - lc[j[ok]])) * 1e4 if ok.any() else np.inf)
    errs = np.asarray(errs)
    d = int(np.argmin(errs))
    return {"lag_s": d, "err_bps_at_lag": float(errs[d]), "err_bps_at_0": float(errs[0]),
            "identified": bool(errs[d] < 0.7 * errs[0]),
            "curve": [[int(i), float(errs[i])] for i in range(0, max_lag + 1, 5)]}


def dex_lags(polls: list[tuple], chain: dict[str, float], start: float, end: float) -> dict:
    """Interval-censored lag of each onchain tx until CoinGecko lists it (see module doc)."""
    upper, lower, missing = [], [], 0
    for h, bt in chain.items():
        if bt <= start:
            continue  # already listed before sampling began
        first = next((i for i, p in enumerate(polls) if h in p[1]), None)
        if first is None:
            if bt < end - 300:
                missing += 1
            continue
        upper.append(polls[first][0] - bt)
        before = [p[0] for p in polls[:first] if p[0] > bt and (len(p) < 3 or p[2])]
        lower.append(max(before) - bt if before else 0.0)
    return {"lag_s": _q(upper), "lag_lower_s": _q(lower), "never_in_cg_within_5min": missing,
            "onchain_txs": sum(1 for bt in chain.values() if bt > start)}


def analyse(path: Path, interval: float = 10.0) -> dict:
    """interval: the configured polling interval, used only if the log has a single round."""
    rounds = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    http = requests.Session()
    t_start, t_end = rounds[0]["t"] - 700, rounds[-1]["t"] + 5
    gaps = np.diff([r["t"] for r in rounds])
    out: dict = {"rounds": len(rounds), "start": rounds[0]["t"], "end": rounds[-1]["t"],
                 "interval_s": round(float(np.median(gaps)), 1) if len(gaps) else interval, "cex": {}, "dex": {}}
    for sym, cid, bsym, pool in ASSETS:
        rs = [r["cex"].get(sym, {}) for r in rounds]
        tk = [r["cg_binance"] for r in rs if "cg_binance" in r]
        mid_t = [(x["meta"]["t0"] + x["meta"]["t1"]) / 2 for x in tk]
        mid = lambda r: (r["binance"]["bid"] + r["binance"]["ask"]) / 2  # noqa: E731
        res: dict = {
            "ticker_fetch_age_s": _q([t - x["last_fetch_at"] for t, x in zip(mid_t, tk) if x["last_fetch_at"]]),
            "ticker_trade_age_s": _q([t - x["last_traded_at"] for t, x in zip(mid_t, tk) if x["last_traded_at"]]),
            "simple_price_age_s": _q([(r["simple"]["meta"]["t0"] + r["simple"]["meta"]["t1"]) / 2 - r["simple"]["updated"]
                                      for r in rs if r.get("simple", {}).get("updated")]),
            "ticker_vs_live_mid_bps": _q([abs(np.log(r["cg_binance"]["last"] / mid(r))) * 1e4 for r in rs if "cg_binance" in r]),
            "simple_vs_live_mid_bps": _q([abs(np.log(r["simple"]["price"] / mid(r))) * 1e4 for r in rs if r.get("simple", {}).get("price")]),
            "binance_spread_bps": _q([(r["binance"]["ask"] / r["binance"]["bid"] - 1) * 1e4 for r in rs if "binance" in r]),
            "cdn_cache_hits": sum(1 for x in tk if (x["meta"].get("cf") or "").upper() == "HIT"),
            "ticker_requests": len(tk),
        }
        try:
            closes = _klines_1s(http, bsym, t_start, t_end)
            res["ticker_price_lag"] = best_lag(mid_t, [x["last"] for x in tk], closes)
            sp = [r for r in rs if r.get("simple", {}).get("price")]
            res["simple_price_lag"] = best_lag([(r["simple"]["meta"]["t0"] + r["simple"]["meta"]["t1"]) / 2 for r in sp],
                                               [r["simple"]["price"] for r in sp], closes)
        except Exception as e:
            res["lag_error"] = str(e)[:200]
        out["cex"][sym] = res

        polls: list[tuple] = []
        chain: dict[str, float] = {}
        newest_age = []
        for r in rounds:
            d = r["dex"].get(sym, {})
            if "cg" not in d:
                continue
            seen_at = (d["cg_meta"]["t0"] + d["cg_meta"]["t1"]) / 2
            # a CDN-cached answer is older than the request: it can't bound the lag from below
            polls.append((seen_at, {h for h, _ in d["cg"]}, (d["cg_meta"].get("cf") or "").upper() != "HIT"))
            for h, bt in d["chain"]:
                chain.setdefault(h, bt)
            if d["cg"]:
                newest_age.append(seen_at - max(bt for _, bt in d["cg"]))
        out["dex"][sym] = dex_lags(polls, chain, rounds[0]["t"], rounds[-1]["t"]) | {
            "newest_trade_age_s": _q(newest_age),
            "note": "lag_s is an upper bound (first poll showing the swap), lag_lower_s a lower bound; onchain txs "
                    "touching the pool include non-swaps (liquidity, arbitrage legs), which may never appear as trades"}
    return out


def summarise(res: dict) -> list[str]:
    """Plain-language findings for the page and README."""
    med = lambda xs: float(np.median([x for x in xs if x is not None])) if any(x is not None for x in xs) else None  # noqa: E731
    cex, dex = res["cex"], res["dex"]
    fetch = med([c["ticker_fetch_age_s"].get("median") for c in cex.values()])
    lag = med([c["ticker_price_lag"]["lag_s"] for c in cex.values() if c.get("ticker_price_lag", {}).get("identified")])
    sp_age = med([c["simple_price_age_s"].get("median") for c in cex.values()])
    sp_lag = [c["simple_price_lag"]["lag_s"] for c in cex.values() if c.get("simple_price_lag", {}).get("identified")]
    dev = med([c["ticker_vs_live_mid_bps"].get("median") for c in cex.values()])
    lo = med([d["lag_lower_s"].get("median") for d in dex.values() if d["lag_s"].get("n", 0) >= 5])
    hi = med([d["lag_s"].get("median") for d in dex.values() if d["lag_s"].get("n", 0) >= 5])
    n_swaps = sum(d["lag_s"].get("n", 0) for d in dex.values())
    never = sum(d["never_in_cg_within_5min"] for d in dex.values())
    txs = sum(d["onchain_txs"] for d in dex.values())
    out = []
    if fetch is not None:
        out.append(f"CEX tickers: CoinGecko's Binance ticker was last fetched a median {fetch:.0f} s before our request"
                   + (f"; its price matches Binance's own price {lag:.0f} s earlier" if lag is not None else "")
                   + (f", off the live mid by a median {dev:.0f} bp." if dev is not None else "."))
    if sp_age is not None:
        out.append(f"/simple/price says it was updated a median {sp_age:.0f} s ago, but it aggregates the same delayed tickers"
                   + (f": its price best matches Binance {min(sp_lag):.0f}–{max(sp_lag):.0f} s earlier (where a lag is identifiable)."
                      if sp_lag else "."))
    if hi is not None:
        out.append(f"DEX trades: a swap appears in CoinGecko's pool trades between {lo:.0f} s and {hi:.0f} s (median bounds) "
                   f"after its block ({n_swaps} swaps timed). {never} of {txs} onchain transactions on these pools never "
                   f"appeared as trades (non-swap transactions such as oracle reads and liquidity changes are expected there).")
    if fetch is not None and hi is not None:
        out.append(f"For quoting: CoinGecko's CEX prices trail the exchange by ~{(lag or fetch) / 60:.1f} min, fine for bands "
                   f"and sanity checks, too slow to quote against a live book; its DEX trades trail the chain by ≤ {hi:.0f} s.")
    return out
