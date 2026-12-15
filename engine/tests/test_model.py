"""Market-corrected EWMA (mcewma.py) and the BTC/SOL hourly bars (market.py)."""
import math

import numpy as np
import pandas as pd

from longtail import market, mcewma
from longtail.vol import to_frame

START = 1_700_000_000 // 3600 * 3600


def rows_with_sigma(sig: np.ndarray, seed: int, steps: int = 30) -> list[list[float]]:
    rng = np.random.default_rng(seed)
    rows, p = [], 1.0
    for i, s in enumerate(sig):
        path = p * np.exp(np.cumsum(rng.normal(0, s / math.sqrt(steps), steps)))
        rows.append([START + 3600 * i, p, max(p, path.max()), min(p, path.min()), path[-1], 1000.0])
        p = path[-1]
    return rows


def market_frames(n: int):
    """BTC switches between calm and stormy regimes every 100 h; SOL follows BTC."""
    btc_sig = np.where((np.arange(n) // 100) % 2 == 0, 0.004, 0.016)
    return btc_sig, {"btc": to_frame(rows_with_sigma(btc_sig, 1)), "sol": to_frame(rows_with_sigma(1.5 * btc_sig, 2))}


def test_glm_recovers_multiplicative_coefficients_with_offset():
    rng = np.random.default_rng(0)
    n = 50_000
    X = np.column_stack([np.ones(n), rng.normal(size=n)])
    off = rng.normal(-6, 1, size=n)
    beta = np.array([0.3, 0.5])
    y = np.exp(off + X @ beta) * rng.gamma(2.0, 0.5, size=n)  # mean-one noise
    assert np.allclose(mcewma._glm(X, y, off), beta, atol=0.05)


def test_zero_correction_is_the_ewma_and_scale_free():
    n = 600
    _, mk = market_frames(n)
    own = to_frame(rows_with_sigma(np.full(n, 0.01), 3))
    px = mcewma.proxies(own, mk)
    N = 2
    zero = {"N": N, "use_mkt": True, "beta": np.zeros(len(mcewma.names(N, True)))}
    F = mcewma.forecast(px, zero)
    ok = np.isfinite(F) & np.isfinite(px["ewma"].to_numpy())
    ok[: mcewma._first(N)] = False
    np.testing.assert_allclose(F[ok], px["ewma"].to_numpy()[ok])  # all-zero correction = plain EWMA
    some = {**zero, "beta": np.linspace(-0.3, 0.3, len(zero["beta"]))}
    some["beta"][mcewma.names(N, True).index("flat_share_24h")] = 0.0  # the flat-hour share uses an absolute 10 bp line
    big = to_frame([[r[0], r[1] ** 3, r[2] ** 3, r[3] ** 3, r[4] ** 3, r[5]] for r in rows_with_sigma(np.full(n, 0.01), 3)])
    F1, F3 = mcewma.forecast(px, some), mcewma.forecast(mcewma.proxies(big, mk), some)
    unfloored = ok & (px["own"] > mcewma.FLOOR).rolling(N).min().fillna(0).astype(bool).to_numpy()
    assert unfloored.sum() > 300
    # 3x the log moves -> 9x the variance forecast (hours whose own lags sit on the floor excepted)
    np.testing.assert_allclose(F3[unfloored], 9 * F1[unfloored], rtol=1e-9)


def test_forecasts_use_past_data_only():
    n = 900
    btc_sig, mk = market_frames(n)
    own = to_frame(rows_with_sigma(3 * np.r_[btc_sig[0], btc_sig[:-1]], 4))
    px = mcewma.proxies(own, mk)
    m = mcewma.fit([(px, np.arange(len(px)) < 600)], 3, True)
    cut = 700
    px_cut = mcewma.proxies(own.iloc[:cut], {k: v.iloc[:cut] for k, v in mk.items()})
    full, part = mcewma.forecast(px, m), mcewma.forecast(px_cut, m)
    ok = np.isfinite(part)
    assert ok.sum() > 400
    np.testing.assert_allclose(full[: len(part)][ok], part[ok], rtol=1e-9)


def test_run_market_terms_help_when_btc_leads(monkeypatch):
    monkeypatch.setattr(mcewma, "N_GRID", (1, 2))
    n = 1500
    btc_sig, mk = market_frames(n)
    lead = np.r_[btc_sig[0], btc_sig[:-1]]  # the token's vol follows BTC's with a one-hour lag
    frames = {f"pool{i}": to_frame(rows_with_sigma(3 * lead, 10 + i)) for i in range(4)}
    rep, live = mcewma.run(frames, mk)
    hold = rep["horizons"]["1h"]["holdout"]
    assert hold["models"]["mc_ewma"]["qlike"] < hold["models"]["ewma"]["qlike"]
    assert hold["models"]["mc_ewma"]["qlike"] < hold["models"]["own_corr"]["qlike"]
    assert set(hold["dm"]) == set(mcewma.COMPARE) and "p_holm" in hold["dm"]["ewma"]
    assert rep["protocol"]["variants_tried"] == 2 * len(mcewma.SPECS) and live["N"] in (1, 2)
    s = mcewma.latest(frames["pool0"], mk, mcewma.from_json(mcewma.to_json(live)))
    assert 0.001 < s < 0.2


def test_market_fetch_moves_end_stamps_to_bar_start():
    class FakeCG:
        def get(self, path, ttl=None, **q):
            a = int(q["from"]) // 3600 * 3600
            return [[(a + 3600 * (k + 1)) * 1000, 100.0, 101.0, 99.0, 100.5] for k in range(3)]

    start = (1_700_000_000 // market.CHUNK_S) * market.CHUNK_S
    df = market.fetch(FakeCG(), "bitcoin", start, start + 3 * 3600)
    assert df.index[0] == pd.Timestamp(start, unit="s", tz="UTC")  # the candle ending at start+1h
    assert len(df) == 3


def test_sign_test():
    assert mcewma.sign_test(5, 10) == 1.0
    assert mcewma.sign_test(62, 85) < 1e-4
    assert abs(mcewma.sign_test(0, 3) - 0.25) < 1e-12
