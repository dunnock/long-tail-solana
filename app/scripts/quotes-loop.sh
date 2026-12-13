#!/usr/bin/env bash
# Quotes collector: every INTERVAL_SECS (default 300) refresh the 24h DEX trade tapes and sample the CEX
# tickers for the snapshot's top real pools -> quotes.json (pool page, /amm, quotes_24h in the API).
#   ./app/scripts/quotes-loop.sh        (COINGECKO_API_KEY from the env or ~/.config/coingecko/key.env)
# Steady state: ~2 CoinGecko calls per pool per round (~15k/day for 25 pools at 5 min).
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${LIVE_DATA:-$ROOT/app/public/data}"
while true; do
  (cd "$ROOT/engine" && uv run longtail quotes --out "$OUT" --quote-pools "${QUOTE_POOLS:-25}") || echo "quotes round failed"
  sleep "${INTERVAL_SECS:-300}"
done
