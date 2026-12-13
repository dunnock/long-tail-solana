"""longtail: build the universe, pull history, calibrate, and write the feed snapshot.

  uv run longtail run --out ../app/public/data        # everything
  uv run longtail calibrate --out ../app/public/data  # from cached bars only
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import pandas as pd

from . import amm, calibrate, harx, history, latency, market, news, quotes, risk, universe
from .cg import CoinGecko
from .vol import HORIZONS, MODELS, annualise, bar_variances, forecasts, latest, realised

DEFAULT_OUT = Path(__file__).resolve().parents[2] / "app" / "public" / "data"
MIN_HOURS_CALIB = 24 * 60  # pools with at least 60 days of bars enter the calibration panel
MODEL_PATH = history.BARS_DIR.parent / "harx_model.json"  # live coefficients of the BTC/SOL/news model
MODEL_REFIT_H = 24  # `run` refits the model when its coefficients are older than this
NEWS_SKIP = {"wrapped-solana", "solana", "usd-coin", "tether"}  # always in the news; no coin-specific signal


def _num(x):
    if x is None:
        return None
    if isinstance(x, (float, np.floating)):
        return None if not math.isfinite(x) else float(f"{float(x):.6g}")
    return x


def _is_time_key(k) -> bool:
    return isinstance(k, str) and (k in ("t", "start", "end", "generated_at", "last_updated") or k.endswith("_t"))


def _clean(o):
    if isinstance(o, dict):
        # unix timestamps: whole seconds, never the 6-significant-digit rounding (it would move them by hours)
        # (a value under 1e8 is not a timestamp: e.g. a test statistic stored under "t")
        return {k: (int(round(float(v))) if _is_time_key(k) and isinstance(v, (float, np.floating)) and math.isfinite(v)
                    and abs(v) > 1e8
                    else _clean(v)) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (bool, np.bool_)):
        return bool(o)
    return _num(o)


def _flagged(p: dict) -> bool:
    """Phantom or wash pool: its price/reserve is not a market."""
    return any(risk.pool_flags(p, None, None)["flags"].get(k) for k in ("phantom_reserve", "wash_volume"))


def write(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(_clean(obj), separators=(",", ":")))


def coin_news(cg: CoinGecko, info: dict | None, now: int, since: int | None = None) -> list[int]:
    """Coin-specific news times for a pool's base token: the last ~2 days, or everything since `since`."""
    cid = (info or {}).get("coingecko_coin_id")
    if not cid or cid in NEWS_SKIP:
        return []
    try:
        items = (news.history(cg, cid, since, now, live_ttl=6 * 3600) if since is not None
                 else news.recent(cg, cid, now))
    except Exception as e:
        print(f"  news {cid}: {e}")
        return []
    return news.event_times(items, info.get("name"), info.get("symbol"))


def fit_model(cg: CoinGecko, pools: list[dict], frames: dict, mk: dict, out: Path) -> dict:
    """Fit + evaluate the BTC/SOL/news next-hour model on the calibration panel -> model.json."""
    now = int(time.time())
    since = int(min(df.index[0] for df in frames.values()).timestamp())
    events = {}
    for p in pools:
        if p["address"] in frames:
            try:
                info = cg.token_info(p["base_token_id"].removeprefix("solana_"))
            except Exception:
                info = None
            events[p["address"]] = coin_news(cg, info, now, since)
    report, live = harx.run(frames, mk, events)
    if not live:
        return {}
    report["generated_at"] = now
    report["pools"] = [{"pool": k, "news_events": len(v)} for k, v in events.items()]
    write(out / "model.json", report)
    MODEL_PATH.write_text(json.dumps({"fitted_at": now, "model": harx.to_json(live)}))
    return live


def load_model() -> tuple[dict, int]:
    if not MODEL_PATH.exists():
        return {}, 0
    d = json.loads(MODEL_PATH.read_text())
    return harx.from_json(d["model"]), int(d["fitted_at"])


