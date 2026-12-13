// Model feeds go onchain only while someone subscribes (scripts/publish.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { modelPools, shouldPublishModel } from "../scripts/publish";
import type { PoolRec } from "./types";

test("model feed is published only with an active subscription (or forced)", () => {
  assert.equal(shouldPublishModel(0, false), false);
  assert.equal(shouldPublishModel(1, false), true);
  assert.equal(shouldPublishModel(0, true), true);
  const p = (s: number | null) => ({ symbol: "X", sigma_model: { "1h": s, "24h": null } }) as unknown as PoolRec;
  const phantom = { ...p(0.02), flags: { phantom_reserve: true } } as unknown as PoolRec;
  assert.equal(modelPools([p(0.01), p(null), { symbol: "old" } as unknown as PoolRec, phantom]).length, 1);
});
