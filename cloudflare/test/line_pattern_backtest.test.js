import test from "node:test";
import assert from "node:assert/strict";
import { calculateFirstTargetPrice, patternWalkForward, patternWalkForwardStep, mirroredReverseLevels } from "../src/line_pattern_backtest.js";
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
    { ts: 60000, open: 100, high: 103, low: 99.5, close: 101 },
  ], 10, { fee: 0, slipBps: 0, sameBarBreakevenAfterTp1: true });
  assert.equal(result.status, "TP1_BE");
  assert.equal(result.result_r, 0.5);
  assert.deepEqual(result.events.map((x) => x.event), ["TP1", "BREAKEVEN"]);
});

import { higherTimeframeRegimeFeatures, higherTimeframeRegimeRejections } from "../src/line_pattern_backtest.js";
test("4h regime uses only candles fully closed at the 1h decision timestamp", () => {
  const h = 4 * 60 * 60 * 1000;
  const candles = Array.from({ length: 70 }, (_, i) => {
    const close = 100 + i * 0.5;
    return { ts: i * h, open: close - 0.1, high: close + 0.2, low: close - 0.2, close, volume: 100 };
  });
  const before = higherTimeframeRegimeFeatures(candles, "4h", 69 * h + 3 * 60 * 60 * 1000);
  const after = higherTimeframeRegimeFeatures(candles, "4h", 70 * h);
  assert.equal(before.closedBars, 69);
  assert.equal(after.closedBars, 70);
  assert.equal(before.lastClosedTs, candles[68].ts);
  assert.equal(after.lastClosedTs, candles[69].ts);
  assert.deepEqual(higherTimeframeRegimeRejections(null, "LONG", { mode: "alignment_slope" }), ["higher_timeframe_data_unavailable"]);
});
test("4h regime gate rejects entries against completed higher-timeframe trend", () => {
  const h = 4 * 60 * 60 * 1000;
  const candles = Array.from({ length: 70 }, (_, i) => {
    const close = 200 - i * 0.5;
    return { ts: i * h, open: close + 0.1, high: close + 0.2, low: close - 0.2, close, volume: 100 };
  });
  const features = higherTimeframeRegimeFeatures(candles, "4h", 70 * h);
  assert.equal(features.regime, "BEAR");
  assert.deepEqual(higherTimeframeRegimeRejections(features, "LONG", { mode: "alignment_slope" }), ["higher_timeframe_regime_not_aligned"]);
  assert.deepEqual(higherTimeframeRegimeRejections(features, "SHORT", { mode: "alignment_slope" }), []);
  assert.deepEqual(higherTimeframeRegimeRejections(features, "LONG", null), []);
});


test("mirrored reverse levels accept a single target when TP1 equals TP2", async () => {
  const { mirroredReverseLevels } = await import("../src/line_pattern_backtest.js");
  const levels = mirroredReverseLevels("LONG", 100, 98, 106, 106, false);
  assert.deepEqual(levels, { direction: "SHORT", stopLoss: 102, takeProfit: 94, tp1: 94 });
});

test("mirrored reverse levels preserve a genuinely staged TP1", async () => {
  const { mirroredReverseLevels } = await import("../src/line_pattern_backtest.js");
  const levels = mirroredReverseLevels("LONG", 100, 98, 110, 104, true);
  assert.deepEqual(levels, { direction: "SHORT", stopLoss: 102, takeProfit: 90, tp1: 96 });
  assert.ok(levels.takeProfit < levels.tp1 && levels.tp1 < 100 && 100 < levels.stopLoss);
});

test("mirrored reverse levels reject malformed or incorrectly ordered levels", async () => {
  const { mirroredReverseLevels } = await import("../src/line_pattern_backtest.js");
  assert.equal(mirroredReverseLevels("LONG", 100, 98, 106, 104, false), null);
  assert.equal(mirroredReverseLevels("LONG", 100, 98, 110, 112, true), null);
  assert.equal(mirroredReverseLevels("LONG", 50, 100, 120, 120, false), null);
});


test("directional research modes validate and mirror the full risk geometry", () => {
  const levels = mirroredReverseLevels("LONG", 100, 98, 106, 106, false);
  assert.deepEqual(levels, { direction: "SHORT", stopLoss: 102, takeProfit: 94, tp1: 94 });
  const config = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 1, minMatches: 20 };
  assert.throws(() => patternWalkForward("BTC", series(3120), [], config, { folds: 2, directionMode: "invalid" }), /unsupported directionMode/);
});


test("quality filter supports a maximum directional momentum threshold for fade research", async () => {
  const { entryQualityRejections } = await import("../src/line_pattern_backtest.js");
  const features = {
    trendAligned: false, bodyFraction: 0.5, directionalCloseLocation: 0.7,
    opposingWickFraction: 0.2, extensionAtr: 0.5, volumeRatio: 1,
    momentum3Atr: 0.15,
  };
  assert.deepEqual(entryQualityRejections(features, { maxMomentumAtr: 0 }), [
    "momentum_too_positive_for_fade",
  ]);
  assert.deepEqual(entryQualityRejections({ ...features, momentum3Atr: -0.1 }, { maxMomentumAtr: 0 }), []);
});
