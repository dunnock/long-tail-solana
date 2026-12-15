# Long Tail: the storm-to-sunshine demo

**Upload:** [`../app/public/demo/long-tail-60s.mp4`](../app/public/demo/long-tail-60s.mp4)

60 seconds, 1080 × 1080, 30 fps. H.264 / yuv420p video, AAC stereo audio, fast-start MP4. Approximately 6.4 MB. The homepage embeds the same file with native playback controls and no automatic download or playback.

The original vector animation includes burned-in text, an original synthesized soundtrack, rain, wind and surf. No voiceover or external stock assets are required. The story is understandable with the sound off.

[Storyboard](storyboard.jpg) · [Poster](../app/public/demo/poster.png) · [Editable renderer](render.py)

The square poster uses the happy beach scene: blue sky, yellow sunshine, the AMM with sunglasses and a cocktail, and a visible CoinGecko data credit. It is also the homepage video cover. The renderer composes it directly from the film's editable vector scene.

## Story

| Time | Picture and message |
| --- | --- |
| 0–7s | “Less sting. More edge.” +1.8 bp/hour market-maker backtest improvement. Rain and wind hit a worried AMM character. Comparison and cost assumptions appear on screen. |
| 7–15s | “Markets get rough. AMMs feel it.” Price leaves a static liquidity range. |
| 15–22s | The Long Tail volatility contract arrives, with a prominent “Market data from CoinGecko” credit. As the AMM smiles at 18s, clouds disappear and the palette changes to blue sky, yellow sunshine and light panels. |
| 22–29s | “CoinGecko data. A range that adapts.” Animated flow: CoinGecko market data → Long Tail forecasts → adaptive AMM. One `vol_range(pool)` call converts forecast sigma into AMM ticks. |
| 29–37s | The illustrative 24h forecast moves from 4% to 12% and back. The range half-width changes from ±808 to ±2,408 ticks and back. |
| 37–43s | Evidence: +1.8 bp/hour for market-maker quotes; separately, +0.6 percentage points more hourly closes in AMM range. Assumptions remain visible. |
| 43–51s | “Forecast the weather. Find your calm.” The AMM relaxes on a beach with sunglasses and a cocktail. |
| 51–54s | The sun moves to the centre and becomes the Solana mark. |
| 54–60s | A light end card: “LONG TAIL / HACKATHON”, “Volatility-aware liquidity. Built on Solana.” Website and prominent “Market data from CoinGecko” credit. |

The light theme stays through the charts, evidence, beach and closing title. Rain fades out with the sky transition, and the score brightens when the AMM becomes happy.

## Evidence behind the opening claim

The film and homepage use the repository's published backtests, not invented returns:

- `app/public/data/mm.json`, `by_k["1.0"].vs["mc_ewma:fixed"].mean_gain_bps`: **1.76043**, displayed as **+1.8 bp/hour**. P&L per hour per unit quoted, across 112 pools, ±1σ quotes, compared with fixed quotes of the same average width, at 10 bp per fill. Both strategies lost money: −7.63985 vs −9.40028 bp/hour. This is a market-maker loss reduction, not an AMM yield claim.
- `app/public/data/amm.json`, `by_k["2.0"].vs_static_eq.in_range_diff`: **0.00568607**, displayed as **+0.6 pp**. AMM hourly closes in range, compared with a static range with equal liquidity per dollar, daily recentering at ±2σ24h. This backtest excludes impermanent loss, gas and recentering swaps.
- `program/programs/example_amm/tests/test_amm.rs`: the 4% and 12% volatility examples, k = 2 and tick spacing = 8, produce ±808 and ±2,408 ticks.

The weather is a visual metaphor. The range chart is an illustration, not a recorded transaction or a promise to eliminate market risk. The closing site is the project's published URL from its README; the film and homepage describe a devnet product.

## Rebuild

Requires Python 3, `pycairo`, `numpy`, `Pillow`, FFmpeg with libx264/AAC support, and the Lato / DejaVu Sans Mono system fonts. The renderer uses deterministic seeds for all weather and audio effects.

```sh
python3 demo/render.py --preview  # storyboard, individual frames, homepage poster
python3 demo/render.py            # also render the final 60-second MP4
```

The headline benefit is read from the published MM JSON at render time. If the underlying backtests change, review both the homepage copy and the film's assumptions before publishing a new version. Homepage statistics update from the published feed; its initial +1.8 bp/hour figure matches this film's snapshot.

## Suggested post

> Less sting. More edge. 🌧️ → ☀️
>
> Long Tail brings volatility-aware AMM ranges and maker quotes to Solana.
>
> +1.8 bp/hour vs fixed quotes in our maker backtest: 112 pools, ±1σ, 10 bp/fill. Both lost money; ours lost less.
>
> Forecast the weather. Find your calm.

Attach the MP4. Add the project link in a reply if desired.
