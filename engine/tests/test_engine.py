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
