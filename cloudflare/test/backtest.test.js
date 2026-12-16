import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { backtest, optimise, walkForward } from "../src/backtest.js";
import { MIN_BARS } from "../src/engine.js";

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

test("backtest excludes the first 300 warm-up candles from evaluation", () => {
  const r = backtest("XBTUSDTM", "1h", c1, { "4h": c4 }, exp.funding, exp.snapshot, { window: 300, start: 300 });
  assert.equal(r.metrics.bars_evaluated, c1.length - 301);
  assert.ok(r.trades.every((trade) => trade.bar_index >= 300));
});

test("walk-forward trades never exit beyond their own OOS fold", () => {
  const folds = 3;
  const r = walkForward("XBTUSDTM", "1h", c1, { "4h": c4 }, exp.funding, exp.snapshot, { folds, start: 300 });
  assert.equal(r.folds.length, folds);
  const firstBar = Math.max(MIN_BARS, 300);
  const allBars = c1.length - 2 - firstBar + 1;
  const seg = Math.floor(allBars / folds);
  for (const trade of r.trades) {
    const foldEndExclusive = trade.fold < folds - 1
      ? firstBar + (trade.fold + 1) * seg
      : c1.length;
    const lastAllowedTs = c1[foldEndExclusive - 1].ts;
    assert.ok(trade.exit_ts <= lastAllowedTs, `trade crossed fold ${trade.fold} boundary`);
    assert.ok(trade.entry_ts < trade.exit_ts);
  }
  assert.ok(r.trades.every((trade) => trade.oos === true));
});

test("optimizer returns no candidate when every grid point misses minTrades", () => {
  const [best, tried] = optimise(c1, [], exp.snapshot.settings, exp.funding, "1h",
    { min_score: [10, 20] }, 5);
  assert.equal(best, null);
  assert.equal(tried.length, 2);
});