def pool_record(p: dict, df: pd.DataFrame, info: dict | None, calib: dict, size_usd: float,
                model_sig: dict | None = None, model_1h: pd.Series | None = None) -> tuple[dict, dict]:
    sig = latest(df)
    h24 = calib.get("horizons", {}).get("24h", {})
    model = h24.get("picked_model", "ewma")
    k99 = h24.get("k99_design", 2.576)
    picked = {hz: sig[hz].get(calib.get("horizons", {}).get(hz, {}).get("picked_model", model)) for hz in HORIZONS}
    rf = risk.pool_flags(p, info, p.get("age_days"))
    reserve = rf["details"]["reserve_usd"]
    hc = risk.haircut(picked["24h"], k99, reserve, size_usd)
    rec = {
        "pool": p["address"], "name": p["name"], "symbol": p["symbol"], "dex": p.get("dex_id"),
        "base_mint": (p.get("base_token_id") or "").removeprefix("solana_"),
        "quote_symbol": (p.get("quote_token") or {}).get("symbol"),
        "image": (info or {}).get("image_url"), "source": p.get("source"),
        "age_days": p.get("age_days"), "price_usd": float(df["c"].iloc[-1]) if len(df) else None,
        "as_of": str(df.index[-1]) if len(df) else None, "hours_of_history": int(len(df)),
        "sigma": picked, "sigma_annual": {hz: (annualise(v, hz) if v else None) for hz, v in picked.items()},
        "sigma_by_model": sig, "model": {hz: calib.get("horizons", {}).get(hz, {}).get("picked_model", model) for hz in HORIZONS},
        "k99": k99, "haircut": hc, "haircut_size_usd": size_usd,
        "slippage": {str(s): risk.slippage(s, reserve) for s in (1_000, 10_000, 100_000)},
        "tier": risk.tier(picked["24h"], reserve, rf["flags"]),
        "flags": rf["flags"], "flags_mask": risk.flags_mask(rf["flags"]), "risk": rf["details"],
        # BTC/SOL/news model (harx.py): next-hour sigma is its tested output; 24h is the recursion
        "sigma_model": {hz: (model_sig or {}).get(hz) for hz in harx.EVAL_HORIZONS},
        "news_hours_ago": (model_sig or {}).get("news_hours_ago"),
        "model_inputs": {k: (model_sig or {}).get(k) for k in ("btc_1h", "sol_1h")},
    }
    # chart series: last 30 days hourly
    bv = bar_variances(df)
    f24 = forecasts(bv, "24h")[model]
    rv24 = realised(bv, "24h")["rv"]
    tail = df.index[-24 * 30:]
    series = pd.DataFrame({
        "price": df["c"].reindex(tail),
        "sigma24_forecast": np.sqrt(f24.reindex(tail)),
        "sigma24_realised": np.sqrt(rv24.reindex(tail)),
        "volume": df["v"].reindex(tail),
        "sigma1_ewma": np.sqrt(forecasts(bv, "1h")["ewma"].reindex(tail)),
        # past values use the news known now (the last ~2 days), not the news known then
        "sigma1_model": (model_1h.reindex(tail) if model_1h is not None else pd.Series(np.nan, index=tail)),
    })
    detail = {**rec, "series": [{"t": int(t.timestamp()), **{k: _num(v) for k, v in row.items()}}
                                for t, row in series.iterrows()]}
    return rec, detail


