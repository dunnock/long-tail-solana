"""Write app/lib/fixtures/parity.json: hourly rows + the Python engine's outputs, for the TS port's parity test.

    uv run python tests/make_parity_fixture.py
"""
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd

from longtail import risk
from longtail.vol import latest, to_frame

ROOT = Path(__file__).resolve().parents[2]
BARS = ROOT / "engine" / "cache" / "bars"
OUT = ROOT / "app" / "lib" / "fixtures" / "parity.json"


def rows_from_csv(path: Path, n: int) -> list[list[float]]:
    df = pd.read_csv(path, index_col="ts", parse_dates=["ts"]).tail(n)
    df = df[df["v"] > 0]  # drop filled hours: the TS port must re-create them
    return [[int(t.timestamp()), r.o, r.h, r.l, r.c, r.v] for t, r in df.iloc[::-1].iterrows()]


def synthetic(n=1200, seed=7):
    rng = np.random.default_rng(seed)
    rows, p = [], 1.0
    for i in range(n):
        if rng.random() < 0.2:  # an hour without trades
            continue
        path = p * np.exp(np.cumsum(rng.normal(0, 0.03 / 8, 64)))
        rows.append([1_700_000_000 + 3600 * i, p, max(p, path.max()), min(p, path.min()), path[-1], 100.0])
        p = path[-1]
    return rows[::-1]


cases = []
for name in sorted(p.name for p in BARS.glob("*.csv"))[:2]:
    cases.append({"name": name[:-4], "rows": rows_from_csv(BARS / name, 900)})
cases.append({"name": "synthetic", "rows": synthetic()})
for c in cases:
    sig = latest(to_frame(c["rows"]))
    c["expected"] = {hz: {m: (None if v is None or not math.isfinite(v) else v) for m, v in d.items()} for hz, d in sig.items()}

pool = {"reserve_in_usd": "2500000", "fdv_usd": "40000000", "volume_usd": {"h24": "800000"},
        "transactions": {"h24": {"buys": 700, "sells": 650}}}
info = {"mint_authority": "yes", "freeze_authority": "yes", "coingecko_coin_id": "some-coin", "is_honeypot": "no", "gt_score": 25.0,
        "developer_holding_percentage": "7.5", "holders": {"count": 1000, "distribution_percentage": {"top_10": "85"}}}
rf = risk.pool_flags(pool, info, 3.0)
risk_case = {"pool": pool, "info": info, "age_days": 3.0, "flags": rf["flags"], "mask": risk.flags_mask(rf["flags"]),
             "haircut": risk.haircut(0.08, 3.4, 2_500_000, 10_000), "tier": risk.tier(0.08, 2_500_000, rf["flags"])}
OUT.write_text(json.dumps({"cases": cases, "risk": risk_case}))
print(f"wrote {OUT} ({OUT.stat().st_size // 1024} KB)")
