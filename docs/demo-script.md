# 3-minute demo script

Record at 1366×860, devnet wallet (Phantom) with ~0.2 devnet SOL. Times are targets.

| t | Screen | Say |
|---|---|---|
| 0:00–0:20 | Risk feed, top | "Pyth prices the majors. If you lend against, list, or LP a long-tail Solana token, you need to know how far it can move, whether the liquidity is real, and whether the token can be minted or frozen. Long Tail publishes that, onchain, from CoinGecko data." |
| 0:20–0:45 | Click **Phantom / wash** filter | "First surprise: 301 of the 399 pools in our CoinGecko screen are phantom. Impostor BNB, WLD, DOT tokens whose 'reserve' equals their whole FDV, up to fifteen billion dollars, with a dozen trades a day. A naive feed calls these blue chips. We flag them and put them in tier D." |
| 0:45–1:15 | Back to **Real pools**, open POPCAT | "For real pools: sigma for 1 hour, 24 hours, 7 days; a collateral haircut for a 24-hour liquidation of 10k; slippage at size; mint and freeze authority, holder concentration and GeckoTerminal score. On the right, the forecast known at each hour against what actually happened over the next 24 hours." |
| 1:15–1:50 | **Calibration** | "Are the numbers right? Every forecast uses only past data; each pool's history is split, and the hold-out is scored once. 95.0% of 24-hour moves land inside ±1.96 sigma. Gaussian 99% bands fail, so the haircut uses k99 = 3.3 sigma, fitted on the design period, which holds 98.7% out of sample. And high-low estimators overstate DEX volatility three to four times: wicks from single trades. We publish EWMA." |
| 1:50–2:20 | **Onchain** → run **Simulate** quote on SOL, then on a tier-D pool | "The feed lives in a Solana program: one VolFeed PDA per pool. Any lending program can read it. Our own quote instruction is the reference consumer: 100k of SOL collateral gives this max borrow; a tier-D pool or a stale feed is refused." |
| 2:20–2:50 | **Subscribe & API** → Subscribe 1 day (Phantom approve) → back to POPCAT → **Sign & recompute** | "Access to the live API is a subscription PDA: pay SOL into the program, expiry is onchain, no bot custody. The API checks a wallet signature and that PDA, pulls fresh CoinGecko data and recomputes any pool, even ones outside our list." |
| 2:50–3:00 | README / footer | "Data from the CoinGecko API, analytics and program are ours, code and calibration are public. Long Tail." |
