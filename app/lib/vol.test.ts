// Parity: the TS port must reproduce the Python engine (fixture from engine/tests/make_parity_fixture.py).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { latestSigma, toBars } from "./vol";
import { poolFlags, flagsMask, haircut, tier } from "./risk";

const fx = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "parity.json"), "utf8"));

for (const c of fx.cases) {
  test(`sigma parity: ${c.name}`, () => {
    const got = latestSigma(toBars(c.rows));
    for (const hz of Object.keys(c.expected)) {
      for (const m of Object.keys(c.expected[hz])) {
        const e = c.expected[hz][m], g = got[hz as "1h"][m as "ewma"];
        if (e === null) assert.equal(g, null, `${hz}/${m}`);
        else assert.ok(g !== null && Math.abs(g / e - 1) < 1e-9, `${hz}/${m}: ts ${g} vs py ${e}`);
      }
    }
  });
}

test("risk parity", () => {
  const r = fx.risk;
  const rf = poolFlags(r.pool, r.info, r.age_days);
  for (const [k, v] of Object.entries(r.flags)) assert.equal(rf.flags[k], v, k);
  assert.equal(flagsMask(rf.flags), r.mask);
  assert.ok(Math.abs(haircut(0.08, 3.4, 2_500_000, 10_000)! - r.haircut) < 1e-12);
  assert.equal(tier(0.08, 2_500_000, rf.flags), r.tier);
});
