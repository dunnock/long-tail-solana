#!/usr/bin/env bash
# Hourly publisher: refresh the engine snapshot from CoinGecko, then write VolFeed PDAs.
#   COINGECKO_API_KEY=... PUBLISHER_KEYPAIR=... ./app/scripts/publisher-loop.sh
# LIVE_DATA (default: app/public/data) is where the snapshot goes; point it elsewhere to keep the repo clean.
# One engine run is ~700 CoinGecko calls (~17k/day); feeds older than 3 h are refused by `quote`.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${LIVE_DATA:-$ROOT/app/public/data}"
while true; do
  echo "== $(date -u +%FT%TZ) engine run -> $OUT"
  (cd "$ROOT/engine" && uv run longtail run --out "$OUT") || echo "engine run failed"
  echo "== $(date -u +%FT%TZ) publish"
  (cd "$ROOT/app" && DATA_DIR="$OUT" MAX_FEEDS="${MAX_FEEDS:-30}" npx tsx scripts/publish.ts) || echo "publish failed"
  sleep "${INTERVAL_SECS:-3600}"
done
