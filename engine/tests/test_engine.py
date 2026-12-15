import math

import numpy as np
import pandas as pd

from longtail import amm, calibrate, risk
from longtail.vol import bar_variances, forecasts, latest, realised, to_frame


def gbm_rows(n_hours=2000, sigma_h=0.02, steps=60, seed=0, start=1_700_000_000):
    """Hourly OHLC built from minute GBM paths with a known hourly sigma."""
    rng = np.random.default_rng(seed)
    rows, p = [], 1.0
    for i in range(n_hours):
        path = p * np.exp(np.cumsum(rng.normal(0, sigma_h / math.sqrt(steps), steps)))
        o, c = p, path[-1]
        rows.append([start + 3600 * i, o, max(o, path.max()), min(o, path.min()), c, 1000.0])
        p = c
    return rows[::-1]  # API order: newest first


def test_estimators_recover_sigma():
    df = to_frame(gbm_rows())
    sig = latest(df)["24h"]
    target = 0.02 * math.sqrt(24)
    for m in ("ewma", "cc", "park", "gk"):
        # range estimators are biased low on discretely sampled paths; all within 15%
        assert abs(sig[m] / target - 1) < 0.15, (m, sig[m], target)


def test_no_lookahead_forecast_uses_past_only():
    df = to_frame(gbm_rows(n_hours=600))
    bv = bar_variances(df)
    f_full = forecasts(bv, "1h")
    f_cut = forecasts(bv.iloc[:400], "1h")
    pd.testing.assert_frame_equal(f_full.iloc[:400], f_cut)


def test_realised_is_forward_window():
    df = to_frame(gbm_rows(n_hours=100))
    bv = bar_variances(df)
    r = realised(bv, "24h")
    t = bv.index[10]
    assert math.isclose(r.loc[t, "rv"], (bv["r"].iloc[11:35] ** 2).sum())


def test_missing_hours_filled_flat():
    rows = [[7200, 1, 1.1, 0.9, 1.05, 10], [0, 1, 1, 1, 1, 10]]  # hour 3600 missing
    df = to_frame(rows)
    assert len(df) == 3 and df["c"].iloc[1] == 1 and df["v"].iloc[1] == 0


def test_calibration_runs_and_is_calibrated_on_gbm():
    frames = {f"p{i}": to_frame(gbm_rows(n_hours=1500, seed=i)) for i in range(3)}
    out = calibrate.run(frames)
    h = out["horizons"]["24h"]["holdout"]["models"]["ewma"]
    assert 0.8 < h["bias_ratio"] < 1.25
    assert 0.9 < h["hit95"] < 0.99


def test_flags_and_haircut():
    phantom = {"reserve_in_usd": "50000000", "fdv_usd": "50100000", "volume_usd": {"h24": "114900"},
               "transactions": {"h24": {"buys": 9, "sells": 9}}}
    f = risk.pool_flags(phantom, None, 60)["flags"]
    assert f["phantom_reserve"] and not f["wash_volume"]
    assert risk.tier(0.03, 5e7, f) == "D"
    wash = {"reserve_in_usd": "0.5", "fdv_usd": "1000", "volume_usd": {"h24": "2000000"},
            "transactions": {"h24": {"buys": 9000, "sells": 9000}}}
    assert risk.pool_flags(wash, None, 1)["flags"]["wash_volume"]
    info = {"mint_authority": "yes", "freeze_authority": "no", "holders": {"distribution_percentage": {"top_10": "85"}}}
    good = {"reserve_in_usd": "3000000", "fdv_usd": "90000000", "volume_usd": {"h24": "900000"},
            "transactions": {"h24": {"buys": 900, "sells": 900}}}
    rf = risk.pool_flags(good, info, 300)["flags"]
    assert rf["mint_authority"] and rf["concentrated"]
    assert risk.flags_mask(rf) & (1 << risk.FLAG_BITS["mint_authority"])
    assert risk.tier(0.03, 3_000_000, rf) == "D"
    # the same authority on a CoinGecko-listed token (bridge / DAO) is a warning, not a veto
    listed = risk.pool_flags(good, {**info, "coingecko_coin_id": "orca"}, 300)["flags"]
    assert listed["issuer_mint"] and not listed["mint_authority"]
    assert risk.tier(0.03, 3_000_000, listed) == "A"
    # haircut: 99% move + slippage of $10k into $3M CPMM
    hc = risk.haircut(0.05, 3.3, 3_000_000, 10_000)
    assert math.isclose(hc, 1 - math.exp(-0.165) + 10_000 / 1_510_000, rel_tol=1e-9)
    assert risk.haircut(0.05, 3.3, 0, 10_000) == 1.0


