"use client";
import type { QuoteRec } from "@/lib/types";
import { usd, fixed } from "@/lib/format";

/** 5 significant digits: bid/ask bands differ in the 4th digit, so the compact price format would hide them. */
export const px = (x: number | null | undefined) => (x === null || x === undefined ? "–" : `$${Number(x.toPrecision(5))}`);

const hm = (t: number) => new Date(t * 1000).toISOString().slice(11, 16);
const bps = (a: number, b: number) => `${fixed((a / b - 1) * 1e4, 0)} bp`;

/** 24h ask/bid bands for one pool: DEX (CoinGecko trades) and, when collected, CEX (sampled CoinGecko tickers). */
export function QuoteBands({ q, generatedAt }: { q: QuoteRec; generatedAt: number }) {
  const d = q.dex, c = q.cex;
  return (
    <div className="grid g2">
      <div className="panel">
        <h3>DEX, this pool: 24h ask / bid (UTC)</h3>
        {d.ask || d.bid ? (
          <div className="tablewrap"><table>
            <thead><tr><th></th><th className="num">max</th><th className="num">min</th><th className="num">last</th></tr></thead>
            <tbody>
              {(["ask", "bid"] as const).map((k) => {
                const s = d[k];
                return s ? (
                  <tr key={k}>
                    <td>{k === "ask" ? "Ask (taker buys)" : "Bid (taker sells)"}</td>
                    <td className="num">{px(s.max)} <span className="muted small" style={{ display: "block" }}>{hm(s.max_t)}</span></td>
                    <td className="num">{px(s.min)} <span className="muted small" style={{ display: "block" }}>{hm(s.min_t)}</span></td>
                    <td className="num">{px(s.last)}</td>
                  </tr>
                ) : <tr key={k}><td>{k}</td><td colSpan={3} className="muted">no trades</td></tr>;
              })}
            </tbody>
          </table></div>
        ) : <p className="muted">{d.error ?? "No trades in the window."}</p>}
        <p className="muted small">
          AMMs have no book: the ask is what takers paid to buy, the bid what they got for selling, per CoinGecko trade
          (anomalous trades dropped). {d.ask?.n ?? 0} buys and {d.bid?.n ?? 0} sells over {fixed(d.covers_hours, 1)} h
          {d.complete_24h ? "" : " (tape shorter than 24h: the pool trades too often for the page budget)"}; as of {hm(generatedAt)} UTC.
        </p>
      </div>
      {c && <div className="panel">
        <h3>CEX, {q.coin_id ?? "not listed"}: 24h best bid / ask</h3>
        {c?.best_bid && c.best_ask ? (
          <>
            <div className="tablewrap"><table>
              <thead><tr><th></th><th className="num">max</th><th className="num">min</th><th className="num">now</th></tr></thead>
              <tbody>
                <tr><td>Best ask</td><td className="num">{px(c.best_ask.max)} <span className="muted small" style={{ display: "block" }}>{c.best_ask.max_venue}</span></td><td className="num">{px(c.best_ask.min)} <span className="muted small" style={{ display: "block" }}>{c.best_ask.min_venue}</span></td><td className="num">{px(c.best_ask.last)}</td></tr>
                <tr><td>Best bid</td><td className="num">{px(c.best_bid.max)} <span className="muted small" style={{ display: "block" }}>{c.best_bid.max_venue}</span></td><td className="num">{px(c.best_bid.min)} <span className="muted small" style={{ display: "block" }}>{c.best_bid.min_venue}</span></td><td className="num">{px(c.best_bid.last)}</td></tr>
              </tbody>
            </table></div>
            <details className="mt">
              <summary className="small muted">By exchange (bid / ask range over the window)</summary>
              <div className="tablewrap">
                <table>
                  <thead><tr><th>Exchange</th><th className="num">bid min–max</th><th className="num">ask min–max</th><th className="num">spread</th><th className="num">vol 24h</th></tr></thead>
                  <tbody>
                    {c.exchanges?.map((e) => (
                      <tr key={e.name}><td>{e.name}</td><td className="num">{px(e.bid_min)}–{px(e.bid_max)}</td><td className="num">{px(e.ask_min)}–{px(e.ask_max)}</td><td className="num">{e.spread_pct === null ? "–" : `${fixed(e.spread_pct, 3)}%`}</td><td className="num">{usd(e.vol_usd)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
            <p className="muted small">
              CoinGecko gives each exchange&apos;s last price and spread, not the book: bid/ask = last ∓ half the spread,
              accurate to about half a spread. Best bid/ask across the 5 most liquid venues; consolidated spread now{" "}
              {c.consolidated_spread_bps == null ? "–" : `${fixed(c.consolidated_spread_bps, 1)} bp`}
              {c.consolidated_spread_bps != null && c.consolidated_spread_bps < 0 ? " (crossed: mostly estimation noise)" : ""}.
              {" "}{c.samples} samples over {fixed(c.covers_hours ?? 0, 1)} h
              {(c.covers_hours ?? 0) < 23 ? ": the 24h extremes fill in as the collector keeps sampling" : ""}.
              {d.ask && c.best_bid ? <> DEX last ask vs CEX best bid: {bps(d.ask.last, c.best_bid.last)}.</> : null}
            </p>
          </>
        ) : <p className="muted">{c?.error ?? "No CEX market for this token on CoinGecko."}</p>}
      </div>}
    </div>
  );
}
