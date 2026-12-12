#!/usr/bin/env bash
# Hourly publisher: refresh the engine snapshot from CoinGecko, then write VolFeed PDAs.
#   COINGECKO_API_KEY=... PUBLISHER_KEYPAIR=... ./app/scripts/publisher-loop.sh
# One engine run is ~700 CoinGecko calls (~17k/day); feeds older than 3 h are refused by `quote`.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
while true; do
  echo "== $(date -u +%FT%TZ) engine run"
  (cd "$ROOT/engine" && uv run longtail run) || echo "engine run failed"
  echo "== $(date -u +%FT%TZ) publish"
  (cd "$ROOT/app" && npx tsx scripts/publish.ts) || echo "publish failed"
  sleep "${INTERVAL_SECS:-3600}"
done