def test_dead_pool_does_not_crash():
    for rows in ([], [[0, 0, 0, 0, 0, 1.0]]):
        df = to_frame(rows)
        assert df.empty and isinstance(df.index, pd.DatetimeIndex)
        assert df[df.index < pd.Timestamp("2030-01-01", tz="UTC")].empty


def test_design_rows_do_not_see_holdout():
    frames = {"p": to_frame(gbm_rows(n_hours=1500))}
    for hz, h in (("24h", 24), ("7d", 168)):
        p = calibrate.panel(frames, hz)
        cut = p.loc[p["period"] == "holdout", "t"].min()
        assert (p.loc[p["period"] == "design", "t"] + pd.Timedelta(hours=h) < cut).all()


def test_vol_scaled_range_beats_static_when_vol_switches():
    # alternating calm / wild regimes: a vol-scaled range should stay in range more often than a
    # static range with the same capital efficiency (harmonic-mean width), and beat its placebo
    calm = gbm_rows(n_hours=300, sigma_h=0.005, seed=1)[::-1]
    wild = gbm_rows(n_hours=300, sigma_h=0.03, seed=2)[::-1]
    rows, t, p = [], 1_700_000_000, 1.0
    for block in [calm, wild] * 4:
        for r in block:
            scale = p / block[0][1]
            rows.append([t, r[1] * scale, r[2] * scale, r[3] * scale, r[4] * scale, r[5]])
            t += 3600
        p = rows[-1][4]
    res = amm.simulate(to_frame(rows[::-1]), k=2.0)
    assert res["dynamic"]["in_range"] > res["static_eq"]["in_range"] + 0.02
    assert res["dynamic"]["efficiency"] > res["shuffled"]["efficiency"]
    assert abs(res["static_mean"]["mean_width"] - res["dynamic"]["mean_width"]) < 1e-12


def _cg_trade(tx, t, kind, px, base="BASE", quote="USDC", anomalous=False):
    frm, to = (quote, base) if kind == "buy" else (base, quote)
    return {"attributes": {"tx_hash": tx, "block_timestamp": pd.Timestamp(t, unit="s", tz="UTC").isoformat(), "kind": kind,
                           "from_token_address": frm, "to_token_address": to, "volume_in_usd": "10",
                           "price_from_in_usd": str(1.0 if kind == "buy" else px), "price_to_in_usd": str(px if kind == "buy" else 1.0),
                           "is_anomalous": anomalous}}


class FakeCG:
    """Serves pages of trades newest first, 2 per page, like the cursor-paged CoinGecko endpoint."""
    def __init__(self, trades):
        self.trades = sorted(trades, key=lambda r: r["attributes"]["block_timestamp"], reverse=True)

    def get(self, path, ttl=None, **params):
        i = int(params.get("cursor") or 0)
        page = self.trades[i:i + 2]
        return {"data": page, "meta": {"next_cursor": str(i + 2)} if i + 2 < len(self.trades) else {}}


def test_dex_bands_sides_window_and_incremental_tape(tmp_path):
    from longtail import quotes
    now = 1_800_000_000
    rows = [_cg_trade("old", now - 90_000, "buy", 9.0),           # outside 24h
            _cg_trade("a", now - 80_000, "buy", 1.10), _cg_trade("b", now - 50_000, "sell", 0.95),
            _cg_trade("c", now - 20_000, "buy", 1.30), _cg_trade("d", now - 10_000, "sell", 1.05),
            _cg_trade("x", now - 5_000, "buy", 50.0, anomalous=True)]
    trades, complete = quotes.update_tape(FakeCG(rows), "P", "BASE", now=now, store=tmp_path)
    assert complete and [t["tx"] for t in trades] == ["a", "b", "c", "d"]
    b = quotes.dex_bands(trades, complete, now)
    assert (b["ask"]["max"], b["ask"]["min"], b["ask"]["last"]) == (1.30, 1.10, 1.30)
    assert (b["bid"]["max"], b["bid"]["min"], b["bid"]["last"]) == (1.05, 0.95, 1.05)
    # next round: one new trade; fetching stops at the first known tx and keeps coverage
    rows.append(_cg_trade("e", now + 100, "sell", 0.90))
    trades2, complete2 = quotes.update_tape(FakeCG(rows), "P", "BASE", now=now + 200, store=tmp_path)
    assert complete2 and [t["tx"] for t in trades2][-1] == "e" and quotes.dex_bands(trades2, True, now + 200)["bid"]["min"] == 0.90


