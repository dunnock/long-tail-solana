// Hour feeds go onchain only while someone subscribes (scripts/publish.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { hourPools, shouldPublishModel } from "../scripts/publish";
import type { PoolRec } from "./types";

test("hour feed is published only with an active subscription (or forced), for real pools with both sigmas", () => {
  assert.equal(shouldPublishModel(0, false), false);
  assert.equal(shouldPublishModel(1, false), true);
  assert.equal(shouldPublishModel(0, true), true);
  const p = (e: number | null, m: number | null) => ({ symbol: "X", sigma_1h_ewma: e, sigma_1h_mc_ewma: m }) as unknown as PoolRec;
  const phantom = { ...p(0.02, 0.02), flags: { phantom_reserve: true } } as unknown as PoolRec;
  assert.equal(hourPools([p(0.01, 0.008), p(0.01, null), p(null, 0.01), { symbol: "old" } as unknown as PoolRec, phantom]).length, 1);
});
