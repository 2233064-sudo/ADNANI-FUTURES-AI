// Walk-forward, out-of-sample validation for the isolated Lines + Bars Pattern strategy.
// Each decision sees only the trailing closed history window. Future candles are passed only
// to the execution simulator after a signal has been frozen.
import { analyzeLinePattern, validateLinePatternConfig, calculateNetRR, atr14 } from "./line_pattern_strategy.js";
import { simulate } from "./sim.js";
import { metrics } from "./metrics.js";
import { tfMs } from "./kucoin.js";


function emaLast(values, period) {
  if (!values.length) return null;
  const alpha = 2 / (period + 1);
  let value = Number(values[0].close);
  for (let i = 1; i < values.length; i++) value = Number(values[i].close) * alpha + value * (1 - alpha);
  return Number.isFinite(value) ? value : null;
}

// All features use only the last fully closed candle in the signal history.
export function entryQualityFeatures(history, direction) {
  if (!Array.isArray(history) || history.length < 60 || !["LONG", "SHORT"].includes(direction)) return null;
  const last = history.at(-1), range = Number(last.high) - Number(last.low);
  const atr = atr14(history, 14), ema20 = emaLast(history.slice(-60), 20), ema50 = emaLast(history.slice(-60), 50);
  if (!(range > 0) || !(atr > 0) || !(ema20 > 0) || !(ema50 > 0)) return null;
  const long = direction === "LONG";
  const bodyFraction = Math.abs(Number(last.close) - Number(last.open)) / range;
  const directionalCloseLocation = long
    ? (Number(last.close) - Number(last.low)) / range
    : (Number(last.high) - Number(last.close)) / range;
  const opposingWickFraction = long
    ? (Number(last.high) - Math.max(Number(last.open), Number(last.close))) / range
    : (Math.min(Number(last.open), Number(last.close)) - Number(last.low)) / range;
  const priorVolumes = history.slice(-21, -1).map((x) => Number(x.volume)).filter((x) => Number.isFinite(x) && x > 0);
  const volumeAverage = priorVolumes.length ? priorVolumes.reduce((a, b) => a + b, 0) / priorVolumes.length : null;
  const volumeRatio = volumeAverage && Number(last.volume) > 0 ? Number(last.volume) / volumeAverage : null;
  const extensionAtr = Math.abs(Number(last.close) - ema20) / atr;
  const momentum3Atr = (long ? 1 : -1) * (Number(last.close) - Number(history.at(-4).close)) / atr;
  return {
    trendAligned: long ? Number(last.close) > ema20 && ema20 > ema50 : Number(last.close) < ema20 && ema20 < ema50,
    bodyFraction, directionalCloseLocation, opposingWickFraction,
    volumeRatio, extensionAtr, momentum3Atr, atrPct: atr / Number(last.close),
    ema20, ema50, atr,
  };
}

export function entryQualityRejections(features, filter = {}) {
  if (!filter || !Object.keys(filter).length) return [];
  if (!features) return ["quality_features_unavailable"];
  const rejected = [];
  if (filter.requireTrendAlignment && !features.trendAligned) rejected.push("trend_not_aligned");
  if (Number.isFinite(filter.minBodyFraction) && features.bodyFraction < filter.minBodyFraction) rejected.push("weak_signal_candle_body");
  if (Number.isFinite(filter.minDirectionalCloseLocation) && features.directionalCloseLocation < filter.minDirectionalCloseLocation) rejected.push("weak_directional_close");
  if (Number.isFinite(filter.maxOpposingWickFraction) && features.opposingWickFraction > filter.maxOpposingWickFraction) rejected.push("opposing_wick_too_large");
  if (Number.isFinite(filter.maxExtensionAtr) && features.extensionAtr > filter.maxExtensionAtr) rejected.push("entry_overextended_from_ema20");
  if (Number.isFinite(filter.minVolumeRatio) && (features.volumeRatio === null || features.volumeRatio < filter.minVolumeRatio)) rejected.push("volume_confirmation_missing");
  if (Number.isFinite(filter.minMomentumAtr) && features.momentum3Atr < filter.minMomentumAtr) rejected.push("momentum_not_confirmed");
  if (Number.isFinite(filter.maxMomentumAtr) && features.momentum3Atr > filter.maxMomentumAtr) rejected.push("momentum_too_positive_for_fade");
  return rejected;
}

const configBacktestFolds = (cfg) => Number(cfg?.backtestFolds || 4);

