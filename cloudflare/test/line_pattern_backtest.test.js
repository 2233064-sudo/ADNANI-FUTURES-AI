import test from "node:test";
import assert from "node:assert/strict";
import { calculateFirstTargetPrice, patternWalkForward, patternWalkForwardStep } from "../src/line_pattern_backtest.js";
import { DEFAULT_LINE_PATTERN_CONFIG } from "../src/line_pattern_strategy.js";
import { simulate } from "../src/sim.js";

function series(n) {
  return Array.from({ length: n }, (_, i) => {
    const close = 100 + Math.sin(i * 0.11) * 2 + Math.sin(i * 0.017) * 3 + i * 0.001;
    return { ts: i * 60000, open: close - 0.1, high: close + 0.6, low: close - 0.6, close, volume: 100 };
  });
}

test("pattern walk-forward refuses a short data window", () => {
  assert.throws(() => patternWalkForward("BTC", series(2000), [], DEFAULT_LINE_PATTERN_CONFIG), /not enough candles/);
});

test("chunked walk-forward resumes to the same result as a full run", () => {
  const config = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 1, minMatches: 20, backtestStepBars: 10 };
  const candles = series(3120);
  const full = patternWalkForward("BTC", candles, [], config, { folds: 2, decisionStepBars: 10 });
  let state = null, chunk;
  do {
    chunk = patternWalkForwardStep("BTC", candles, [], config, state, {
      folds: 2, decisionStepBars: 10, maxDecisions: 2,
    });
    state = chunk.state;
  } while (!chunk.completed);
  assert.deepEqual(chunk.report.metrics, full.metrics);
  assert.deepEqual(chunk.report.folds, full.folds);
  assert.deepEqual(chunk.report.trades, full.trades);
  assert.ok(state.decisionsProcessed <= state.totalDecisions);
});

test("pattern walk-forward reports OOS folds and explicit cost assumptions without sending orders", () => {
  const config = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 1, minMatches: 20 };
  const report = patternWalkForward("BTC", series(3120), [], config, { folds: 2 });
  assert.equal(report.mode, "walk-forward-oos");
  assert.equal(report.folds.length, 2);
  assert.equal(report.assumptions.no_lookahead, true);
  assert.equal(report.assumptions.orders_sent, false);
  assert.ok(report.metrics.total_trades >= 0);
  assert.equal(report.rejection_diagnostics.accepted_trades, report.metrics.total_trades);
  assert.ok(report.rejection_diagnostics.decisions_evaluated > 0);
  assert.ok(Object.values(report.rejection_diagnostics).every((value) => Number.isFinite(value) && value >= 0));
});


test("staged TP1 is placed at the requested R multiple before the final target", () => {
  assert.equal(calculateFirstTargetPrice("LONG", 100, 98, 112, 1), 102);
  assert.equal(calculateFirstTargetPrice("SHORT", 100, 102, 88, 1.5), 97);
  assert.equal(calculateFirstTargetPrice("LONG", 100, 98, 104, null), 104);
  assert.equal(calculateFirstTargetPrice("LONG", 100, 98, 101, 1), null);
  assert.equal(calculateFirstTargetPrice("SHORT", 100, 102, 99, 1), null);
});

test("walk-forward validates staged TP1 R against the minimum final target R", () => {
  const config = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 1, minMatches: 20 };
  assert.throws(() => patternWalkForward("BTC", series(3120), [], config, { folds: 2, firstTargetR: 2.5 }), /firstTargetR/);
  const report = patternWalkForward("BTC", series(3120), [], config, { folds: 2, firstTargetR: 1 });
  assert.equal(report.assumptions.first_target_r, 1);
});


test("staged TP1 uses stop-first conservative handling when TP1 and breakeven share a candle", () => {
  const result = simulate("LONG", 100, 98, 102, 106, 0, [
    { ts: 60000, open: 100, high: 107, low: 99.5, close: 105 },
  ], 10, { fee: 0, slipBps: 0, sameBarBreakevenAfterTp1: true });
  assert.equal(result.status, "TP1_BE");
  assert.equal(result.result_r, 0.5);
  assert.deepEqual(result.events.map((x) => x.event), ["TP1", "BREAKEVEN"]);
});


test("staged TP2 is not credited on the same OHLC candle as TP1 when breakeven is untouched", () => {
  const result = simulate("LONG", 100, 98, 102, 106, 0, [
    { ts: 60000, open: 100, high: 107, low: 100.2, close: 105 },
    { ts: 120000, open: 105, high: 107, low: 104, close: 106 },
  ], 10, { fee: 0, slipBps: 0, sameBarBreakevenAfterTp1: true });
  assert.equal(result.status, "TP1_TP2");
  assert.equal(result.exit_ts, 120000);
  assert.deepEqual(result.events.map((x) => x.event), ["TP1", "TP2"]);
});
