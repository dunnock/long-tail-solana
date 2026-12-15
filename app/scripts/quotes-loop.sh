#!/usr/bin/env bash
# Quotes collector: every INTERVAL_SECS (default 300) refresh the 24h DEX trade tapes and sample the CEX
# tickers for the snapshot's top real pools -> quotes.json (pool page, /amm, quotes_24h in the API).
#   ./app/scripts/quotes-loop.sh        (COINGECKO_API_KEY from the env or ~/.config/coingecko/key.env)
# Runs with uv if present, else with engine/.venv (python3 -m venv engine/.venv && engine/.venv/bin/pip install -e engine).
# Steady state: ~2 CoinGecko calls per pool per round (~15k/day for 25 pools at 5 min).
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${LIVE_DATA:-$ROOT/app/public/data}"
if command -v uv >/dev/null 2>&1; then
  RUN=(uv run longtail)
else
  RUN=("$ROOT/engine/.venv/bin/python" -m longtail.cli)
fi
while true; do
  echo "== $(date -u +%FT%TZ)"
  # QUOTES_ARGS e.g. "--no-cex --symbols SOL,PUMP --archive $HOME/long-tail-data/dex_trades"
  (cd "$ROOT/engine" && "${RUN[@]}" quotes --out "$OUT" --quote-pools "${QUOTE_POOLS:-25}" ${QUOTES_ARGS:-}) || echo "quotes round failed"
  sleep "${INTERVAL_SECS:-300}"
done