export function higherTimeframeRegimeFeatures(candles, timeframe, signalAt, { fastPeriod = 20, slowPeriod = 50, slopeBars = 5 } = {}) {
  if (!Array.isArray(candles) || !Number.isFinite(signalAt) || !Number.isInteger(fastPeriod) ||
      !Number.isInteger(slowPeriod) || !Number.isInteger(slopeBars) || fastPeriod < 2 ||
      slowPeriod <= fastPeriod || slopeBars < 1) return null;
  let lo = 0, hi = candles.length;
  const duration = tfMs(timeframe);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(candles[mid]?.ts) + duration <= signalAt) lo = mid + 1;
    else hi = mid;
  }
  const closed = candles.slice(0, lo);
  if (closed.length < slowPeriod + slopeBars) return null;
  const closes = closed.map(c => Number(c.close));
  if (closes.some(x => !Number.isFinite(x) || x <= 0)) return null;
  const ema = period => {
    const alpha = 2 / (period + 1);
    let value = closes[0];
    const out = [value];
    for (let i = 1; i < closes.length; i++) { value = closes[i] * alpha + value * (1 - alpha); out.push(value); }
    return out;
  };
  const fast = ema(fastPeriod), slow = ema(slowPeriod);
  const currentFast = fast.at(-1), currentSlow = slow.at(-1), priorSlow = slow[slow.length - 1 - slopeBars];
  const slopePct = priorSlow > 0 ? (currentSlow - priorSlow) / priorSlow : null;
  if (![currentFast, currentSlow, slopePct].every(Number.isFinite)) return null;
  const regime = currentFast > currentSlow && slopePct > 0 ? "BULL"
    : currentFast < currentSlow && slopePct < 0 ? "BEAR" : "NEUTRAL";
  return { timeframe, closedBars: closed.length, lastClosedTs: closed.at(-1).ts, fastEma: currentFast, slowEma: currentSlow, slowSlopePct: slopePct, regime };
}
export function higherTimeframeRegimeRejections(features, direction, filter = null) {
  if (!filter) return [];
  if (!features) return ["higher_timeframe_data_unavailable"];
  if (filter.mode === "alignment_slope") {
    const required = direction === "LONG" ? "BULL" : "BEAR";
    return features.regime === required ? [] : ["higher_timeframe_regime_not_aligned"];
  }
  return ["unsupported_higher_timeframe_filter"];
}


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
// Build a geometrically mirrored counterfactual while preserving whether TP1 is staged.
// With no staged TP1, the simulator represents a single target by setting TP1 === TP2.
export function mirroredReverseLevels(direction, entry, stopLoss, takeProfit, tp1, stagedTp1 = false) {
  if (!["LONG", "SHORT"].includes(direction) ||
      ![entry, stopLoss, takeProfit, tp1].every(Number.isFinite) ||
      entry <= 0 || stopLoss <= 0 || takeProfit <= 0 || tp1 <= 0) return null;
  const reverseDirection = direction === "LONG" ? "SHORT" : "LONG";
  const reverseStop = 2 * entry - stopLoss;
  const reverseTarget = 2 * entry - takeProfit;
  const reverseTp1 = 2 * entry - tp1;
  const baseValid = reverseStop > 0 && reverseTarget > 0 &&
    (reverseDirection === "LONG"
      ? reverseStop < entry && entry < reverseTarget
      : reverseTarget < entry && entry < reverseStop);
  const tp1Valid = stagedTp1
    ? (reverseDirection === "LONG"
        ? reverseStop < entry && reverseTp1 > entry && reverseTp1 < reverseTarget
        : reverseTarget < reverseTp1 && reverseTp1 < entry && reverseStop > entry)
    : reverseTp1 === reverseTarget;
  return baseValid && tp1Valid
    ? { direction: reverseDirection, stopLoss: reverseStop, takeProfit: reverseTarget, tp1: reverseTp1 }
    : null;
}

export function calculateFirstTargetPrice(direction, entry, stopLoss, takeProfit, firstTargetR = null) {
  if (firstTargetR === null) return takeProfit;
  if (!["LONG", "SHORT"].includes(direction) ||
      ![entry, stopLoss, takeProfit, firstTargetR].every(Number.isFinite) ||
      entry <= 0 || stopLoss <= 0 || takeProfit <= 0 || firstTargetR <= 0) return null;
  const riskDistance = Math.abs(entry - stopLoss);
  if (!(riskDistance > 0)) return null;
  const target = direction === "LONG"
    ? entry + riskDistance * firstTargetR
    : entry - riskDistance * firstTargetR;
  return direction === "LONG"
    ? (target < takeProfit ? target : null)
    : (target > takeProfit ? target : null);
}