def test_cex_bands_from_samples():
    from longtail import quotes
    def s(t, a_last, b_last):
        return {"t": t, "exchanges": {
            "A": {"bid": a_last * 0.999, "ask": a_last * 1.001, "last": a_last, "spread_pct": 0.2, "vol_usd": 9e6},
            "B": {"bid": b_last * 0.998, "ask": b_last * 1.002, "last": b_last, "spread_pct": 0.4, "vol_usd": 1e6}}}
    b = quotes.cex_bands([s(0, 10.0, 10.1), s(300, 11.0, 10.9), s(600, 9.0, 9.2)])
    assert b["samples"] == 3 and b["best_bid"]["max"] == 11.0 * 0.999 and b["best_bid"]["max_venue"] == "A"
    assert b["best_ask"]["min"] == 9.0 * 1.001 and b["exchanges"][0]["name"] == "A"
    assert b["exchanges"][1]["bid_min"] == 9.2 * 0.998


def test_dex_lag_bounds_are_interval_censored():
    from longtail.latency import dex_lags
    # polls at 100, 110, 120; tx "a" mined at 103 first listed at 120 -> lag in [110-103, 120-103]
    polls = [(100.0, set()), (110.0, set()), (120.0, {"a", "b"})]
    chain = {"a": 103.0, "b": 115.0, "old": 90.0, "never": 101.0}
    r = dex_lags(polls, chain, start=100.0, end=500.0)
    assert r["lag_s"]["n"] == 2 and r["lag_lower_s"]["n"] == 2
    assert sorted([r["lag_s"]["max"], r["lag_s"]["median"] * 2 - r["lag_s"]["max"]]) == [5.0, 17.0]
    assert r["lag_lower_s"]["max"] == 7.0  # b had no empty poll after its block, so its lower bound is 0
    assert r["never_in_cg_within_5min"] == 1 and r["onchain_txs"] == 3


def test_tape_picks_up_late_listed_trades_and_survives_empty_page(tmp_path):
    from longtail import quotes
    now = 1_800_000_000
    rows = [_cg_trade(f"t{i}", now - 3_000 + 100 * i, "buy", 1.0 + i / 100) for i in range(10)]
    quotes.update_tape(FakeCG(rows), "P", "BASE", now=now, store=tmp_path)
    # a swap mined 30 s before the newest known trade is listed only now: it sorts below known trades
    rows += [_cg_trade("late", now - 2_100 - 30, "sell", 0.5), _cg_trade("new", now + 50, "buy", 2.0)]
    trades, _ = quotes.update_tape(FakeCG(rows), "P", "BASE", now=now + 60, store=tmp_path)
    txs = [t["tx"] for t in trades]
    assert "late" in txs and "new" in txs and len(txs) == len(set(txs)) == 12

    class Empty:
        def get(self, *a, **k):
            return {"data": [], "meta": {}}
    kept, _ = quotes.update_tape(Empty(), "P", "BASE", now=now + 70, store=tmp_path)
    assert len(kept) == 12  # a transient empty answer must not wipe the tape


def test_written_timestamps_keep_their_seconds(tmp_path):
    import json
    from longtail.cli import write
    write(tmp_path / "x.json", {"t": 1797181234.56, "max_t": 1797181999.4, "price": 0.0023964238224})
    d = json.loads((tmp_path / "x.json").read_text())
    assert d == {"t": 1797181235, "max_t": 1797181999, "price": 0.00239642}


def test_archive_writes_each_trade_once_with_anomalous_flag(tmp_path):
    import json
    from longtail import quotes
    now = 1_800_000_000
    rows = [_cg_trade("a", now - 500, "buy", 1.1), _cg_trade("x", now - 400, "sell", 9.0, anomalous=True),
            _cg_trade("b", now - 300, "sell", 1.0)]
    arch, store = tmp_path / "arch", tmp_path / "tape"
    quotes.update_tape(FakeCG(rows), "P", "BASE", now=now, store=store, archive=arch)
    rows.append(_cg_trade("c", now + 10, "buy", 1.2))
    quotes.update_tape(FakeCG(rows), "P", "BASE", now=now + 20, store=store, archive=arch)
    recs = [json.loads(x) for f in sorted(arch.glob("*/P.jsonl")) for x in f.read_text().splitlines()]
    assert sorted(r["tx"] for r in recs) == ["a", "b", "c", "x"]  # each once, across rounds
    x = next(r for r in recs if r["tx"] == "x")
    assert x["anomalous"] and x["side"] == "bid" and x["px_usd"] == 9.0
