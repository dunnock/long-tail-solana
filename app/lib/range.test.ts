import { test } from "node:test";
import assert from "node:assert/strict";
import { computeRange, rangeBounds } from "./range";

const p = (o: Partial<Parameters<typeof computeRange>[1]> = {}) =>
  ({ horizon: 1, k_x100: 200, min_half_width_bps: 100, max_half_width_bps: 5000, tick_spacing: 1, ...o });

test("matches the Rust compute_range cases", () => {
  assert.deepEqual(computeRange(650, p()), { halfWidthBps: 1300, tickHalfWidth: 1301 });
  assert.deepEqual(computeRange(650, p({ tick_spacing: 8 })), { halfWidthBps: 1300, tickHalfWidth: 1304 });
  assert.deepEqual(computeRange(400, p({ tick_spacing: 8 })), { halfWidthBps: 800, tickHalfWidth: 808 });
  assert.deepEqual(computeRange(1200, p({ tick_spacing: 8 })), { halfWidthBps: 2400, tickHalfWidth: 2408 });
  assert.equal(computeRange(10, p()).halfWidthBps, 100); // floor
  assert.equal(computeRange(9000, p()).halfWidthBps, 5000); // cap
  assert.throws(() => computeRange(100, p({ horizon: 3 })), /BadRangeParams/);
  assert.throws(() => computeRange(100, p({ k_x100: 70_000 })), RangeError); // would wrap as u16
  assert.throws(() => computeRange(4_000_000_000, p({ max_half_width_bps: 4_000_000_000 })), /Overflow/);
});

test("tick half-width covers the bps half-width", () => {
  for (const s of [5, 77, 650, 2499]) {
    const r = computeRange(s, p());
    assert.ok(r.tickHalfWidth * Math.log(1.0001) >= r.halfWidthBps / 10_000 - 1e-12);
  }
  const b = rangeBounds(100, 1300);
  assert.ok(Math.abs(Math.log(b.upper / 100) - 0.13) < 1e-12 && Math.abs(Math.log(100 / b.lower) - 0.13) < 1e-12);
});
