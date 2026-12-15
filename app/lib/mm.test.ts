import { test } from "node:test";
import assert from "node:assert/strict";
import { hourSigma, quote } from "./mm";
import type { HourAcc } from "./oracle";

test("quotes are log-symmetric, scale with sigma and k, and are clamped", () => {
  const q = quote(100, 50, 1);
  assert.equal(q.halfSpreadBps, 50);
  assert.ok(Math.abs(Math.log(q.ask / 100) - 0.005) < 1e-12 && Math.abs(Math.log(100 / q.bid) - 0.005) < 1e-12);
  assert.equal(quote(100, 50, 2).halfSpreadBps, 100);
  assert.equal(quote(100, 1, 1).halfSpreadBps, 5);
  assert.equal(quote(100, 10_000, 4).halfSpreadBps, 2_500);
  assert.throws(() => quote(0, 50, 1), RangeError);
});

test("a stale hour feed gives no sigma", () => {
  const h: HourAcc = { pool: "p", ewma1hBps: 40, mcEwma1hBps: 47, fittedAt: 0, updatedAt: 1_000, slot: 1, updates: 1 };
  assert.equal(hourSigma(h, 1_000 + 3600), 47);
  assert.equal(hourSigma(h, 1_000 + 3600, "ewma"), 40);
  assert.equal(hourSigma(h, 1_000 + 3 * 3600), null);
  assert.equal(hourSigma(null, 0), null);
});
