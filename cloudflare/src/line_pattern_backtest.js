// Walk-forward, out-of-sample validation for the isolated Lines + Bars Pattern strategy.
// Each decision sees only the trailing closed history window. Future candles are passed only
// to the execution simulator after a signal has been frozen.
import { analyzeLinePattern, validateLinePatternConfig, calculateNetRR } from "./line_pattern_strategy.js";
import { simulate } from "./sim.js";
import { metrics } from "./metrics.js";
import { tfMs } from "./kucoin.js";

const configBacktestFolds = (cfg) => Number(cfg?.backtestFolds || 4);

function foldBounds(warmup, usable, folds, fold) {
  return {
    start: warmup + Math.floor(usable * (fold + 1) / (folds + 1)),
    end: warmup + Math.floor(usable * (fold + 2) / (folds + 1)),
  };
}

/**
 * Advance a persisted walk-forward simulation by a bounded number of decisions.
 * The Worker can call this on successive cron ticks so a large 5,000-bar scan
 * never monopolizes one invocation's CPU budget.
 */
export function patternWalkForwardStep(symbol, candles, funding = [], inputConfig = {}, stateInput = null, {
  folds = configBacktestFolds(inputConfig), equity = 10000, riskPct = 1, cooldownBars = 3,
  decisionStepBars = inputConfig.backtestStepBars || 5, maxDecisions = 3, progress = null,
} = {}) {
  const config = validateLinePatternConfig(inputConfig);
  if (!Number.isInteger(decisionStepBars) || decisionStepBars < 1 || decisionStepBars > 60) throw new Error("decisionStepBars must be an integer from 1 to 60");
  if (!Number.isInteger(folds) || folds < 2 || folds > 10) throw new Error("folds must be between 2 and 10");
  if (!Number.isInteger(maxDecisions) || maxDecisions < 1 || maxDecisions > 20) throw new Error("maxDecisions must be an integer from 1 to 20");
  if (!Array.isArray(candles) || candles.length < config.historyBars + folds * 20) {
    throw new Error(`not enough candles: need at least ${config.historyBars + folds * 20}`);
  }

  const step = tfMs(config.timeframe), warmup = config.historyBars, usable = candles.length - warmup;
  const fingerprintFor = (cfg) => JSON.stringify({
    symbol, timeframe: config.timeframe, folds, decisionStepBars, equity, riskPct, cooldownBars,
    config: cfg, firstTs: candles[0]?.ts, lastTs: candles[candles.length - 1]?.ts, length: candles.length,
  });
  const fingerprint = fingerprintFor(config);
  // Existing resumable jobs were created before retestLookbackBars existed. Preserve
  // their original one-bar break/retest rule and fingerprint until those jobs finish.
  const noAnalysisBudgetConfig = { ...config };
  delete noAnalysisBudgetConfig.analysisSymbolsPerTick;
  const noAnalysisBudgetFingerprint = fingerprintFor(noAnalysisBudgetConfig);
  const preRetestLegacyConfig = { ...noAnalysisBudgetConfig };
  delete preRetestLegacyConfig.retestLookbackBars;
  const preRetestLegacyFingerprint = fingerprintFor(preRetestLegacyConfig);
  const resumeWithoutAnalysisBudget = Boolean(stateInput && stateInput.fingerprint === noAnalysisBudgetFingerprint);
  const resumePreRetestLegacy = Boolean(stateInput && stateInput.fingerprint === preRetestLegacyFingerprint);
  if (resumePreRetestLegacy) config.retestLookbackBars = 1;
  let state = stateInput ? {
    ...stateInput,
    trades: [...(stateInput.trades || [])],
    foldReports: [...(stateInput.foldReports || [])],
    foldTrades: [...(stateInput.foldTrades || [])],
    rejections: { ...(stateInput.rejections || {}) },
  } : {
    fingerprint, symbol, foldIndex: 0,
    nextIndex: foldBounds(warmup, usable, folds, 0).start,
    busyUntil: -1, trades: [], foldReports: [], foldTrades: [], rejections: {},
    decisionsProcessed: 0, totalDecisions: Array.from({ length: folds }, (_, f) => {
      const x = foldBounds(warmup, usable, folds, f);
      return Math.ceil(Math.max(0, x.end - x.start) / decisionStepBars);
    }).reduce((a, x) => a + x, 0),
    completed: false,
  };
  if (state.fingerprint !== fingerprint && !resumeWithoutAnalysisBudget && !resumePreRetestLegacy) throw new Error("backtest state does not match the current symbol, data or config");

  let processed = 0;
  while (state.foldIndex < folds && processed < maxDecisions) {
    const bounds = foldBounds(warmup, usable, folds, state.foldIndex);
    if (state.nextIndex >= bounds.end) {
      state.foldReports.push({
        fold: state.foldIndex + 1,
        test_start: candles[bounds.start]?.ts || null,
        test_end: candles[Math.max(bounds.start, bounds.end - 1)]?.ts || null,
        test_bars: Math.max(0, bounds.end - bounds.start),
        trades: state.foldTrades.length,
        metrics: metrics(state.foldTrades, equity, riskPct),
      });
      if (progress) progress(state.foldIndex + 1, folds);
      state.foldIndex++;
      state.foldTrades = [];
      if (state.foldIndex < folds) state.nextIndex = foldBounds(warmup, usable, folds, state.foldIndex).start;
      continue;
    }

    const i = state.nextIndex;
    state.nextIndex += decisionStepBars;
    state.decisionsProcessed++;
    processed++;
    if (i <= state.busyUntil) continue;

    const history = candles.slice(i - warmup, i);
    const signalAt = candles[i].ts;
    const decision = analyzeLinePattern(history, config, signalAt);
    if (!decision.signal) {
      const reason = decision.reason || (decision.setupRejections?.length ? "setup_rejected" : "no_signal_reason");
      state.rejections[reason] = (state.rejections[reason] || 0) + 1;
      for (const item of decision.setupRejections || []) {
        const key = `setup:${item.setup}:${item.code}`;
        state.rejections[key] = (state.rejections[key] || 0) + 1;
      }
      continue;
    }
    const p = decision.signal;
    const future = candles.slice(i, Math.min(bounds.end, i + config.projectionBars));
    if (!future.length) continue;
    const actualEntry = Number(future[0].open);
    if (!Number.isFinite(actualEntry) || actualEntry <= 0) continue;
    const crossedBeforeEntry = p.direction === "LONG"
      ? actualEntry <= p.stopLoss || actualEntry >= p.takeProfit
      : actualEntry >= p.stopLoss || actualEntry <= p.takeProfit;
    if (crossedBeforeEntry) { state.rejections.price_crossed_before_entry = (state.rejections.price_crossed_before_entry || 0) + 1; continue; }

    // Entry decisions use only funding known at signal time. Realised funding rows
    // are supplied to the simulator solely for the subsequent trade outcome.
    const knownFunding = [...funding].filter((x) => Number(x[0]) <= signalAt).sort((a, b) => a[0] - b[0]).at(-1);
    const estimatedFundingRate = knownFunding ? Number(knownFunding[1]) : config.fundingRate;
    const actualRR = calculateNetRR(p.direction, actualEntry, p.stopLoss, p.takeProfit,
      { ...config, fundingRate: estimatedFundingRate }, config.projectionBars * step / 3600000);
    if (actualRR < config.minNetRR) { state.rejections.live_entry_net_rr_below_minimum = (state.rejections.live_entry_net_rr_below_minimum || 0) + 1; continue; }

    const outcome = simulate(p.direction, actualEntry, p.stopLoss, p.takeProfit, p.takeProfit,
      signalAt, future, config.projectionBars, {
        fee: config.takerFee, slipBps: config.slippageBps, funding,
        finalize: future.length >= config.projectionBars,
      });
    if (outcome.result_r === null) { state.rejections.incomplete_forward_outcome = (state.rejections.incomplete_forward_outcome || 0) + 1; continue; }

    const trade = {
      symbol, timeframe: config.timeframe, fold: state.foldIndex + 1, entry_ts: signalAt, exit_ts: outcome.exit_ts,
      direction: p.direction, setup: p.setup, signal_entry: p.entry, entry: actualEntry,
      stop_loss: p.stopLoss, take_profit: p.takeProfit, net_rr: actualRR,
      similarity: p.similarity, dominance: p.dominance, score: p.score,
      status: outcome.status, result_r: outcome.result_r, bars_held: outcome.bars_held,
      fees: outcome.fees, funding_paid: outcome.funding, funding_price_basis: outcome.funding_price_basis,
    };
    state.trades.push(trade);
    state.foldTrades.push(trade);
    state.busyUntil = i + outcome.bars_held + cooldownBars;
  }

  const completed = state.foldIndex >= folds;
  state.completed = completed;
  if (!completed) return { completed: false, processed, state };
  const report = {
    symbol, timeframe: config.timeframe, mode: "walk-forward-oos", candles: candles.length,
    warmup_bars: warmup, folds: state.foldReports, trades: state.trades,
    metrics: metrics(state.trades, equity, riskPct),
    rejection_diagnostics: { ...state.rejections, decisions_evaluated: state.decisionsProcessed, accepted_trades: state.trades.length },
    assumptions: {
      fee_per_side: config.takerFee, slippage_bps_per_side: config.slippageBps,
      funding_rows: funding.length, max_holding_bars: config.projectionBars,
      cooldown_bars: cooldownBars, decision_step_bars: decisionStepBars,
      no_lookahead: true, orders_sent: false,
    },
  };
  return { completed: true, processed, state, report };
}

export function patternWalkForward(symbol, candles, funding = [], inputConfig = {}, options = {}) {
  let state = null, result;
  do {
    result = patternWalkForwardStep(symbol, candles, funding, inputConfig, state, {
      ...options, maxDecisions: 20,
    });
    state = result.state;
  } while (!result.completed);
  return result.report;
}

export function patternWalkForwardBatch(seriesBySymbol, config = {}, options = {}) {
  const bySymbol = {};
  const all = [];
  for (const [symbol, data] of Object.entries(seriesBySymbol || {})) {
    const report = patternWalkForward(symbol, data.candles || data, data.funding || [], config, options);
    bySymbol[symbol] = report;
    all.push(...report.trades);
  }
  const combined = metrics(all, options.equity || 10000, options.riskPct || 1);
  return { mode: "walk-forward-oos", by_symbol: bySymbol, combined, total_symbols: Object.keys(bySymbol).length,
    assumptions: { fees_included: true, funding_included: true, slippage_included: true, no_lookahead: true, orders_sent: false } };
}