def main(argv=None):
    ap = argparse.ArgumentParser(prog="longtail")
    ap.add_argument("cmd", choices=["run", "calibrate", "quotes", "latency"])
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--pages", type=int, default=15, help="megafilter pages (20 pools each)")
    ap.add_argument("--max-pools", type=int, default=150)
    ap.add_argument("--history-pages", type=int, default=8, help="1000-hour OHLCV pages per pool")
    ap.add_argument("--size-usd", type=float, default=10_000)
    ap.add_argument("--minutes", type=float, default=0, help="latency: sample this long first (0 = analyse the log only)")
    ap.add_argument("--log", type=Path, default=history.BARS_DIR.parent / "latency" / "latency.jsonl")
    ap.add_argument("--symbols", default="", help="quotes: only these pools (symbols or pool addresses, comma-separated)")
    ap.add_argument("--no-cex", action="store_true", help="quotes: DEX only, skip CEX ticker sampling")
    ap.add_argument("--archive", type=Path, default=None, help="quotes: append every new DEX trade to <dir>/<date>/<pool>.jsonl")
    ap.add_argument("--quote-pools", type=int, default=25, help="quotes: real pools (tiers A-C) by reserve")
    ap.add_argument("--refit-model", action="store_true", help="refit the BTC/SOL/news model now")
    a = ap.parse_args(argv)
    cg = CoinGecko()
    if a.cmd == "quotes":
        return quotes_cmd(cg, a)
    if a.cmd == "latency":
        return latency_cmd(a)
    t0 = time.time()

    upath = history.BARS_DIR.parent / "universe.json"
    if a.cmd == "run" or not upath.exists():
        found = universe.build(cg, pages=a.pages)
        # real pools first: phantom pools (fake reserves, often the majority of the screen) would otherwise crowd
        # them out of the reserve-sorted cut; flagged pools only fill the remaining slots as examples
        fake = [_flagged(p) for p in found]
        pools = ([p for p, f in zip(found, fake) if not f] + [p for p, f in zip(found, fake) if f])[: a.max_pools]
        write(upath, pools)
    else:
        pools = json.loads(upath.read_text())
    print(f"universe: {len(pools)} pools ({cg.calls} calls)")

    frames = {}
    for i, p in enumerate(pools):
        df = history.load(cg, p["address"], a.history_pages, refresh=(a.cmd == "run"))
        frames[p["address"]] = df
        if i % 10 == 0:
            print(f"  history {i + 1}/{len(pools)} {p['symbol']}: {len(df)} h ({cg.calls} calls)")

    # calibration panel: enough history, and a price that is a real market (no phantom/wash pools)
    bad = {p["address"] for p in pools if _flagged(p)}
    calib_frames = {k: v for k, v in frames.items() if len(v) >= MIN_HOURS_CALIB and k not in bad}
    print(f"calibration panel: {len(calib_frames)} pools ({len(bad)} phantom/wash pools excluded)")
    calib = calibrate.run(calib_frames)
    calib["pools"] = [{"pool": p["address"], "symbol": p["symbol"], "hours": len(frames[p["address"]])}
                      for p in pools if p["address"] in calib_frames]
    calib["excluded_phantom_or_wash"] = len(bad)
    calib["generated_at"] = int(time.time())
    write(a.out / "calibration.json", calib)
    ranges = amm.run(calib_frames, {p["address"]: p["symbol"] for p in pools},
                     model=calib["horizons"]["24h"]["picked_model"])  # the model the feed publishes
    ranges["generated_at"] = calib["generated_at"]
    write(a.out / "amm.json", ranges)
    for hz, r in calib["horizons"].items():
        print(f"  {hz}: pick={r['picked_model']} k99={r['k99_design']:.2f} "
              + " ".join(f"{m}:{r['holdout']['models'][m]['qlike']:.3f}" for m in MODELS))

    # BTC/SOL/news next-hour model: refit daily (or on `calibrate`), applied to every pool each run
    # (a failure here must not stop the snapshot: the main feed does not depend on it)
    model, fitted_at = load_model()
    try:
        mk = market.load(cg, int(min(df.index[0] for df in frames.values() if len(df)).timestamp()) - 200 * 3600)
    except Exception as e:
        print(f"BTC/SOL bars failed, no model forecasts this run: {e}")
        mk, model = None, {}
    attempt = MODEL_PATH.with_suffix(".attempt")
    last_try = attempt.stat().st_mtime if attempt.exists() else 0
    due = not model or time.time() - max(fitted_at, last_try) > MODEL_REFIT_H * 3600
    if mk is not None and (a.cmd == "calibrate" or a.refit_model or due):
        print("fitting the BTC/SOL/news model ...")
        attempt.parent.mkdir(parents=True, exist_ok=True)
        attempt.touch()  # one attempt a day, even when it fails
        try:
            fit_model(cg, pools, calib_frames, mk, a.out)
        except Exception as e:
            print(f"model fit failed, keeping the previous coefficients: {e}")
        model, fitted_at = load_model()
    print(f"model: N={model.get('N')} ({cg.calls} calls)")

    pools_dir = a.out / "pools"
    pools_dir.mkdir(parents=True, exist_ok=True)
    for old in pools_dir.glob("*.json"):  # the directory mirrors the current snapshot only
        old.unlink()
    recs, flagged_details = [], 0
    for p in pools:
        df = frames[p["address"]]
        if len(df) < 24 * 8:
            continue
        try:
            info = cg.token_info(p["base_token_id"].removeprefix("solana_"))
        except Exception as e:
            print(f"  token info {p['symbol']}: {e}")
            info = None
        msig, m1 = None, None
        if model and not _flagged(p):  # the model was fitted and tested on real pools only
            ev = coin_news(cg, info, int(time.time()))
            try:
                msig = harx.latest(df, mk, model, ev)
                m1 = harx.path_1h(df, mk, model, ev)
            except Exception as e:
                print(f"  model {p['symbol']}: {e}")
        rec, detail = pool_record(p, df, info, calib, a.size_usd, msig, m1)
        recs.append(rec)
        phantom = rec["flags"].get("phantom_reserve") or rec["flags"].get("wash_volume")
        if not phantom or flagged_details < 20:  # keep the site small: charts for real pools + a few examples
            flagged_details += bool(phantom)
            write(pools_dir / f"{p['address']}.json", detail)
    write(a.out / "snapshot.json", {"generated_at": int(time.time()), "pools": recs,
                                    "model": {"fitted_at": fitted_at if model else None, "lags": model.get("N")},
                                    "flag_bits": risk.FLAG_BITS,
                                    "attribution": "Data: CoinGecko API (GeckoTerminal onchain data)"})
    print(f"snapshot: {len(recs)} pools, {cg.calls} API calls, {time.time() - t0:.0f}s -> {a.out}")


