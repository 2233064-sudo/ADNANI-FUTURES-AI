import test from "node:test";
import assert from "node:assert/strict";
import { patternWalkForward } from "../src/line_pattern_backtest.js";
import { DEFAULT_LINE_PATTERN_CONFIG } from "../src/line_pattern_strategy.js";

function series(n) {
  return Array.from({ length: n }, (_, i) => {
    const close = 100 + Math.sin(i * 0.11) * 2 + Math.sin(i * 0.017) * 3 + i * 0.001;
    return { ts: i * 60000, open: close - 0.1, high: close + 0.6, low: close - 0.6, close, volume: 100 };
  });
}

test("pattern walk-forward refuses a short data window", () => {
  assert.throws(() => patternWalkForward("BTC", series(2000), [], DEFAULT_LINE_PATTERN_CONFIG), /not enough candles/);
});

test("pattern walk-forward reports OOS folds and explicit cost assumptions without sending orders", () => {
  const config = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 1, minMatches: 20 };
  const report = patternWalkForward("BTC", series(3120), [], config, { folds: 2 });
  assert.equal(report.mode, "walk-forward-oos");
  assert.equal(report.folds.length, 2);
  assert.equal(report.assumptions.no_lookahead, true);
  assert.equal(report.assumptions.orders_sent, false);
  assert.ok(report.metrics.total_trades >= 0);
});
