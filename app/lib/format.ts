const ok = (x: number | null | undefined): x is number => x !== null && x !== undefined && Number.isFinite(x);

export const pct = (x: number | null | undefined, d = 1) => (ok(x) ? `${(x * 100).toFixed(d)}%` : "–");
export const usd = (x: number | null | undefined) => {
  if (!ok(x)) return "–";
  const a = Math.abs(x);
  if (a >= 1e9) return `$${(x / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(x / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(x / 1e3).toFixed(1)}k`;
  return `$${x.toFixed(2)}`;
};
export const price = (x: number | null | undefined) => {
  if (!ok(x)) return "–";
  if (x >= 1) return `$${x.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return `$${x.toPrecision(4)}`;
};
export const ago = (ts: number) => {
  const s = Math.floor(Date.now() / 1000 - ts);
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 172800) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
export const fixed = (x: number | null | undefined, d = 2) => (ok(x) ? x.toFixed(d) : "–");
