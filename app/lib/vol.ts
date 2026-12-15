// TypeScript port of engine/longtail/vol.py (live path of the gated API).
// Parity with the Python engine is checked by lib/vol.test.ts on a fixture the engine writes.

export const HORIZONS = { "1h": 1, "24h": 24, "7d": 168 } as const;
export type Horizon = keyof typeof HORIZONS;
export const WINDOW: Record<Horizon, number> = { "1h": 24, "24h": 168, "7d": 720 };
export const LAMBDA: Record<Horizon, number> = { "1h": 0.94, "24h": 0.99, "7d": 0.998 };
export const MODELS = ["ewma", "cc", "park", "gk"] as const;
export type Model = (typeof MODELS)[number];
export const FLOOR_PER_HOUR = 1e-6;
const LN2 = Math.log(2);

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };

/** CoinGecko ohlcv_list rows (newest first) -> complete hourly grid, empty hours flat at the previous close. */
export function toBars(rows: number[][], untilHour?: number): Bar[] {
  const seen = new Map<number, Bar>(), visited = new Set<number>();
  for (const [t, o, h, l, c, v] of rows) {
    if (visited.has(t)) continue; // keep the first row per hour, like pandas drop_duplicates
    visited.add(t);
    if (o > 0 && h > 0 && l > 0 && c > 0) seen.set(t, { t, o, h, l, c, v });
  }
  const ts = [...seen.keys()].sort((a, b) => a - b);
  if (!ts.length) return [];
  const end = untilHour ?? ts[ts.length - 1];
  const out: Bar[] = [];
  let prev = seen.get(ts[0])!;
  for (let t = ts[0]; t <= end; t += 3600) {
    const b = seen.get(t);
    if (b) { out.push(b); prev = b; }
    else out.push({ t, o: prev.c, h: prev.c, l: prev.c, c: prev.c, v: 0 });
  }
  return out;
}

export type BarVar = { r: number; cc: number; park: number; gk: number };

export function barVariances(bars: Bar[]): BarVar[] {
  const out: BarVar[] = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], cp = bars[i - 1].c;
    const r = Math.log(b.c / cp), hl = Math.log(b.h / b.l), co = Math.log(b.c / b.o), gap = Math.log(b.o / cp);
    out.push({
      r, cc: r * r, park: (hl * hl) / (4 * LN2),
      gk: Math.max(0, 0.5 * hl * hl - (2 * LN2 - 1) * co * co) + gap * gap,
    });
  }
  return out;
}

function ewmaLast(x: number[], lam: number, warmup: number): number | null {
  if (x.length < warmup) return null;
  let s = x.slice(0, warmup).reduce((a, b) => a + b, 0) / warmup;
  for (const v of x) s = lam * s + (1 - lam) * v;
  return s;
}

function meanLast(x: number[], w: number): number | null {
  if (x.length < w) return null;
  let s = 0;
  for (let i = x.length - w; i < x.length; i++) s += x[i];
  return s / w;
}

/** Latest sigma (fraction of price over the horizon) per horizon and model. */
export function latestSigma(bars: Bar[]): Record<Horizon, Record<Model, number | null>> {
  const bv = barVariances(bars);
  const out = {} as Record<Horizon, Record<Model, number | null>>;
  for (const hz of Object.keys(HORIZONS) as Horizon[]) {
    const h = HORIZONS[hz], w = WINDOW[hz];
    const floor = FLOOR_PER_HOUR * h;
    const f = (v: number | null) => (v === null ? null : Math.sqrt(Math.max(v * h, floor)));
    out[hz] = {
      ewma: f(ewmaLast(bv.map((b) => b.cc), LAMBDA[hz], Math.min(w, 168))),
      cc: f(meanLast(bv.map((b) => b.cc), w)),
      park: f(meanLast(bv.map((b) => b.park), w)),
      gk: f(meanLast(bv.map((b) => b.gk), w)),
    };
  }
  return out;
}

export const annualise = (sigma: number, hz: Horizon) => sigma * Math.sqrt((24 * 365) / HORIZONS[hz]);
