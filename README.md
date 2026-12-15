# Long Tail: less sting, more edge

**Volatility-aware liquidity for long-tail Solana pools.** Long Tail publishes a next-hour volatility forecast for
each pool it covers to a Solana program, so a market maker quotes by σ instead of one fixed spread: about **20% lower
market-making cost** (19% vs a fixed spread of the same width in the 112-pool backtest, +1.8 bp/hour; 20% vs a
tuned fixed spread on real Solana swaps). Room to quote tighter or charge lower fees, and win the flow.
[How it works](#for-market-makers-vol-scaled-quotes-enginelongtailmmpy-also-on-amm)

**Easy to use:** your program reads one account, the pool's feed PDA, and scales its quotes by σ. The open-source
on-chain market maker [`example_mm`](program/programs/example_mm/src/lib.rs) shows the whole requote; bots read the
same feed or the API. [Quick start](#quick-start)

The same feed also gives lending markets, perps and launchpads what Pyth and Switchboard don't cover for long-tail
tokens: calibrated 1h/24h/7d volatility, whether the liquidity is real, token risks (mint/freeze authority, holder
concentration, honeypot, GeckoTerminal score), a collateral haircut and a risk tier. All from **CoinGecko onchain
data**, tested out of sample; access to the live API is a **SOL subscription held in a PDA**.

**Live site:** https://dunnock.github.io/long-tail-solana/ · **Demo (60 s):**
[long-tail-60s.mp4](https://dunnock.github.io/long-tail-solana/demo/long-tail-60s.mp4) ([how it was made](demo/README.md)) ·
**Track:** Trading & Financial Markets · Program on devnet: `HVoW5J54MRsQsEkEWHcT9NNcKREKLRWADNLAB6iMwUJt`

| | |
|---|---|
| ![Home: the maker benefit, demo video and headline numbers](docs/screenshots/1-home.png) | ![How a market maker uses it: example day, on-chain code, backtest](docs/screenshots/2-market-maker.png) |
| ![Coin by coin: AMM ranges, hover card per coin](docs/screenshots/3-coin-by-coin.png) | ![Pool page: risk numbers, forecast vs realised, next hour](docs/screenshots/4-pool.png) |

## Quick start

**Without installing anything:** open the [live site](https://dunnock.github.io/long-tail-solana/). It shows the
published snapshot, the backtests and the devnet feeds; with a devnet wallet you can subscribe on *Subscribe & API*.
The static site has no server, so the subscribers' live recompute API needs the local server below.

**The app locally, on the published data** (no API key needed to browse; Node ≥ 20):

```bash
git clone https://github.com/dunnock/long-tail-solana long-tail && cd long-tail/app
cp .env.example .env.local                    # optional: COINGECKO_API_KEY for the live API (POST /api/vol/<pool>)
npm ci && npm run dev                         # http://localhost:3000
```

**Read the live feed** (devnet; no key or wallet when you pass the mid price):

```bash
npm run mm-quote -- 2uF4Xh61rDwxnG9woyxsVQP7zuA6kLFpb3NvnRQeoiSd 1 0.0025   # PUMP, k = 1, mid 0.0025
# market-corrected EWMA  ±1.19%  bid 0.00247043  ask 0.00252993
```

The full pipeline (engine refresh, program build and deploy, publishing, subscribing from the CLI) is in
[Run it end to end](#run-it-end-to-end).

## How Solana is used

Program `vol_oracle` (Anchor 1.2, `program/programs/vol_oracle`), deployed on **devnet**:
`HVoW5J54MRsQsEkEWHcT9NNcKREKLRWADNLAB6iMwUJt`

| Instruction | What it does |
|---|---|
| `initialize(price_per_day, publisher)` | creates the `Config` PDA (`["config"]`), which also holds subscription income; only the program's upgrade authority may call it (checked via the ProgramData account), so nobody can front-run it after deploy |
| `subscribe(days)` | user pays `days × price` SOL into the Config PDA; `Subscription` PDA (`["sub", user]`) gets `expires_at` (extends an active one) |
| `publish(pool, values)` | publisher writes a `VolFeed` PDA (`["feed", pool]`): σ 1h/24h/7d (bps), haircut, k99, tier, model, risk-flag bits, reserve, timestamp |
| `publish_hour(pool, values)` | publisher writes an `HourFeed` PDA (`["hour", pool]`): next-hour σ by EWMA and by the market-corrected EWMA (bps, both > 0) in one call, plus the model's fit time. Published only while ≥ 1 subscription is active |
| `quote(pool, collateral_value)` | reference consumer: refuses stale (> 3 h) or tier-D feeds, returns `value × (1 − haircut)` as return data |
| `subscribe_for(beneficiary, days)` | same payment, for someone else's `Subscription` PDA, e.g. an AMM program's PDA |
| `vol_range(pool, params)` | **subscribers only**: the signer must own a live `["sub", signer]` PDA; returns a liquidity range that scales with forecast σ (below) |
| `withdraw(amount)`, `set_config` | authority only; withdraw keeps the Config rent-exempt |

- **Wallets**: the Next.js app uses Solana wallet-adapter (Phantom, Solflare, Backpack, … via Wallet Standard)
  to subscribe and to sign API requests.
- **Payments**: the subscription is a program instruction; anyone can verify it onchain.
- **API auth**: the client signs `Long Tail API\npool:<pool>\nts:<unix>`; the server verifies the ed25519 signature
  (valid 5 min, each signature accepted once, 20 requests/min per wallet) and reads the wallet's `Subscription`
  PDA. 401 bad signature, 402 no active subscription, 429 replay or rate limit.
- **Composability**: any program can take a `VolFeed` account as input (seeds `["feed", pool]`); see `/onchain`.

### For AMMs: vol-scaled liquidity ranges (`/amm`)

A concentrated-liquidity AMM (or an LP keeper) re-centres its range with one CPI:

```
w = clamp(k · σ_h, w_min, w_max)      lower = P·e^(−w), upper = P·e^(+w)
tick_half_width = ceil(w / ln 1.0001), rounded up to tick_spacing
```

Narrow when calm (more depth per dollar), wide when volatile (fewer out-of-range hours). `vol_range` returns
`{half_width_bps, tick_half_width, sigma_bps, tier, flags, updated_at}`, refuses stale feeds and non-subscribers, and
passes the tier so the AMM can pull liquidity from tier-D pools. The AMM's PDA is the subscriber
(`subscribe_for(amm_pda, days)`, payable from any wallet) and signs the CPI with its seeds.
`program/programs/example_amm` is a compiled, tested integration: its `recenter` fails without a subscription or for anyone but its keeper, and
returns ±808 ticks at σ24 = 4%, ±2408 at 12% (k = 2, spacing 8). Off-chain keepers sign a `vol_range` simulation
with their subscribed key (`npm run amm-range -- <pool> 2 64 <tick>`) or use the signed API.

Backtest (`engine/longtail/amm.py`, hold-out of 112 pools, re-centre every 24h, k = 2): vol-scaled ±2σ24 holds
98.1% of hourly closes in range vs 97.5% for a static range with the same liquidity per dollar (+0.6 pp, t 5.7; 63% of pools) and
97.3% for the same widths on shuffled days (placebo). Fee-per-capital gain vs equal-depth static: +0.4% (t 3.8). The
+11% against a static range with the same *average* width is mostly the effect of varying the width at all (the
placebo gets much of it), so we don't claim it. Read it as risk control, not a yield booster; IL, gas and
re-centring swaps are not modelled. k = 1.5, 2, 3 tried, all reported on the page. Coin by coin (the page charts
every pool and lists the best and worst): at k = 2 vol-scaling keeps more closes in range for about 6 in 10 coins
(median +0.3 pp, from +4.4 pp for GP to −2.2 pp for MU); at k = 1.5 for about 7 in 10 (median +0.5 pp). The fee
edge is positive for about 6 in 10 coins at k = 2.

### For market makers: vol-scaled quotes (`engine/longtail/mm.py`, also on `/amm`)

Each hour a maker quotes one unit each side at ±k·σ(next hour) around the close; a side fills when the hour's high
or low reaches it and is flattened at the next close, paying 10 bp. Hold-out of 112 pools (the same per-pool cut as
the model; the market-corrected EWMA's coefficients come from the design period). Compared at the **same average
spread** (a fixed spread equal to the mean of the vol-scaled one over the same hours):

| ±kσ | cost saved vs fixed, bp/hour | coins better | vs EWMA | 5%-worst day, median coin (MC vs fixed) |
|---|---|---|---|---|
| 1 | **+1.8** (t 4.2; gone above ~46 bp cost/fill) | 74% | +0.7 (t 3.9) | −739 vs −904 bp |
| 2 | +0.4 (t 1.1) | 65% | +0.05 | −412 vs −443 bp |
| 3 | 0.0 | 58% | +0.2 | −247 vs −258 bp |
| 4 | −0.2 | 50% | 0.0 | −165 vs −122 bp |

What it buys a maker: **about 20% lower market-making cost**. The main cost of quoting a long-tail token is informed
flow (fills just before the price runs). At ±1σ, with the same average spread, vol-scaled quotes cost 7.6 bp/hour
against 9.4 for the fixed spread (19% less, 74% of pools, t 4.2), and the real timing beats the same spreads in
shuffled hours by +2.5 bp/hour (t 8.3), so the saving comes from the forecast. A lower cost base is room to quote
tighter or charge lower fees than a fixed-spread maker, i.e. to win flow. The saving is largest for tight quotes,
fades by ±3σ, and holds while costs stay below ~46 bp per fill (vol-scaled quotes fill more often).

On real Solana swaps (follow-up test on swap tapes: 95 pools, design days to 2 Dec, test days 3–13 Dec; fills only
from swaps that traded through the quote, $1k per side; pool fee, price impact and transaction fees counted), with
each pool tuned on the design days, vol-scaled quotes cost **20% less** than the best fixed spread (5.2 vs 6.5
bp/hour, t 3.5 over days); untuned at the same width the saving is small (+0.5 bp/hour, not significant). Bar
high/low fills understate the cost of informed flow about 3.7× on the same hours, so read the bar numbers above as
relative, not absolute. Tuned per coin on bar fills (one fixed spread, or one k, per coin): fixed +0.25,
market-corrected +0.50, EWMA +0.72 bp/hour (market-corrected better than tuned fixed in 45% of coins). Tuned fixed spreads are wide (median ±7.5%, 23% at the widest tried) and live on fills from single-trade
spikes that revert, which hourly highs and lows over-count.

On-chain: `program/programs/example_mm` is a compiled, tested Solana program that quotes this way. Its `requote(pool,
mid)` reads the oracle's `HourFeed` (market-corrected σ) and `VolFeed` (tier) directly; Anchor checks they are owned by
`vol_oracle` and sit at the pool's seeds. It sets bid = mid·e^(−s), ask = mid·e^(+s), s = clamp(k·σ, min, max)
(prices × 10^18, fine enough for long-tail tokens), and stores them in a `QuoteBook` PDA. With a forecast older than
2 h, a risk feed older than 3 h, or a tier-D pool it pulls the quotes (`active = false`, bid = ask = 0) instead of
quoting blind. Only its keeper may requote; the upgrade authority sets the keeper and k (`set_config`). A live maker
would post or cancel the two orders in the same instruction (a CPI to its order book) and read the mid from that
venue. Both accounts are public reads (no CPI to the oracle); the hour feed is published while at least one
subscription is active, so a maker should hold its own (`subscribe_for` its keeper or PDA) to keep its input live.
The LiteSVM test checks ±1% at σ = 1%, ±3% at σ = 3%, pulled quotes for tier D and for a stale hour or risk feed,
and refusals for strangers and another pool's feed. Off-chain bot with the same rule: `app/lib/mm.ts`, dry run with
the live feed `npm run mm-quote -- <pool> [k] [mid]`.

What the gate covers: `vol_range` in a real transaction or CPI and the live API. The AMM must gate who can trigger
its CPI (`example_amm` allows only its keeper, set by the upgrade authority), or callers could use its subscription. Solana accounts are public, so the
raw `VolFeed` and `HourFeed` values are readable by anyone, and a simulation without signature checks can name any signer.

Trust limit: the publisher is a single key (the engine's operator). The feed shows its age and update count, the
consumer rejects stale data, and every number can be recomputed from CoinGecko data with this repo.

### For market makers: 24h bid/ask bands and data latency

Next to σ, quotes can be bounded by where the market actually traded today (`/amm`, each pool page, and
`quotes_24h` in the subscriber API):

- **DEX, per pool**: max / min / last **ask** (what takers paid buying the token) and **bid** (what they got selling),
  over a rolling 24h tape of CoinGecko pool trades (`trading_period=1d`, cursor-paged, updated incrementally with a
  2-minute overlap for late listings; CoinGecko's anomalous trades dropped). 24 of the top 25 pools have a full
  24h tape; the busiest (SOL/USDC, ~50k trades/day) is capped at 40 pages (~6 h).
- **CEX, per coin**: CoinGecko's `/coins/{id}/tickers` gives each exchange's last price and spread, not the book, so
  bid/ask = last ∓ half the spread (accurate to about half a spread), filtered to USD-quoted, live tickers with
  ≥ $50k volume within 2% of the cross-venue median. The 24h max/min of each exchange's bid and ask, and of the best
  bid / best ask across the 5 most liquid venues, come from our own samples, so they only cover the hours the
  collector has run. Optional (`--no-cex` turns it off): the deployed collector is DEX-only, since CEX quotes are
  archived separately.

The deployed collector (`app/scripts/quotes-loop.sh`, tmux session `longtail-dex` on our data host) runs every
2 min with `--no-cex --symbols SOL,PUMP,BOME,RAY,WIF,MEW,POPCAT,FARTCOIN --archive <dir>`: it keeps the 24h bands
and appends every new trade (block, time, side, USD price, base/quote amounts, wallet, anomalous flag) once to
`<dir>/<UTC date>/<pool>.jsonl`. About 13 CoinGecko calls per round (~9k/day).

**How far behind real time is CoinGecko?** (`engine/longtail/latency.py`, 15 minutes on 13 Dec 2026, 90 rounds
every 10 s, SOL, PUMP, BOME, RAY, WIF; Binance's own API and a Solana mainnet RPC as the truth):

| Data | Lag (median) |
|---|---|
| CEX tickers (`/coins/{id}/tickers`, Binance market) | last fetched 127–138 s before the request; the price matches Binance's 1-second price 110–191 s earlier (1–2 bp error there vs 8–10 bp against the live price) |
| `/simple/price` | `last_updated_at` says 22–28 s, but the aggregated price matches Binance 114–316 s earlier |
| DEX trades (`/onchain/.../trades`) | a swap is listed 1–13 s after its block (median lower–upper bounds, 186 swaps); p90 upper bound 13–21 s |

So CoinGecko's CEX prices are ~2–2.5 minutes old: fine for daily bands and sanity checks, too slow to quote
against a live order book. Its DEX trades are seconds behind the chain. Most ticker responses were CDN cache hits
(`s-maxage=60`), part of the CEX staleness. Onchain transactions on a pool that never appear as trades were all
non-swaps (oracle reads, liquidity changes) in a spot check of 12.

## How CoinGecko is used

All market data comes from the CoinGecko API (GeckoTerminal onchain endpoints), Analyst-level key:

| Endpoint | Used for |
|---|---|
| `GET /onchain/pools/megafilter` (sorted by tx count and by volume) | the pool universe: Solana pools older than 45 days, reserve ≥ $100k |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | the top pool of curated long-tail tokens (BONK, WIF, POPCAT, JUP, …) |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour` (paged with `before_timestamp`) | up to 8,000 hourly bars per pool: the vol models and the calibration |
| `GET /onchain/networks/solana/pools/{pool}` | reserve, 24 h volume, trades, FDV: slippage, wash and phantom checks |
| `GET /onchain/networks/solana/tokens/{mint}/info` | `gt_score`, mint/freeze authority, honeypot, holder distribution, dev holding, CoinGecko listing |
| `GET /onchain/networks/solana/pools/{pool}/trades?trading_period=1d` (paged with `cursor`) | rolling 24h trade tape per pool: DEX ask (taker buys) and bid (taker sells) max/min/last |
| `GET /coins/{id}/tickers?depth=true` | per-exchange last price, bid-ask spread and ±2% depth, sampled every 5 min: CEX bid/ask bands |
| `GET /simple/price`, `/coins/{id}/tickers?exchange_ids=binance` | the latency study only (how far CoinGecko lags Binance) |
| `GET /coins/{bitcoin,solana}/ohlc/range?interval=hourly` | BTC and SOL hourly realised variance for the market-corrected EWMA |

A full engine run uses several hundred calls (cached on disk; closed history pages are cached forever). The live API
(`POST /api/vol/<pool>`) calls OHLCV + pool + token info for one pool. The key stays on the server.
Everything shown is **derived analytics**; we do not redistribute raw CoinGecko data. Attribution is in the app footer.

## Results: what we found (and why it matters)

- **301 of the 399 pools** in our screen (CoinGecko megafilter: Solana, older than 45 days, reserve ≥ $100k) are
  **phantom**: 298 of them are Raydium concentrated-liquidity pools of impostor tokens (named BNB, BGB, WLD, DOT,
  ATOM, …) whose "reserve" equals the token's whole FDV (up to $15 B), with a median of 12 trades and ~$89k of
  volume. A risk feed that trusts the listed reserve would accept them as blue chips. Long Tail flags them
  (`phantom_reserve`: reserve ≥ 90% of FDV, or > $1M reserve with < 50 trades a day) and puts them in tier D.
- **Range-based estimators overstate DEX volatility 2.5–3×.** Parkinson and Garman-Klass use the hourly high/low; on
  AMM pools those extremes are set by single trades (sandwiches, big swaps that revert). Out of sample their
  variance is 2.6× and 3.1× the realised one (24 h). On a simulated random walk the same code is unbiased
  (`engine/tests`), so it is the data, not a bug. The feed uses EWMA on close-to-close returns.
- **Tails are fat.** A Gaussian ±2.576σ band holds 97.8% of 24 h moves instead of 99%. The tail multiplier
  k99 = 3.11σ is set on the design period and holds 98.6% out of sample; it, not a normal quantile, sizes the haircut.

### Calibration (hold-out, 112 pools, per-pool 60/40 time split with an h-hour embargo)

| Horizon | Model (picked on design) | ±1.96σ hit (95%) | ±k99σ hit (99%) | mean RV / mean F | pools where it beats naive | DM t vs naive (Holm p) |
|---|---|---|---|---|---|---|
| 1 h | EWMA λ=0.94 | 94.2% | 99.0% (k99=3.69) | 1.00 | 95% | −1.10 (0.78) |
| 24 h | EWMA λ=0.99 | 95.4% | 98.6% (k99=3.11) | 0.90 | 83% | −2.13 (0.30) |
| 7 d | EWMA λ=0.998 | 95.8% | 99.0% (k99=3.30) | 0.43 | 68% | −1.62 (0.74) |

Honest reading: band coverage is close to target at every horizon; the 1 h forecasts are unbiased on average and
the 24 h ones slightly high (0.90). EWMA beats the naive close-to-close baseline in most pools, but after Holm adjustment over the 9 tests the
pooled difference is **not significant at 5%**. The 7 d forecasts over-forecast on average (a few pools with extreme
early volatility dominate the mean; the median ratio is 0.74). The panel holds pools that are still liquid today, so
rug pulls are under-represented and k99 is probably optimistic for brand-new tokens. Full protocol on the
Performance page (`/calibration`) and in `engine/longtail/calibrate.py`.

### Next hour: EWMA and the market-corrected EWMA (`engine/longtail/mcewma.py`)

A second oracle estimate for the next hour, computed off-chain. Both next-hour numbers, the feed's EWMA and the
**market-corrected EWMA**, go onchain together in one `publish_hour` call to their own account (`HourFeed`, seeds
`["hour", pool]`), **only while at least one subscription is active** (the publisher counts live `Subscription`
accounts first).

- **Form:** forecast = EWMA × exp(correction). The correction, one coefficient set for every pool, uses: the token's
  last N hourly squared returns and 24 h mean relative to its EWMA; the EWMA's distance from its 7-day mean; the share
  of flat hours (|return| ≤ 10 bp) in the last 24 h; BTC's and SOL's hourly realised (Garman-Klass) variance and 24 h
  mean relative to their own 7-day level (CoinGecko hourly OHLC; candles stamped at their end are moved to the bar
  start, checked: SOL candles correlate 0.96 with a SOL/USDC pool at lag 0). With every coefficient at 0 it is the
  EWMA itself. Fitted by minimising QLIKE (a Gamma GLM, offset ln EWMA); in the fit only, the target is capped at an
  hourly log return of 0.25 (~28%), because a handful of rug/relaunch hours otherwise decide the pooled coefficients.
  A missing BTC/SOL candle counts as missing (carried forward at most 2 h); with no market input there is no
  MC-EWMA, and that pool's hour feed is skipped for the run rather than published half-empty.
- **Protocol:** per-pool 60/40 time split as above; N (lags) chosen on the design period only (12 variants, criterion:
  the median pool's QLIKE gain over EWMA); refitted daily on all data for the live feed.

| Hold-out, 112 pools, next hour | MC-EWMA | EWMA | own only |
|---|---|---|---|
| pools where it beats EWMA (QLIKE) | **85%** (sign test p 10⁻¹³, Holm) | – | 89% |
| mean QLIKE (equal weight per pool, lower = better) | −5.72 | −4.99 | −5.61 |
| realised ÷ forecast variance, median pool (1 = unbiased) | 0.94 | 1.00 | 0.95 |
| realised ÷ forecast variance, all pools summed | **1.50** | 0.99 | 1.51 |
| 95% band hit rate | 95.8% | 94.2% | 95.8% |

Honest reading: in most pools the market-corrected EWMA is the better next-hour forecast. Against the same model
without BTC/SOL it wins in 73% of pools (sign p 3·10⁻⁶, Holm; DM t −2.9), but on the previous day's data it was 60%
and not significant, so treat it as modest; the market effect is small: BTC and SOL both at 2× their weekly level raise the token's forecast variance by about 1.09×.
Three caveats. (1) The hour-by-hour DM test favours EWMA (t +9.1): in most hold-out hours only a few long-history
pools are in their hold-out, so that test mostly describes them. (2) Summed over pools, MC-EWMA forecasts too little
variance (1.50×), mainly in the wildest pools: the price of capping rug-size hours in the fit. (3) Each pool is split
at 60% of its own history but one coefficient set is fitted on all pools, so other pools' design hours overlap this
hold-out in calendar time and the BTC/SOL terms are partly fitted on hours they are scored on; a common calendar cut
is the clean test. The main feed keeps its calibrated EWMA σ. The hold-out was also used during development (log-OLS,
a GLM in levels, an uncapped fit that was unstable and inflated stale pools ~40×, the fitting cap: about 30 fits, all
listed in `model.json`), so it is not untouched.

**Tested and dropped.** Coin-specific CoinGecko news (a separate study found moves 1.2–1.3× normal size for 1–24 h
after news): given the token's recent volatility the effect reversed (fitted 0.62–0.67×; news tends to follow the
move), and applying the study's 1.25× made forecasts worse. A 24 h recursion of the hourly model lost to EWMA in most
pools. Neither is in the model.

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

```
engine/   Python: CoinGecko client + cache, vol estimators (vol.py), calibration (calibrate.py), risk rules (risk.py), AMM range and market-maker backtests (amm.py, mm.py),
          market-corrected EWMA for the next hour (mcewma.py, market.py), CLI
program/  Anchor programs vol_oracle, example_amm (sample CPI integration), example_mm (on-chain market maker) + LiteSVM tests
app/      Next.js 16: pages (risk feed with the market-maker example, pool, performance, onchain, AMMs & market makers, subscribe), /api/vol/[pool], scripts/ (init, publish, subscribe, api-client, amm-range, mm-quote)
demo/     the 60 s demo video: storyboard and renderer (render.py); the video itself is app/public/demo/long-tail-60s.mp4
docs/     screenshots, demo script
```

The TypeScript port of the estimators and risk rules (`app/lib/vol.ts`, `app/lib/risk.ts`) serves the live API; a
parity test checks it against the Python engine on real and simulated bars.

## Limits

- Centralised publisher (see above); devnet only.
- Slippage uses a constant-product formula on the listed reserve: conservative for concentrated-liquidity pools,
  and meaningless when the reserve itself is phantom (hence the flag).
- Survivorship: the calibration universe is selected on today's liquidity.
- Risk thresholds (tiers, 80% concentration, 20× turnover) are judgement calls, documented in `engine/longtail/risk.py`.

Data: [CoinGecko API](https://www.coingecko.com/en/api). Not investment advice.
