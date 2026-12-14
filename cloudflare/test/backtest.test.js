import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { backtest, walkForward } from "../src/backtest.js";

const root = new URL("../../", import.meta.url);
const fx = JSON.parse(readFileSync(new URL("tests/fixtures/xbtusdtm_real.json", root)));
const exp = JSON.parse(readFileSync(new URL("cloudflare/test/expected_bt.json", root)));
const C = (rows) => rows.map((r) => ({ ts: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], turnover: r[6] || 0 }));
const c1 = C(fx["1h"]), c4 = C(fx["4h"]);

function deepClose(a, b, path = "") {
  if (typeof a === "number" && typeof b === "number") { assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)), `${path}: ${a} vs ${b}`); return; }
  if (a === null || b === null || typeof a !== "object") { assert.deepEqual(a, b, path); return; }
  if (Array.isArray(a)) { assert.equal(a.length, b.length, `${path} length`); a.forEach((x, i) => deepClose(x, b[i], `${path}[${i}]`)); return; }
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${path} keys`);
  for (const k of Object.keys(a)) deepClose(a[k], b[k], `${path}.${k}`);
}

test("backtest matches Python reference exactly", () => {
  const t0 = performance.now();
  const r = backtest("XBTUSDTM", "1h", c1, { "4h": c4 }, exp.funding, exp.snapshot);
  console.log(`backtest ${r.metrics.bars_evaluated} bars in ${(performance.now() - t0).toFixed(0)} ms, trades ${r.metrics.total_trades}`);
  deepClose(r, exp.backtest, "bt");
});

test("walk-forward matches Python reference exactly", () => {
  const r = walkForward("XBTUSDTM", "1h", c1, { "4h": c4 }, exp.funding, exp.snapshot, { folds: 3 });
  deepClose(r, exp.walk_forward, "wf");
});