export function patternWalkForwardStep(symbol, candles, funding = [], inputConfig = {}, stateInput = null, {
  folds = configBacktestFolds(inputConfig), equity = 10000, riskPct = 1, cooldownBars = 3,
  decisionStepBars = inputConfig.backtestStepBars || 5, maxDecisions = 3, progress = null, entryQualityFilter = null, firstTargetR = null,
  higherTimeframeCandles = null, higherTimeframe = "4h", higherTimeframeRegimeFilter = null, directionMode = "native",
} = {}) {
  const config = validateLinePatternConfig(inputConfig);
  if (!["native", "flip_longs", "flip_shorts"].includes(directionMode)) throw new Error("unsupported directionMode");
  if (!Number.isInteger(decisionStepBars) || decisionStepBars < 1 || decisionStepBars > 60) throw new Error("decisionStepBars must be an integer from 1 to 60");
  if (!Number.isInteger(folds) || folds < 2 || folds > 10) throw new Error("folds must be between 2 and 10");
  if (!Number.isInteger(maxDecisions) || maxDecisions < 1 || maxDecisions > 20) throw new Error("maxDecisions must be an integer from 1 to 20");
  if (firstTargetR !== null && (!Number.isFinite(firstTargetR) || firstTargetR <= 0 || firstTargetR >= config.minNetRR)) throw new Error("firstTargetR must be null or a positive R multiple below minNetRR");
  if (!Array.isArray(candles) || candles.length < config.historyBars + folds * 20) {
    throw new Error(`not enough candles: need at least ${config.historyBars + folds * 20}`);
  }

  const step = tfMs(config.timeframe), warmup = config.historyBars, usable = candles.length - warmup;
  const fingerprint = JSON.stringify({
    symbol, timeframe: config.timeframe, folds, decisionStepBars, equity, riskPct, cooldownBars,
    config, entryQualityFilter, firstTargetR, higherTimeframe, higherTimeframeRegimeFilter, directionMode,
    higherTimeframeFirstTs: higherTimeframeCandles?.[0]?.ts, higherTimeframeLastTs: higherTimeframeCandles?.at(-1)?.ts,
    higherTimeframeLength: higherTimeframeCandles?.length || 0, firstTs: candles[0]?.ts, lastTs: candles[candles.length - 1]?.ts, length: candles.length,
  });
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
  if (state.fingerprint !== fingerprint) throw new Error("backtest state does not match the current symbol, data or config");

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
    if (!["native", "flip_longs", "flip_shorts"].includes(directionMode)) throw new Error("unsupported directionMode");
    const shouldFlipDirection = (directionMode === "flip_longs" && p.direction === "LONG") ||
      (directionMode === "flip_shorts" && p.direction === "SHORT");
    const effectiveDirection = shouldFlipDirection ? (p.direction === "LONG" ? "SHORT" : "LONG") : p.direction;
    const regimeFeatures = higherTimeframeCandles ? higherTimeframeRegimeFeatures(higherTimeframeCandles, higherTimeframe, signalAt, higherTimeframeRegimeFilter || {}) : null;
    const regimeRejected = higherTimeframeRegimeRejections(regimeFeatures, effectiveDirection, higherTimeframeRegimeFilter);
    if (regimeRejected.length) {
      for (const reason of regimeRejected) state.rejections[`regime:${reason}`] = (state.rejections[`regime:${reason}`] || 0) + 1;
      state.rejections.regime_filter_rejected = (state.rejections.regime_filter_rejected || 0) + 1;
      continue;
    }
    const qualityFeatures = entryQualityFeatures(history, effectiveDirection);
    const qualityRejected = entryQualityRejections(qualityFeatures, entryQualityFilter);
    if (qualityRejected.length) {
      for (const reason of qualityRejected) state.rejections[`quality:${reason}`] = (state.rejections[`quality:${reason}`] || 0) + 1;
      state.rejections.quality_filter_rejected = (state.rejections.quality_filter_rejected || 0) + 1;
      continue;
    }
    const future = candles.slice(i, Math.min(bounds.end, i + config.projectionBars));
    if (!future.length) continue;
    const actualEntry = Number(future[0].open);
    if (!Number.isFinite(actualEntry) || actualEntry <= 0) continue;
    const effectiveLevels = shouldFlipDirection
      ? mirroredReverseLevels(p.direction, actualEntry, p.stopLoss, p.takeProfit, p.takeProfit, false)
      : { direction: p.direction, stopLoss: p.stopLoss, takeProfit: p.takeProfit, tp1: p.takeProfit };
    if (!effectiveLevels || effectiveLevels.direction !== effectiveDirection) {
      state.rejections.direction_transform_invalid_levels = (state.rejections.direction_transform_invalid_levels || 0) + 1;
      continue;
    }
    const effectiveStopLoss = effectiveLevels.stopLoss, effectiveTakeProfit = effectiveLevels.takeProfit;
    const crossedBeforeEntry = effectiveDirection === "LONG"
      ? actualEntry <= effectiveStopLoss || actualEntry >= effectiveTakeProfit
      : actualEntry >= effectiveStopLoss || actualEntry <= effectiveTakeProfit;
    if (crossedBeforeEntry) { state.rejections.price_crossed_before_entry = (state.rejections.price_crossed_before_entry || 0) + 1; continue; }

    const signalAtr = atr14(history, 14);
    const entryDriftAtr = signalAtr > 0 ? Math.abs(actualEntry - Number(p.entry)) / signalAtr : null;
    if (config.entryDriftGuardEnabled && entryDriftAtr !== null && entryDriftAtr > config.maxEntryDriftAtr) {
      state.rejections.entry_drift_exceeded = (state.rejections.entry_drift_exceeded || 0) + 1;
      continue;
    }

    // Entry decisions use only funding known at signal time. Realised funding rows
    // are supplied to the simulator solely for the subsequent trade outcome.
    const knownFunding = [...funding].filter((x) => Number(x[0]) <= signalAt).sort((a, b) => a[0] - b[0]).at(-1);
    const estimatedFundingRate = knownFunding ? Number(knownFunding[1]) : config.fundingRate;
    const actualRR = calculateNetRR(effectiveDirection, actualEntry, effectiveStopLoss, effectiveTakeProfit,
      { ...config, fundingRate: estimatedFundingRate }, config.projectionBars * step / 3600000);
    if (actualRR < config.minNetRR) { state.rejections.live_entry_net_rr_below_minimum = (state.rejections.live_entry_net_rr_below_minimum || 0) + 1; continue; }

    const tp1 = calculateFirstTargetPrice(effectiveDirection, actualEntry, effectiveStopLoss, effectiveTakeProfit, firstTargetR);
    if (tp1 === null) { state.rejections.first_target_not_below_final_target = (state.rejections.first_target_not_below_final_target || 0) + 1; continue; }
    const outcome = simulate(effectiveDirection, actualEntry, effectiveStopLoss, tp1, effectiveTakeProfit,
      signalAt, future, config.projectionBars, {
        fee: config.takerFee, slipBps: config.slippageBps, funding,
        finalize: future.length >= config.projectionBars,
        sameBarBreakevenAfterTp1: firstTargetR !== null,
      });
    if (outcome.result_r === null) { state.rejections.incomplete_forward_outcome = (state.rejections.incomplete_forward_outcome || 0) + 1; continue; }

    // Paired counterfactual: replay the exact same signal timestamp and future OHLCV
    // in the opposite direction with geometrically mirrored SL/TP levels. This is
    // diagnostic only; it does not alter signal generation or the primary result.
    const reverseLevels = mirroredReverseLevels(p.direction, actualEntry, p.stopLoss, p.takeProfit, tp1, firstTargetR !== null);
    const reverseOutcome = reverseLevels
      ? simulate(reverseLevels.direction, actualEntry, reverseLevels.stopLoss, reverseLevels.tp1, reverseLevels.takeProfit,
        signalAt, future, config.projectionBars, {
          fee: config.takerFee, slipBps: config.slippageBps, funding,
          finalize: future.length >= config.projectionBars,
          sameBarBreakevenAfterTp1: firstTargetR !== null,
        })
      : null;

    const trade = {
      symbol, timeframe: config.timeframe, fold: state.foldIndex + 1, entry_ts: signalAt, exit_ts: outcome.exit_ts,
      direction: effectiveDirection, original_direction: p.direction, direction_mode: directionMode,
      setup: p.setup, signal_entry: p.entry, entry: actualEntry,
      stop_loss: effectiveStopLoss, take_profit: effectiveTakeProfit, tp1, first_target_r: firstTargetR, net_rr: actualRR,
      similarity: p.similarity, dominance: p.dominance, score: p.score, setup_reference: p.reference?.type || null, quality_features: qualityFeatures, higher_timeframe_regime: regimeFeatures, entry_drift_atr: entryDriftAtr,
      status: outcome.status, result_r: outcome.result_r, bars_held: outcome.bars_held,
      fees: outcome.fees, funding_paid: outcome.funding, funding_price_basis: outcome.funding_price_basis,
      counterfactual_reverse: reverseOutcome?.result_r === null || !reverseOutcome
        ? null
        : { direction: reverseLevels.direction, stop_loss: reverseLevels.stopLoss, take_profit: reverseLevels.takeProfit,
            tp1: reverseLevels.tp1, status: reverseOutcome.status, result_r: reverseOutcome.result_r,
            bars_held: reverseOutcome.bars_held, fees: reverseOutcome.fees,
            funding_paid: reverseOutcome.funding, exit_ts: reverseOutcome.exit_ts },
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
      cooldown_bars: cooldownBars, decision_step_bars: decisionStepBars, entry_quality_filter: entryQualityFilter || null,
      higher_timeframe: higherTimeframeRegimeFilter ? { timeframe: higherTimeframe, filter: higherTimeframeRegimeFilter } : null,
      direction_mode: directionMode, first_target_r: firstTargetR,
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
