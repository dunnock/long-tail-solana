import numpy as np

from longtail import mm


def test_pnl_fills_and_adverse_selection():
    c0 = np.array([100.0, 100.0, 100.0, 100.0])
    hi = np.array([100.5, 102.0, 102.0, 100.5])
    lo = np.array([99.5, 99.5, 98.0, 95.0])
    c1 = np.array([100.0, 100.0, 100.0, 95.0])
    s = np.full(4, 0.01)
    v, f = mm.pnl(c0, hi, lo, c1, s, cost=0.0)
    assert f.tolist() == [0, 1, 2, 1]
    assert v[0] == 0.0
    assert np.isclose(v[1], 0.01)                     # sold at the ask, price came back: earns the half-spread
    assert np.isclose(v[2], 0.02)                     # both sides filled: the full spread
    assert np.isclose(v[3], np.log(0.95) + 0.01)      # bought, price ran through: adverse selection
    v2, _ = mm.pnl(c0, hi, lo, c1, s, cost=0.001)
    assert np.allclose(v - v2, 0.001 * f)


def test_no_quote_fills_when_the_bar_is_flat():
    c = np.full(5, 1.0)
    v, f = mm.pnl(c, c, c, c, np.full(5, 1e-3), cost=0.0)
    assert f.sum() == 0 and v.sum() == 0


def test_panel_quotes_at_t_and_fills_on_bar_t_plus_1():
    from tests.test_model import market_frames, rows_with_sigma
    from longtail import mcewma
    from longtail.vol import to_frame
    n = 900
    _, mk = market_frames(n)
    df = to_frame(rows_with_sigma(np.full(n, 0.01), 3))
    model = {"N": 1, "use_mkt": True, "beta": np.zeros(len(mcewma.names(1, True)))}
    x, cut = mm.panel(df, mk, model)
    assert cut is not None and x.index.min() < cut <= x.index.max()
    t = x.index[10]
    nxt = df.index[df.index.get_loc(t) + 1]
    assert x.loc[t, "c0"] == df.loc[t, "c"]
    assert (x.loc[t, "hi"], x.loc[t, "lo"], x.loc[t, "c1"]) == (df.loc[nxt, "h"], df.loc[nxt, "l"], df.loc[nxt, "c"])
    assert np.isclose(x.loc[t, "s_mc_ewma"], x.loc[t, "s_ewma"])  # zero correction = EWMA
    # no look-ahead: the forecasts at t do not change when later bars are cut off
    x2, _ = mm.panel(df.loc[:nxt], mk, model)
    assert np.isclose(x2.loc[t, "s_mc_ewma"], x.loc[t, "s_mc_ewma"])
