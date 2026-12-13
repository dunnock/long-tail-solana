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

from . import amm, calibrate, history, risk, universe
from .cg import CoinGecko
from .vol import HORIZONS, MODELS, annualise, bar_variances, forecasts, latest, realised

DEFAULT_OUT = Path(__file__).resolve().parents[2] / "app" / "public" / "data"
MIN_HOURS_CALIB = 24 * 60  # pools with at least 60 days of bars enter the calibration panel


def _num(x):
    if x is None:
        return None
    if isinstance(x, (float, np.floating)):
        return None if not math.isfinite(x) else float(f"{float(x):.6g}")
    return x


def _clean(o):
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (bool, np.bool_)):
        return bool(o)
    return _num(o)


def write(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(_clean(obj), separators=(",", ":")))


def pool_record(p: dict, df: pd.DataFrame, info: dict | None, calib: dict, size_usd: float) -> tuple[dict, dict]:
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
    })
    detail = {**rec, "series": [{"t": int(t.timestamp()), **{k: _num(v) for k, v in row.items()}}
                                for t, row in series.iterrows()]}
    return rec, detail


def main(argv=None):
    ap = argparse.ArgumentParser(prog="longtail")
    ap.add_argument("cmd", choices=["run", "calibrate"])
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--pages", type=int, default=15, help="megafilter pages (20 pools each)")
    ap.add_argument("--max-pools", type=int, default=150)
    ap.add_argument("--history-pages", type=int, default=8, help="1000-hour OHLCV pages per pool")
    ap.add_argument("--size-usd", type=float, default=10_000)
    a = ap.parse_args(argv)
    cg = CoinGecko()
    t0 = time.time()

    upath = history.BARS_DIR.parent / "universe.json"
    if a.cmd == "run" or not upath.exists():
        pools = universe.build(cg, pages=a.pages)[: a.max_pools]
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
    bad = {p["address"] for p in pools
           if any(risk.pool_flags(p, None, None)["flags"].get(k) for k in ("phantom_reserve", "wash_volume"))}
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
        rec, detail = pool_record(p, df, info, calib, a.size_usd)
        recs.append(rec)
        phantom = rec["flags"].get("phantom_reserve") or rec["flags"].get("wash_volume")
        if not phantom or flagged_details < 20:  # keep the site small: charts for real pools + a few examples
            flagged_details += bool(phantom)
            write(pools_dir / f"{p['address']}.json", detail)
    write(a.out / "snapshot.json", {"generated_at": int(time.time()), "pools": recs,
                                    "flag_bits": risk.FLAG_BITS,
                                    "attribution": "Data: CoinGecko API (GeckoTerminal onchain data)"})
    print(f"snapshot: {len(recs)} pools, {cg.calls} API calls, {time.time() - t0:.0f}s -> {a.out}")


if __name__ == "__main__":
    main()
