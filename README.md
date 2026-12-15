# Long Tail: less sting, more edge

**Volatility-aware liquidity for long-tail Solana pools.**

- **What:** a next-hour volatility forecast per pool, published to a Solana program.
- **Why:** a maker quoting by σ instead of one fixed spread pays **about 20% less** to informed flow. Room to quote
  tighter or charge lower fees. [How it works](#for-market-makers-vol-scaled-quotes)
- **How:** your program reads one account, the pool's feed PDA. See the on-chain market maker
  [`example_mm`](program/programs/example_mm/src/lib.rs). [Quick start](#quick-start)
- **Also:** calibrated 1h/24h/7d volatility, real-liquidity checks, token risks, collateral haircut and risk tier for
  lending and launchpads. All from **CoinGecko onchain data**.

**Live site:** https://dunnock.github.io/long-tail-solana/ ·
**Demo (60 s):** [video](https://dunnock.github.io/long-tail-solana/demo/long-tail-60s.mp4) ·
**Program (devnet):** `HVoW5J54MRsQsEkEWHcT9NNcKREKLRWADNLAB6iMwUJt` · **Track:** Trading & Financial Markets

| | |
|---|---|
| ![Home: the maker benefit and headline numbers](docs/screenshots/1-home.png) | ![How a market maker uses it: example day, on-chain code, backtest](docs/screenshots/2-market-maker.png) |
| ![Coin by coin: AMM ranges, hover card per coin](docs/screenshots/3-coin-by-coin.png) | ![Pool page: risk numbers, forecast vs realised, next hour](docs/screenshots/4-pool.png) |

## Quick start

- **No install:** open the [live site](https://dunnock.github.io/long-tail-solana/). Subscribe with a devnet wallet
  on *Subscribe & API*.
- **Locally** (Node ≥ 20; no key needed to browse):

```bash
git clone https://github.com/dunnock/long-tail-solana long-tail && cd long-tail/app
cp .env.example .env.local                    # optional: COINGECKO_API_KEY for the live API
npm ci && npm run dev                         # http://localhost:3000
```

- **Read the live feed** (devnet, no key or wallet):

```bash
npm run mm-quote -- 2uF4Xh61rDwxnG9woyxsVQP7zuA6kLFpb3NvnRQeoiSd 1 0.0025   # PUMP, k = 1, mid 0.0025
# market-corrected EWMA  ±1.19%  bid 0.00247043  ask 0.00252993
```

Full pipeline (engine, program deploy, publishing, CLI subscribe): [Run it end to end](#run-it-end-to-end).

## How Solana is used

Program [`vol_oracle`](program/programs/vol_oracle/src/lib.rs) (Anchor 1.2) on devnet:
`HVoW5J54MRsQsEkEWHcT9NNcKREKLRWADNLAB6iMwUJt`

| Instruction | What it does |
|---|---|
| `subscribe(days)`, `subscribe_for(who, days)` | pay `days × price` SOL; extends the `Subscription` PDA `["sub", user]` |
| `publish(pool, …)` | publisher writes `VolFeed` `["feed", pool]`: σ 1h/24h/7d, haircut, tier, risk flags |
| `publish_hour(pool, …)` | publisher writes `HourFeed` `["hour", pool]`: next-hour σ (while ≥ 1 subscription is active) |
| `vol_range(pool, params)` | **subscribers only**: a liquidity range scaled by σ, for AMMs (CPI) |
| `quote(pool, value)` | reference consumer: collateral value after the haircut; refuses stale or tier-D feeds |
| `initialize`, `set_config`, `withdraw` | upgrade authority / admin only |

- **Wallets:** wallet-adapter (Phantom, Solflare, Backpack, …) to subscribe and sign API requests.
- **Payments:** on-chain; anyone can verify a subscription.
- **API auth:** a signed message, checked against the wallet's `Subscription` PDA (401 / 402 / 429).

### For AMMs: vol-scaled liquidity ranges

- One CPI gives the AMM its range: narrow when calm, wide when volatile.
- Tier-D pools come back flagged, so the AMM pulls liquidity.
- Subscribers only. The AMM's PDA holds the subscription (`subscribe_for(amm_pda, days)`).

| | Where |
|---|---|
| On-chain example | [`program/programs/example_amm`](program/programs/example_amm/src/lib.rs) |
| Off-chain keeper | [`app/scripts/amm-range.ts`](app/scripts/amm-range.ts): `npm run amm-range -- <pool> 2 64 <tick>` |
| Interactive backtest | [`/amm`](https://dunnock.github.io/long-tail-solana/amm/) |

```rust
// example_amm::recenter: the AMM's PDA signs the CPI with its seeds
let params = RangeParams { horizon: 1, k_x100: 200, min_half_width_bps: 100, max_half_width_bps: 5_000, tick_spacing };
let r = vol_oracle::cpi::vol_range(cpi, pool, params)?.get();
require!(r.tier < 3, AmmError::PoolNotEligible);          // phantom / unsafe pool: no liquidity
state.lower_tick = centre - r.tick_half_width;
state.upper_tick = centre + r.tick_half_width;
```

**Backtest** (hold-out, 112 pools, re-centre every 24 h, ±2σ):

| Range rule | Hourly closes in range | Fees per $ of capital |
|---|---|---|
| **Vol-scaled ±2σ** | **98.1%** | **+0.4%** vs static (t 3.8) |
| Static, same liquidity per $ | 97.5% | baseline |
| Same widths, shuffled days (placebo) | 97.3% | |

- Vol-scaled beats static by **+0.6 pp** of time in range (t 5.7, 63% of pools).
- Coin by coin: better for **69 of 112** coins (median +0.3 pp; best GP +4.4, worst MU −2.2).
- Not modelled: impermanent loss, gas, re-centring swaps.

### For market makers: vol-scaled quotes

- Quote bid and ask at ±k·σ(next hour) around the mid.
- Calm hours get tight quotes, wild hours wide ones.
- Result: **about 20% lower market-making cost** than a fixed spread. Room to quote tighter or charge lower fees.

| | Where |
|---|---|
| On-chain market maker | [`program/programs/example_mm`](program/programs/example_mm/src/lib.rs), tests: [`test_mm.rs`](program/programs/example_mm/tests/test_mm.rs) |
| Off-chain bot (same rule) | [`app/lib/mm.ts`](app/lib/mm.ts): `npm run mm-quote -- <pool> [k] [mid]` |
| Interactive backtest | [`/amm`](https://dunnock.github.io/long-tail-solana/amm/) and the [home page](https://dunnock.github.io/long-tail-solana/) |

```rust
// example_mm: the feeds must be vol_oracle's accounts for this pool
#[account(seeds = [HOUR_SEED, pool.as_ref()], bump = hour.bump, seeds::program = vol_oracle::ID)]
pub hour: Account<'info, HourFeed>,
#[account(seeds = [FEED_SEED, pool.as_ref()], bump = feed.bump, seeds::program = vol_oracle::ID)]
pub feed: Account<'info, VolFeed>,

// example_mm::requote (condensed): quote by sigma, or pull the quotes
let pulled = if now - hour.updated_at > MAX_HOUR_AGE_SECS || now - feed.updated_at > MAX_FEED_AGE_SECS {
    PULLED_STALE                                           // no fresh forecast: don't quote blind
} else if feed.tier >= 3 { PULLED_TIER_D } else { PULLED_NONE };
let q = quote(mid_x1e18, hour.mc_ewma_1h_bps, &ctx.accounts.config.params)?;   // bid = mid·e^(−kσ), ask = mid·e^(+kσ)
```

**Cost per hour, per unit quoted (bp, lower is better):**

| Test | Vol-scaled | Compared with | Saving |
|---|---|---|---|
| Bar backtest, 112 pools, ±1σ | 7.6 | 9.4: fixed spread, same average width | **19%** (+1.8 bp/h, t 4.2, 74% of pools) |
| Real Solana swaps, 95 pools | 5.2 | 6.5: fixed spread tuned per pool on earlier days | **20%** (+1.3 bp/h, t 3.5 over days) |
| Placebo, bar backtest | 7.6 | 10.1: the same spreads in shuffled hours | the timing alone is worth +2.5 bp/h (t 8.3) |

**By quote width** (bar backtest, saving vs a fixed spread of the same average width):

| Quotes | Saving, bp/h | Pools better |
|---|---|---|
| ±1σ | **+1.8** | 74% |
| ±2σ | +0.4 | 65% |
| ±3σ | 0.0 | 58% |
| ±4σ | −0.2 | 50% |

- The saving is largest for tight quotes.
- It holds while costs stay below ~46 bp per fill.
- Real-swap test: fills only from swaps that traded through the quote, $1k per side, pool fee, price impact and
  transaction fees counted (3–13 Dec).
- Bar fills understate the absolute cost ~3.7× against real swaps. Read the bar numbers as relative.
- `example_mm` pulls its quotes when the forecast is older than 2 h, the risk feed older than 3 h, or the pool is tier D.
- Only its keeper may requote. A live maker would post or cancel orders in the same instruction.

### Access and trust

- `VolFeed` and `HourFeed` are public accounts: anyone can read them.
- `vol_range` (CPI) and the live API are for subscribers only.
- An AMM must gate who can trigger its CPI (`example_amm` allows only its keeper).
- The hour feed is published while at least one subscription is active. A maker should hold its own.
- One publisher key signs the feeds. Each feed shows its age; consumers reject stale data; every number can be
  recomputed from CoinGecko data with this repo.

### 24h bid/ask bands and CoinGecko latency

Next to σ, quotes can be bounded by where the market traded today (`/amm`, each pool page, `quotes_24h` in the API).

| Band | Source | Notes |
|---|---|---|
| DEX ask / bid, per pool | CoinGecko pool trades, rolling 24 h | 24 of the top 25 pools have a full 24 h tape |
| CEX bid / ask, per coin | `/coins/{id}/tickers` | last ∓ half the spread; top 5 venues |

How far behind real time is CoinGecko ([`engine/longtail/latency.py`](engine/longtail/latency.py), 13 Dec, 5 coins,
Binance and a Solana RPC as truth):

| Data | Lag (median) | Good for |
|---|---|---|
| DEX trades | **1–13 s** after the block | live quoting |
| CEX tickers | ~2–2.5 min | daily bands, sanity checks |
| `/simple/price` | ~2–5 min | daily bands, sanity checks |

## How CoinGecko is used

All market data comes from the CoinGecko API (GeckoTerminal onchain endpoints), Analyst-level key.

| Endpoint | Used for |
|---|---|
| `/onchain/pools/megafilter` | the pool universe: Solana, older than 45 days, reserve ≥ $100k |
| `/onchain/networks/solana/tokens/{mint}/pools` | the top pool of curated tokens (BONK, WIF, POPCAT, JUP, …) |
| `/onchain/networks/solana/pools/{pool}/ohlcv/hour` | up to 8,000 hourly bars per pool: forecasts and calibration |
| `/onchain/networks/solana/pools/{pool}` | reserve, volume, trades, FDV: slippage, wash and phantom checks |
| `/onchain/networks/solana/tokens/{mint}/info` | GT score, mint/freeze authority, honeypot, holders |
| `/onchain/networks/solana/pools/{pool}/trades` | 24 h trade tape: DEX bid/ask bands |
| `/coins/{id}/tickers?depth=true` | CEX bid/ask bands |
| `/coins/{bitcoin,solana}/ohlc/range` | BTC and SOL hourly volatility, a market input of the model |
| `/simple/price`, `/coins/{id}/tickers` | the latency study |

- A full engine run is several hundred calls, cached on disk.
- The live API (`POST /api/vol/<pool>`) calls OHLCV + pool + token info for one pool. The key stays on the server.
- We show derived analytics, not raw CoinGecko data. Attribution is in the app footer.

## Results: what we found

| Finding | Number | What we do about it |
|---|---|---|
| Phantom pools | **301 of 399** screened pools: listed "reserve" = the token's whole FDV, ~12 trades | flag `phantom_reserve`, tier D |
| Range estimators overstate DEX volatility | Parkinson 2.6×, Garman-Klass 3.1× (single-trade spikes) | close-to-close EWMA |
| Fat tails | ±2.576σ holds 97.8% of 24 h moves, not 99% | tail multiplier k99 = 3.11σ sizes the haircut |

### Calibration (hold-out, 112 pools, per-pool 60/40 time split)

| Horizon | ±1.96σ hit (target 95%) | ±k99σ hit (target 99%) | Beats naive (pools) |
|---|---|---|---|
| 1 h | 94.2% | 99.0% | 95% |
| 24 h | **95.4%** | 98.6% | 83% |
| 7 d | 95.8% | 99.0% | 68% |

- Band coverage is on target at every horizon.
- 7 d forecasts run high on average (a few extreme pools; median ratio 0.74).
- The pooled gain over the naive baseline is not significant after Holm adjustment.
- Full protocol: [`/calibration`](https://dunnock.github.io/long-tail-solana/calibration/), [`engine/longtail/calibrate.py`](engine/longtail/calibrate.py).

### Next hour: our market-corrected volatility model

The next-hour feed uses our own volatility model: the token's recent hours plus the BTC and SOL market. We keep
improving it. It is published to `HourFeed` next to a plain EWMA.

| Hold-out, 112 pools | Our model | EWMA |
|---|---|---|
| Pools where it forecasts better (QLIKE) | **85%** (sign test p 10⁻¹³) | – |
| 95% band hit rate | 95.8% | 94.2% |
| Realised ÷ forecast variance, median pool | 0.94 | 1.00 |

- Caveat: in the wildest pools it forecasts too little (all pools summed: 1.50×).
- The hold-out was also used during development; every fit tried is listed in `model.json`.
- Tested and dropped: CoinGecko news as an input (it made forecasts worse).
- Details: the [Performance page](https://dunnock.github.io/long-tail-solana/calibration/).

## Run it end to end

Prerequisites: Python ≥ 3.12 with [uv](https://docs.astral.sh/uv/), Node ≥ 20, and for the program the
[Solana CLI](https://docs.anza.xyz/cli/install) + [Anchor](https://www.anchor-lang.com/docs/installation) 1.2.

```bash
git clone https://github.com/dunnock/long-tail-solana long-tail && cd long-tail
cp app/.env.example app/.env.local          # put your CoinGecko key in COINGECKO_API_KEY

# 1) engine: universe, history, calibration, snapshot -> app/public/data
cd engine && uv sync
export COINGECKO_API_KEY=...                  # or ~/.config/coingecko/key.env
uv run longtail run                           # ~700 API calls, ~5 min; `uv run longtail calibrate` reuses the cache
uv run longtail quotes                        # 24h DEX/CEX bid/ask bands -> quotes.json (loop: app/scripts/quotes-loop.sh)
uv run longtail latency --minutes 15          # CoinGecko vs Binance / Solana RPC lag -> latency.json
uv run python -m pytest -q                    # 24 tests (estimators, no look-ahead, rules, AMM ranges, market maker, quote tapes, latency bounds, market-corrected EWMA)

# 2) app: UI + API (uses the devnet program by default)
cd ../app && npm ci
npm test                                      # Borsh codec vs Anchor coder, TS port vs Python (1e-9), auth, range and quote math
npm run dev                                   # http://localhost:3000
# static site (GitHub Pages; .github/workflows/pages.yml runs this on every push to main): out/, no API
# route, published records as files at /api/vol/<pool>.json, no secrets needed
NEXT_PUBLIC_BASE_PATH=/long-tail-solana npm run build:pages

# 3) program (optional: it is already on devnet)
cd ../program && anchor build && cargo test   # LiteSVM: subscribe, publish, quote, withdraw, vol_range gate, example_amm CPI, example_mm
solana program deploy target/deploy/vol_oracle.so --program-id target/deploy/vol_oracle-keypair.json
cd ../app && npm run init-oracle              # creates the Config PDA (AUTHORITY_KEYPAIR, PUBLISHER)
npm run publish-feeds                         # writes the top real pools (+3 phantom examples) to VolFeed PDAs

# subscribe + call the gated API from the command line
DAYS=7 npm run subscribe                      # KEYPAIR=~/.config/solana/id.json
API=http://localhost:3000 npm run api-client -- <pool address>
```

To run against a local validator instead: `solana-test-validator`, deploy as above with `-u localhost`, and set
`NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8899` for the app and scripts.

## Repository

| Folder | What |
|---|---|
| [`engine/`](engine) | Python: CoinGecko client, volatility models, calibration, risk rules, AMM and market-maker backtests, CLI |
| [`program/`](program) | Anchor: `vol_oracle`, `example_amm`, `example_mm`, LiteSVM tests |
| [`app/`](app) | Next.js: site, live API (`/api/vol/[pool]`), scripts (publish, subscribe, api-client, amm-range, mm-quote) |
| [`docs/screenshots`](docs/screenshots) | screenshots |

The live API runs a TypeScript port of the engine; a parity test checks it against Python.

## Limits

- One publisher key; devnet only.
- Slippage assumes a constant-product pool on the listed reserve (conservative for concentrated liquidity).
- Survivorship: the calibration universe is chosen on today's liquidity, so rugs are under-represented.
- Risk thresholds (tiers, 80% concentration, 20× turnover) are judgement calls: [`engine/longtail/risk.py`](engine/longtail/risk.py).

Data: [CoinGecko API](https://www.coingecko.com/en/api). Not investment advice.
