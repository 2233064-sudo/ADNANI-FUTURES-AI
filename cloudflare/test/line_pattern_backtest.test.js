import test from "node:test";
import assert from "node:assert/strict";
import { patternWalkForward, patternWalkForwardStep } from "../src/line_pattern_backtest.js";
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

test("in-flight backtests resume after analysis budget addition without changing retest behavior", () => {
  const config = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 1, minMatches: 20 };
  const candles = series(3120);
  const options = { folds: 2, decisionStepBars: 10, maxDecisions: 1 };
  const first = patternWalkForwardStep("BTC", candles, [], config, null, options);
  const validated = { ...DEFAULT_LINE_PATTERN_CONFIG, ...config };
  const previousFingerprint = JSON.stringify({
    symbol: "BTC", timeframe: validated.timeframe, folds: 2, decisionStepBars: 10,
    equity: 10000, riskPct: 1, cooldownBars: 3,
    config: Object.fromEntries(Object.entries(validated).filter(([key]) => key !== "analysisSymbolsPerTick")),
    firstTs: candles[0].ts, lastTs: candles.at(-1).ts, length: candles.length,
  });
  const oldState = { ...first.state, fingerprint: previousFingerprint };
  const resumed = patternWalkForwardStep("BTC", candles, [], config, oldState, options);
  assert.equal(resumed.state.decisionsProcessed, first.state.decisionsProcessed + 1);
  assert.equal(resumed.state.fingerprint, previousFingerprint);
});

test("in-flight legacy backtests resume with their original one-bar retest fingerprint", () => {
  const legacyConfig = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 1, minMatches: 20 };
  delete legacyConfig.retestLookbackBars;
  delete legacyConfig.analysisSymbolsPerTick;
  const candles = series(3120);
  const options = { folds: 2, decisionStepBars: 10, maxDecisions: 1 };
  const first = patternWalkForwardStep("BTC", candles, [], legacyConfig, null, options);
  const validated = { ...DEFAULT_LINE_PATTERN_CONFIG, ...legacyConfig };
  const legacyFingerprint = JSON.stringify({
    symbol: "BTC", timeframe: validated.timeframe, folds: 2, decisionStepBars: 10,
    equity: 10000, riskPct: 1, cooldownBars: 3,
    config: Object.fromEntries(Object.entries(validated).filter(([key]) => !["retestLookbackBars", "analysisSymbolsPerTick"].includes(key))),
    firstTs: candles[0].ts, lastTs: candles.at(-1).ts, length: candles.length,
  });
  const oldState = { ...first.state, fingerprint: legacyFingerprint };
  const resumed = patternWalkForwardStep("BTC", candles, [], legacyConfig, oldState, options);
  assert.equal(resumed.state.decisionsProcessed, first.state.decisionsProcessed + 1);
  assert.equal(resumed.state.fingerprint, legacyFingerprint);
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
