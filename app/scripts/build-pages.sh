#!/usr/bin/env bash
# Static build for GitHub Pages: out/ with every page pre-rendered and the published per-pool
# records as files under /api/vol/<pool>.json. No secrets: the CoinGecko key is only used by the
# server API route, which this build leaves out. Usage: NEXT_PUBLIC_BASE_PATH=/repo scripts/build-pages.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export NEXT_PUBLIC_STATIC=1
unset COINGECKO_API_KEY COINGECKO_API_PLAN

# The server-only route can't be exported: set it aside (same tree, gitignored) for this build,
# and swap in the pool page that pre-renders the published pools. Both are restored on exit.
POOL_PAGE="app/pool/[address]/page.tsx"
ASIDE=$(mktemp -d "$PWD/.pages-aside.XXXX")
GEN=public/api
restore() {
  rm -rf "$GEN"
  [ -d "$ASIDE/api" ] && mv "$ASIDE/api" app/api
  [ -f "$ASIDE/page.tsx" ] && mv -f "$ASIDE/page.tsx" "$POOL_PAGE"
  rmdir "$ASIDE"
}
trap restore EXIT
mv app/api "$ASIDE/api"
mv "$POOL_PAGE" "$ASIDE/page.tsx"
cp scripts/pages/pool-page.tsx "$POOL_PAGE"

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
