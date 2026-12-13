"""BTC/SOL/news next-hour model (harx.py), market bars (market.py) and news times (news.py)."""
import math

import numpy as np
import pandas as pd

from longtail import harx, market, news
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


def test_glm_recovers_multiplicative_coefficients():
    rng = np.random.default_rng(0)
    n = 50_000
    X = np.column_stack([np.ones(n), rng.normal(size=n), rng.uniform(size=n)])
    beta = np.array([-6.0, 0.5, 1.0])
    y = np.exp(X @ beta) * rng.gamma(2.0, 0.5, size=n)  # mean-one noise
    b = harx._glm(X, y)
    assert np.allclose(b, beta, atol=0.05), b


def test_hours_since_news_counts_only_news_known_at_the_close():
    idx = pd.date_range(pd.Timestamp(START, unit="s", tz="UTC"), periods=3, freq="h")
    close0 = START + 3600
    hs = harx.hours_since_news(idx, [close0])  # posted exactly at the close of bar 0
    assert hs[0] == 0 and hs[1] == 1 and hs[2] == 2
    hs = harx.hours_since_news(idx, [close0 + 1])  # one second later: unknown at bar 0's close
    assert np.isinf(hs[0]) and hs[1] < 1
    assert np.isinf(harx.hours_since_news(idx, [])).all()


def test_recursion_is_scale_free_and_sums_the_steps():
    n = 400
    idx = pd.date_range(pd.Timestamp(START, unit="s", tz="UTC"), periods=n, freq="h")
    px = pd.DataFrame({"own": 1e-4, "btc": 2e-5, "sol": 3e-5}, index=idx)
    N = 2
    model = {"N": N, "spec": (True, False), "scale": {"1h": 1.0, "24h": 1.0}, "eqs": {}}
    for eq in ("own", "btc", "sol"):
        model["eqs"][eq] = np.r_[0.0, np.full(len(harx.names(N, (True, False), eq)) - 1, 0.3)]
    G = harx.recursive(harx.Series(px), model, 24)
    ok = np.isfinite(G)
    assert ok.sum() > 200 and np.allclose(G[ok], 24 * 1e-4)  # flat history: every step predicts the 7-day mean
    G10 = harx.recursive(harx.Series(px.assign(own=1e-3)), model, 24)
    assert np.allclose(G10[ok], 10 * G[ok])  # 10x the own variance -> 10x the forecast


def test_a_missing_hour_voids_only_its_windows():
    idx = pd.date_range(pd.Timestamp(START, unit="s", tz="UTC"), periods=600, freq="h")
    px = pd.DataFrame({"own": 1e-4, "btc": 2e-5, "sol": 3e-5}, index=idx)
    px.iloc[100, 1] = np.nan
    model = {"N": 1, "spec": (True, False), "scale": {"1h": 1.0, "24h": 1.0},
             "eqs": {eq: np.zeros(len(harx.names(1, (True, False), eq))) for eq in ("own", "btc", "sol")}}
    F = harx.forecast(harx.Series(px), model, "1h")
    assert np.isnan(F[150]) and np.isfinite(F[100 + 168 + 1:]).all()


def test_model_forecasts_use_past_data_only():
    n = 900
    btc_sig, mk = market_frames(n)
    own = to_frame(rows_with_sigma(3 * np.r_[btc_sig[0], btc_sig[:-1]], 4))
    ev = [START + 3600 * 300 + 17]
    s = harx.Series(harx.proxies(own, mk), events=ev)
    N = 3
    m = harx.fit([(s, np.arange(s.T) < 600)], (harx.Series(pd.DataFrame(
        {k: harx.bar_variances(mk[k])["gk"].clip(lower=harx.FLOOR) for k in ("btc", "sol")}), ("btc", "sol")),
        np.arange(n - 1) < 600), N, (True, True))
    m["scale"] = {"1h": 1.0, "24h": 1.0}
    cut = 700
    mk_cut = {k: v.iloc[:cut] for k, v in mk.items()}
    s_cut = harx.Series(harx.proxies(own.iloc[:cut], mk_cut), events=ev)
    for hz in ("1h", "24h"):
        full, part = harx.forecast(s, m, hz), harx.forecast(s_cut, m, hz)
        ok = np.isfinite(part)
        assert ok.sum() > 400
        np.testing.assert_allclose(full[: len(part)][ok], part[ok], rtol=1e-9)


def test_run_market_terms_help_when_btc_leads_and_report_is_complete(monkeypatch):
    monkeypatch.setattr(harx, "N_GRID", (1, 2))
    n = 1500
    btc_sig, mk = market_frames(n)
    lead = np.r_[btc_sig[0], btc_sig[:-1]]  # the token's vol follows BTC's with a one-hour lag
    frames = {f"pool{i}": to_frame(rows_with_sigma(3 * lead, 10 + i)) for i in range(4)}
    events = {"pool0": [START + 3600 * h for h in range(50, n, 97)]}
    rep, live = harx.run(frames, mk, events)
    hold = rep["horizons"]["1h"]["holdout"]
    assert hold["models"]["harx"]["qlike"] < hold["models"]["own_only"]["qlike"]
    assert hold["models"]["harx"]["qlike"] < hold["models"]["cc"]["qlike"]
    assert set(hold["dm"]) == set(harx.COMPARE) and "p_holm" in hold["dm"]["ewma"]
    assert rep["protocol"]["variants_tried"] == 2 * len(harx.SPECS) and rep["n_pools_with_news"] == 1
    assert live["N"] in (1, 2) and live["scale"]["1h"] == 1.0
    sig = harx.latest(frames["pool0"], mk, harx.from_json(harx.to_json(live)), events["pool0"])
    assert 0.001 < sig["1h"] < 0.2 and 0.005 < sig["24h"] < 1.0


def test_market_fetch_moves_end_stamps_to_bar_start():
    class FakeCG:
        def get(self, path, ttl=None, **q):
            a = int(q["from"]) // 3600 * 3600
            return [[(a + 3600 * (k + 1)) * 1000, 100.0, 101.0, 99.0, 100.5] for k in range(3)]

    start = (1_700_000_000 // market.CHUNK_S) * market.CHUNK_S
    df = market.fetch(FakeCG(), "bitcoin", start, start + 3 * 3600)
    assert df.index[0] == pd.Timestamp(start, unit="s", tz="UTC")  # the candle ending at start+1h
    assert len(df) == 3


def test_news_classifier_keeps_coin_specific_titles():
    items = [
        {"title": "Raydium launches new launchpad", "posted_at": "2026-12-01T10:00:00Z", "related_coin_ids": ["raydium"]},
        {"title": "RAY rallies 12% after listing", "posted_at": "2026-12-01T11:00:00Z", "related_coin_ids": ["raydium"]},
        {"title": "Top 10 altcoins this week: Raydium, Jupiter", "posted_at": "2026-12-01T12:00:00Z",
         "related_coin_ids": ["raydium"]},
        {"title": "Solana DEX volumes climb", "posted_at": "2026-12-01T13:00:00Z", "related_coin_ids": ["raydium"]},
        {"title": "Raydium launches new launchpad", "posted_at": "2026-12-01T14:00:00Z", "related_coin_ids": ["raydium"]},
    ]
    t = news.event_times(items, "Raydium", "RAY")
    assert len(t) == 2 and t[0] < t[1]
    assert news.alias_rx("Act I", "ACT").search("ACT is a common word") is None


def test_sign_test():
    assert harx.sign_test(5, 10) == 1.0
    assert harx.sign_test(62, 85) < 1e-4
    assert abs(harx.sign_test(0, 3) - 0.25) < 1e-12
