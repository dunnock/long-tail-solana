#!/usr/bin/env bash
# Static build for GitHub Pages: out/ with every page pre-rendered and the published per-pool
# records as files under /api/vol/<pool>.json. No secrets: the CoinGecko key is only used by the
# server API route, which this build leaves out. Usage: NEXT_PUBLIC_BASE_PATH=/repo scripts/build-pages.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export NEXT_PUBLIC_STATIC=1
unset COINGECKO_API_KEY COINGECKO_API_PLAN

# the server-only route can't be exported: move it aside for this build
API_TMP=$(mktemp -d)
mv app/api "$API_TMP/api"
GEN=public/api
restore() { rm -rf "$GEN"; mv "$API_TMP/api" app/api; rmdir "$API_TMP"; }
trap restore EXIT

# what GET /api/vol/<pool> returns on the server: the pool record without the series
node -e '
const fs = require("fs"), path = require("path");
const src = "public/data/pools", dst = "public/api/vol";
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src).filter((f) => f.endsWith(".json"))) {
  const d = JSON.parse(fs.readFileSync(path.join(src, f), "utf8"));
  delete d.series;
  fs.writeFileSync(path.join(dst, f), JSON.stringify({ ...d, attribution: "Data: CoinGecko API (GeckoTerminal onchain data)", live: false }));
}'
rm -rf out
npx next build
touch out/.nojekyll
echo "static site in out/ (base path: ${NEXT_PUBLIC_BASE_PATH:-/})"
