// TS mirror of vol_oracle::compute_range (program/programs/vol_oracle/src/instructions/vol_range.rs).
// half-width w (bps) = ceil(sigma_bps * k_x100 / 100), clamped to [min, max];
// ticks = ceil(w * 1.00005) (1 tick = ln 1.0001 = 0.99995 bp of log price), rounded up to tick_spacing.
// The range is symmetric in log price: [P e^-w, P e^+w].
import type { RangeParams } from "./oracle";

const ceilDiv = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;

export function computeRange(sigmaBps: number, p: RangeParams): { halfWidthBps: number; tickHalfWidth: number } {
  const fits = (v: number, bits: number) => Number.isInteger(v) && v >= 0 && v < 2 ** bits; // Rust types: u8/u16/u32
  if (!(fits(sigmaBps, 32) && fits(p.horizon, 8) && fits(p.k_x100, 16) && fits(p.tick_spacing, 16)
    && fits(p.min_half_width_bps, 32) && fits(p.max_half_width_bps, 32)))
    throw new RangeError("value out of range for its onchain type");
  if (!(p.horizon <= 2 && p.k_x100 > 0 && p.tick_spacing > 0 && p.min_half_width_bps <= p.max_half_width_bps))
    throw new Error("BadRangeParams");
  const raw = ceilDiv(BigInt(sigmaBps) * BigInt(p.k_x100), BigInt(100));
  const half = raw < BigInt(p.min_half_width_bps) ? BigInt(p.min_half_width_bps)
    : raw > BigInt(p.max_half_width_bps) ? BigInt(p.max_half_width_bps) : raw;
  const ticks = ceilDiv(half * BigInt(1_000_050), BigInt(1_000_000));
  const sp = BigInt(p.tick_spacing);
  const t = ceilDiv(ticks, sp) * sp;
  if (t > BigInt(2 ** 31 - 1)) throw new Error("Overflow"); // Rust: i32::try_from fails
  return { halfWidthBps: Number(half), tickHalfWidth: Number(t) };
}

/** Price bounds of a log-symmetric range around `price` for a half-width in bps of log price. */
export const rangeBounds = (price: number, halfWidthBps: number) => {
  const m = Math.exp(halfWidthBps / 10_000);
  return { lower: price / m, upper: price * m };
};