def latency_cmd(a) -> None:
    """How far CoinGecko lags Binance (CEX) and the Solana chain (DEX) -> latency.json."""
    if a.minutes:
        latency.sample(a.log, a.minutes)
    res = latency.analyse(a.log)
    res["summary"] = latency.summarise(res)
    write(a.log.with_name(a.log.stem + "-analysis.json"), res)  # full version, with the lag-error curves
    for c in res["cex"].values():
        for k in ("ticker_price_lag", "simple_price_lag"):
            c.get(k, {}).pop("curve", None)
    write(a.out / "latency.json", res)
    print("\n".join(res["summary"]))


def quotes_cmd(cg: CoinGecko, a) -> None:
    """24h bid/ask bands (DEX trades + sampled CEX tickers) for the snapshot's real pools -> quotes.json."""
    snap = json.loads((a.out / "snapshot.json").read_text())
    real = [p for p in snap["pools"] if p["tier"] != "D"
            and not p["flags"].get("phantom_reserve") and not p["flags"].get("wash_volume")]
    real = sorted(real, key=lambda p: -(p["risk"].get("reserve_usd") or 0))
    if a.symbols:
        want = {x.strip().lstrip("$").upper() for x in a.symbols.split(",") if x.strip()}
        real = [p for p in real if p["symbol"].lstrip("$").upper() in want or p["pool"].upper() in want]
        # one pool per symbol: the deepest
        real = list({p["symbol"].lstrip("$").upper(): p for p in reversed(real)}.values())[::-1]
    else:
        real = real[: a.quote_pools]
    coin_ids = {}
    for p in ([] if a.no_cex else real):
        try:
            cid = cg.token_info(p["base_mint"]).get("coingecko_coin_id")
        except Exception:
            cid = None
        if cid:
            coin_ids[p["base_mint"]] = quotes.CEX_COIN_ALIASES.get(cid, cid)
    out = quotes.run_round(cg, real, coin_ids, cex=not a.no_cex, archive=a.archive)
    write(a.out / "quotes.json", out)
    full = sum(1 for r in out["pools"].values() if r["dex"].get("complete_24h"))
    print(f"quotes: {len(real)} pools ({full} with a full 24h tape), {len(set(coin_ids.values()))} CEX-listed coins, "
          f"{cg.calls} calls")


if __name__ == "__main__":
    main()
