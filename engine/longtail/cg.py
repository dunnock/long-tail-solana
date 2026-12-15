"""Minimal CoinGecko (GeckoTerminal onchain) client with a disk cache and a rate limit.

The API key comes from $COINGECKO_API_KEY or from ~/.config/coingecko/key.env
(lines KEY=VALUE). It is sent as a header and never logged.
"""
from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path
from urllib.parse import urlencode

import requests

NETWORK = "solana"
CACHE_DIR = Path(os.environ.get("LONGTAIL_CACHE", Path(__file__).resolve().parents[1] / "cache"))


def _load_env() -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k.startswith("COINGECKO_")}
    f = Path(os.path.expanduser("~/.config/coingecko/key.env"))
    if "COINGECKO_API_KEY" not in env and f.exists():
        for line in f.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                env.setdefault(k.strip(), v.strip().strip('"'))
    return env


class CoinGecko:
    def __init__(self, min_interval: float = 0.15, cache_dir: Path = CACHE_DIR):
        env = _load_env()
        self.key = env.get("COINGECKO_API_KEY")
        plan = env.get("COINGECKO_API_PLAN", "pro")
        if plan == "pro":
            self.base, self.header = "https://pro-api.coingecko.com/api/v3", "x-cg-pro-api-key"
        else:
            self.base, self.header = "https://api.coingecko.com/api/v3", "x-cg-demo-api-key"
        self.min_interval = min_interval
        self.cache_dir = cache_dir
        self.calls = 0
        self._last = 0.0
        self.session = requests.Session()

    def get(self, path: str, ttl: float | None = 300, **params) -> dict:
        """GET a JSON endpoint. ttl=None caches forever (use for closed history)."""
        params = {k: v for k, v in params.items() if v is not None}
        url = self.base + path + ("?" + urlencode(sorted(params.items())) if params else "")
        cpath = self.cache_dir / (hashlib.sha1(url.encode()).hexdigest() + ".json")
        if cpath.exists() and (ttl is None or time.time() - cpath.stat().st_mtime < ttl):
            return json.loads(cpath.read_text())
        if not self.key:
            raise RuntimeError("COINGECKO_API_KEY not set (env or ~/.config/coingecko/key.env)")
        for attempt in range(5):
            wait = self.min_interval - (time.time() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            r = self.session.get(url, headers={self.header: self.key, "accept": "application/json"}, timeout=30)
            self.calls += 1
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2 ** attempt)
                continue
            break
        if r.status_code != 200:
            raise requests.HTTPError(f"{r.status_code} {path}: {r.text[:200]}")
        data = r.json()
        if ttl != 0:  # ttl=0: always live, never cached
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            cpath.write_text(json.dumps(data))
        return data

    # --- onchain endpoints -------------------------------------------------
    def pools(self, page: int = 1, sort: str = "h24_volume_usd_desc") -> list[dict]:
        d = self.get(f"/onchain/networks/{NETWORK}/pools", ttl=3600, page=page, sort=sort,
                     include="base_token,quote_token,dex")
        return _with_included(d)

    def pool(self, address: str) -> dict:
        d = self.get(f"/onchain/networks/{NETWORK}/pools/{address}", ttl=300, include="base_token,quote_token,dex")
        return _with_included({"data": [d["data"]], "included": d.get("included", [])})[0]

    def ohlcv(self, pool: str, timeframe: str = "hour", aggregate: int = 1,
              before: int | None = None, limit: int = 1000) -> list[list[float]]:
        """Rows [ts, o, h, l, c, v_usd], newest first. Pages ending in the past are cached forever."""
        ttl = None if before is not None and before < time.time() - 3 * 3600 else 120
        d = self.get(f"/onchain/networks/{NETWORK}/pools/{pool}/ohlcv/{timeframe}", ttl=ttl,
                     aggregate=aggregate, before_timestamp=before, limit=limit, currency="usd")
        return d["data"]["attributes"]["ohlcv_list"]

    def token_info(self, mint: str) -> dict:
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{mint}/info", ttl=6 * 3600)["data"]["attributes"]

    def top_holders(self, mint: str) -> list[dict]:
        d = self.get(f"/onchain/networks/{NETWORK}/tokens/{mint}/top_holders", ttl=6 * 3600)
        return d["data"]["attributes"]["holders"]


def _with_included(d: dict) -> list[dict]:
    """Flatten pool records: attributes + base/quote token + dex from `included`."""
    inc = {x["id"]: x for x in d.get("included", [])}
    out = []
    for p in d["data"]:
        a = dict(p["attributes"])
        rel = p.get("relationships", {})
        for k in ("base_token", "quote_token", "dex"):
            rid = rel.get(k, {}).get("data", {}).get("id")
            a[k + "_id"] = rid
            if rid in inc:
                a[k] = inc[rid]["attributes"]
        out.append(a)
    return out
