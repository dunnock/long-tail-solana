export default function Footer() {
  return (
    <footer>
      <div className="wrap">
        Market data by{" "}
        <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>{" "}
        (GeckoTerminal onchain pool OHLCV, pools, token info and holder data). Volatility forecasts, calibration, risk
        flags and haircuts are Long Tail&apos;s own analytics derived from that data. Feeds are published to the{" "}
        <code>vol_oracle</code> program on Solana devnet. Research tool, not investment advice.
      </div>
    </footer>
  );
}
