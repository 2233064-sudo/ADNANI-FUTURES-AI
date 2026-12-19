// Research-only universe snapshot: top active USDT-M contracts by 24h turnover.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { KuCoin, tfMs, findGaps, assertCandleCoverage, selectTopUsdtmContracts } from "../src/kucoin.js";
import { selectPromotionCandidate } from "../src/research_gates.js";
import { DEFAULT_LINE_PATTERN_CONFIG, validateLinePatternConfig } from "../src/line_pattern_strategy.js";
import { patternWalkForward } from "../src/line_pattern_backtest.js";
import { metrics, MIN_SAMPLE_TRADES } from "../src/metrics.js";

const PROFILE = process.env.AB_PROFILE || "full";
const DIRECTIONAL_MODES = PROFILE === "paired_core" ? ["flip_longs", "flip_shorts"] : [];
const SYMBOL_OVERRIDE = process.env.AB_SYMBOLS ? process.env.AB_SYMBOLS.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean) : null;
const UNIVERSE_LIMIT = Number(process.env.AB_UNIVERSE_LIMIT || 65);
const TIMEFRAME = process.env.AB_TIMEFRAME || "1h";
const BARS = Number(process.env.AB_BARS || 5500);
const FOLDS = Number(process.env.AB_FOLDS || 4);
const STEP = Number(process.env.AB_DECISION_STEP || 10);
const now = Date.now(), interval = tfMs(TIMEFRAME);
const requestedEnd = Number(process.env.AB_END_MS);
const end = Number.isFinite(requestedEnd) && requestedEnd > 0
  ? Math.floor(requestedEnd / interval) * interval - interval
  : Math.floor(now / interval) * interval - interval;
const start = end - (BARS - 1) * interval;
const kucoin = new KuCoin();
const CANDIDATE_POOL_LIMIT = Number(process.env.AB_CANDIDATE_POOL || Math.min(200, UNIVERSE_LIMIT + 25));
if (!Number.isInteger(CANDIDATE_POOL_LIMIT) || CANDIDATE_POOL_LIMIT < UNIVERSE_LIMIT || CANDIDATE_POOL_LIMIT > 200) {
  throw new Error("AB_CANDIDATE_POOL must be an integer between AB_UNIVERSE_LIMIT and 200");
}
const contractSnapshot = SYMBOL_OVERRIDE ? [] : await kucoin.activeContracts();
const selectedContracts = SYMBOL_OVERRIDE ? [] : selectTopUsdtmContracts(contractSnapshot, CANDIDATE_POOL_LIMIT, start);
const SYMBOLS = SYMBOL_OVERRIDE || selectedContracts.map((x) => x.symbol);
if (!SYMBOLS.length) throw new Error("no eligible KuCoin USDT-M contracts with sufficient listing age found");

function statusCounts(trades) {
  const count = (fn) => trades.filter(fn).length;
  return {
    trades: trades.length,
    wins: count((t) => t.result_r > 0),
    losses: count((t) => t.result_r < 0),
    breakeven: count((t) => t.result_r === 0),
    take_profit_exits: count((t) => ["TP1", "TP1_TP2", "TP2"].includes(t.status)),
    stop_loss_exits: count((t) => t.status === "SL"),
    break_even_exits: count((t) => t.status === "TP1_BE"),
    expiry_exits: count((t) => ["EXPIRED", "TP1_EXPIRED"].includes(t.status)),
  };
}

function compact(report) {
  const reverseTrades = report.trades.filter((t) => t.counterfactual_reverse).map((t) => ({
    ...t, direction: t.counterfactual_reverse.direction,
    stop_loss: t.counterfactual_reverse.stop_loss,
    take_profit: t.counterfactual_reverse.take_profit,
    tp1: t.counterfactual_reverse.tp1,
    result_r: t.counterfactual_reverse.result_r,
    status: t.counterfactual_reverse.status,
    bars_held: t.counterfactual_reverse.bars_held,
    fees: t.counterfactual_reverse.fees,
    funding_paid: t.counterfactual_reverse.funding_paid,
    exit_ts: t.counterfactual_reverse.exit_ts,
  }));
  return {
    metrics: report.metrics,
    outcomes: statusCounts(report.trades),
    counterfactual_reverse: {
      metrics: metrics(reverseTrades, 10000, 1),
      outcomes: statusCounts(reverseTrades),
      paired_trades: reverseTrades.length,
      note: "Same signal timestamps and OHLCV; opposite direction; mirrored entry-relative SL/TP; fees, slippage and signed historical funding replayed. Diagnostic only, not a separately generated signal stream.",
    },
    rejection_diagnostics: report.rejection_diagnostics,
    trades: report.trades.map((t) => ({
      symbol: t.symbol, fold: t.fold, direction: t.direction, original_direction: t.original_direction, direction_mode: t.direction_mode, setup: t.setup,
      setup_reference: t.setup_reference, higher_timeframe_regime: t.higher_timeframe_regime, entry_ts: t.entry_ts, exit_ts: t.exit_ts,
      signal_entry: t.signal_entry, entry: t.entry, stop_loss: t.stop_loss, tp1: t.tp1, take_profit: t.take_profit, first_target_r: t.first_target_r,
      net_rr: t.net_rr, similarity: t.similarity, dominance: t.dominance, score: t.score,
      result_r: t.result_r, status: t.status, bars_held: t.bars_held,
      counterfactual_reverse: t.counterfactual_reverse,
      entry_drift_atr: t.entry_drift_atr, quality_features: t.quality_features,
    })),
    folds: report.folds.map((fold) => ({
      fold: fold.fold, test_start: fold.test_start, test_end: fold.test_end,
      test_bars: fold.test_bars, outcomes: statusCounts(report.trades.filter((t) => t.fold === fold.fold)),
      metrics: fold.metrics,
    })),
  };
}

const TUNING_CANDIDATES = PROFILE === "paired_core" || PROFILE === "quality_probe" ? {} : {
  reverse_historical: { directionMode: "reverse_historical" },
  balanced: { minSimilarity: 0.60, dominancePct: 0.55, minMatches: 8, minNetRR: 2.0, minScore: 60 },
  relaxed: { minSimilarity: 0.55, dominancePct: 0.50, minMatches: 6, minNetRR: 1.5, minScore: 55 },
  exploratory: { minSimilarity: 0.50, dominancePct: 0.45, minMatches: 5, minNetRR: 1.25, minScore: 50 },
  quality_balanced: { qualityFilterMode: "balanced" },
  quality_strict: { qualityFilterMode: "strict" },
  drift_guard: { entryDriftGuardEnabled: true },
  quality_balanced_drift: { qualityFilterMode: "balanced", entryDriftGuardEnabled: true },
  htf_4h_alignment_slope: { higherTimeframeRegimeFilter: { mode: "alignment_slope", fastPeriod: 20, slowPeriod: 50, slopeBars: 5 } },
  target_quantile_20: { targetProjectionPercentile: 0.20 },
  target_quantile_50: { targetProjectionPercentile: 0.50 },
  target_quantile_65: { targetProjectionPercentile: 0.65 },
  target_quantile_80: { targetProjectionPercentile: 0.80 },
  target_quantile_35_cap3r: { targetProjectionPercentile: 0.35, maxTargetRR: 3.0 },
  target_quantile_35_cap4r: { targetProjectionPercentile: 0.35, maxTargetRR: 4.0 },
  target_quantile_50_cap3r: { targetProjectionPercentile: 0.50, maxTargetRR: 3.0 },
  staged_tp1_1r: { firstTargetR: 1.0 },
  staged_tp1_1_25r: { firstTargetR: 1.25 },
  staged_tp1_1_5r: { firstTargetR: 1.5 },
  staged_tp1_2r: { firstTargetR: 2.0 },
};
const QUALITY_FILTERS = PROFILE === "paired_core" ? {} : PROFILE === "quality_probe" ? {
  close_location_probe: { minDirectionalCloseLocation: 0.65 },
  opposing_wick_probe: { maxOpposingWickFraction: 0.30 },
  close_and_wick_probe: { minDirectionalCloseLocation: 0.65, maxOpposingWickFraction: 0.30 },
  momentum_fade_probe: { maxMomentumAtr: 0 },
} : {
  trend_momentum: {
    requireTrendAlignment: true, minBodyFraction: 0.35,
    minDirectionalCloseLocation: 0.55, maxExtensionAtr: 2.0, minMomentumAtr: 0.10,
  },
  strong_confirmation: {
    requireTrendAlignment: true, minBodyFraction: 0.45,
    minDirectionalCloseLocation: 0.65, maxOpposingWickFraction: 0.30,
    maxExtensionAtr: 1.5, minVolumeRatio: 0.80, minMomentumAtr: 0.20,
  },
  anti_chase: {
    requireTrendAlignment: true, minBodyFraction: 0.35,
    minDirectionalCloseLocation: 0.55, maxExtensionAtr: 1.0,
    minMomentumAtr: 0.10,
  },
  trend_extension_balanced: {
    requireTrendAlignment: true, maxExtensionAtr: 1.5,
  },
};

const baseConfig = validateLinePatternConfig({
  ...DEFAULT_LINE_PATTERN_CONFIG,
  timeframe: TIMEFRAME,
  backtestTimeframe: TIMEFRAME,
  backtestBars: BARS,
  backtestFolds: FOLDS,
  backtestStepBars: STEP,
  backtestDecisionsPerTick: 3,
});

const report = {
  title: "ADNANI FUTURES AI paired pattern-target A/B",
  created_at: new Date().toISOString(),
  methodology: {
    profile: PROFILE, symbols: SYMBOLS, timeframe: TIMEFRAME, bars: BARS, folds: FOLDS,
    universe_limit: UNIVERSE_LIMIT,
    candidate_pool_limit: CANDIDATE_POOL_LIMIT,
    universe_selection: SYMBOL_OVERRIDE ? "explicit AB_SYMBOLS override" : "ranked active USDT-M candidates with firstOpenDate <= historical window start; retain first 65 passing strict candle/funding/4h validation",
    universe_snapshot: SYMBOL_OVERRIDE ? null : selectedContracts,
    selected_symbols: [],
    rejected_candidates: {},
    survivorship_bias_warning: SYMBOL_OVERRIDE ? null : "Current active-contract snapshot is not survivorship-bias-free for historical backtests; exploratory only.",
    decision_step_bars: STEP, warmup_bars: baseConfig.historyBars,
    window_start_ts: start, window_end_ts_inclusive: end, window_end_exclusive: end + interval,
    baseline_mode: "legacy_best_match", candidate_mode: "robust_quantile",
    candidate_dimensions: ["directionMode", "targetProjectionMode", "targetProjectionPercentile", "maxTargetRR", "entry filters", "higher-timeframe gate", "staged target"],
    fees_per_side: baseConfig.takerFee, slippage_bps_per_side: baseConfig.slippageBps,
    funding: "historical KuCoin funding rows; same rows supplied to both runs",
    no_lookahead: true, orders_sent: false,
    min_sample_trades: MIN_SAMPLE_TRADES,
  },
  datasets: {}, by_symbol: {}, errors: {},
};

function writeCheckpoint(lastCompletedSymbol) {
  mkdirSync("artifacts", { recursive: true });
  const checkpoint = {
    ...report,
    checkpoint: {
      partial: true,
      last_completed_symbol: lastCompletedSymbol,
      completed_symbols: Object.keys(report.datasets),
      completed_count: Object.keys(report.datasets).length,
      requested_count: SYMBOL_OVERRIDE ? SYMBOLS.length : UNIVERSE_LIMIT,
      saved_at: new Date().toISOString(),
      note: "Intermediate recovery checkpoint only; not a final performance report and not eligible for promotion.",
    },
  };
  writeFileSync("artifacts/paired-pattern-ab.json", JSON.stringify(checkpoint, null, 2));
}

const tuned = Object.fromEntries(Object.keys(TUNING_CANDIDATES).map((key) => [key, []]));
const qualityFiltered = Object.fromEntries(Object.keys(QUALITY_FILTERS).map((key) => [key, []]));
const all = { legacy_best_match: [], robust_quantile: [] };
const directionalAll = Object.fromEntries(["legacy_best_match", "robust_quantile"].flatMap((mode) => DIRECTIONAL_MODES.map((directionMode) => [mode + "_" + directionMode, []])));
const acceptedSymbols = [];
for (const symbol of SYMBOLS) {
  if (!SYMBOL_OVERRIDE && acceptedSymbols.length >= UNIVERSE_LIMIT) break;
  process.stdout.write(`Downloading ${symbol} ${TIMEFRAME} candles and funding...
`);
  const tradeCountsBefore = {
    all: Object.fromEntries(Object.entries(all).map(([key, rows]) => [key, rows.length])),
    directional: Object.fromEntries(Object.entries(directionalAll).map(([key, rows]) => [key, rows.length])),
    tuned: Object.fromEntries(Object.entries(tuned).map(([key, rows]) => [key, rows.length])),
    quality: Object.fromEntries(Object.entries(qualityFiltered).map(([key, rows]) => [key, rows.length])),
  };
  try {
    const [candles, funding, regimeCandles] = await Promise.all([
      kucoin.klines(symbol, TIMEFRAME, start, end, { closedOnly: true, nowMs: now, maxPages: 50 }),
      kucoin.fundingHistory(symbol, start, end + interval),
      kucoin.klines(symbol, "4h", Math.floor(start / tfMs("4h")) * tfMs("4h"), end, { closedOnly: true, nowMs: now, maxPages: 50 }),
    ]);
    if (candles.length !== BARS) throw new Error(`incomplete candle history: ${candles.length}/${BARS}`);
    const gaps = findGaps(candles, TIMEFRAME);
    if (gaps.length) throw new Error(`candle gaps detected: ${gaps.length}`);
    if (!funding.length) throw new Error("funding history is empty; refusing to treat missing funding as zero");
    const regimeGaps = findGaps(regimeCandles, "4h");
    if (regimeGaps.length) throw new Error("4h regime candle gaps detected: " + regimeGaps.length);
    const fourHours = tfMs("4h");
    const expectedRegimeStart = Math.floor(start / fourHours) * fourHours;
    // At the final 1h decision timestamp, only a 4h candle whose close is <= end is usable.
    const expectedRegimeEnd = Math.floor(end / fourHours) * fourHours - fourHours;
    const regimeCoverage = assertCandleCoverage(
      regimeCandles, "4h", expectedRegimeStart, expectedRegimeEnd,
    );
    if (regimeCoverage.candles < 60) throw new Error("insufficient 4h regime history: " + regimeCoverage.candles + "/60");
    const sha256 = createHash("sha256").update(JSON.stringify({ candles, funding, regimeCandles })).digest("hex");
    report.datasets[symbol] = {
      candles: candles.length, funding_rows: funding.length, first_ts: candles[0].ts,
      last_ts: candles.at(-1).ts, sha256, gaps: gaps.length,
      regime_4h_candles: regimeCandles.length, regime_4h_expected_candles: regimeCoverage.candles,
      regime_4h_first_expected_ts: regimeCoverage.first_ts, regime_4h_last_expected_ts: regimeCoverage.last_ts,
      regime_4h_gaps: regimeGaps.length,
    };

    for (const mode of ["legacy_best_match", "robust_quantile"]) {
      const config = validateLinePatternConfig({ ...baseConfig, targetProjectionMode: mode });
      const result = patternWalkForward(symbol, candles, funding, config, {
        folds: FOLDS, decisionStepBars: STEP, equity: 10000, riskPct: 1, cooldownBars: 3,
        higherTimeframeCandles: regimeCandles, higherTimeframe: "4h",
      });
      report.by_symbol[symbol] ||= {};
      report.by_symbol[symbol][mode] = compact(result);
      all[mode].push(...result.trades);
      process.stdout.write(`${symbol} ${mode}: ${result.metrics.total_trades} trades, ${(100 * (result.metrics.win_rate || 0)).toFixed(1)}% win, PF ${result.metrics.profit_factor}
`);
      for (const directionMode of DIRECTIONAL_MODES) {
        const directional = patternWalkForward(symbol, candles, funding, config, {
          folds: FOLDS, decisionStepBars: STEP, equity: 10000, riskPct: 1, cooldownBars: 3,
          higherTimeframeCandles: regimeCandles, higherTimeframe: "4h", directionMode,
        });
        const key = `${mode}_${directionMode}`;
        report.by_symbol[symbol][key] = compact(directional);
        directionalAll[key].push(...directional.trades);
        process.stdout.write(`${symbol} ${key}: ${directional.metrics.total_trades} trades, ${(100 * (directional.metrics.win_rate || 0)).toFixed(1)}% win, PF ${directional.metrics.profit_factor}
`);
      }
    }
    for (const [candidate, overrides] of Object.entries(TUNING_CANDIDATES)) {
      const { firstTargetR = null, higherTimeframeRegimeFilter = null, ...configOverrides } = overrides;
      const config = validateLinePatternConfig({ ...baseConfig, ...configOverrides, targetProjectionMode: "robust_quantile" });
      const result = patternWalkForward(symbol, candles, funding, config, {
        folds: FOLDS, decisionStepBars: STEP, equity: 10000, riskPct: 1, cooldownBars: 3, firstTargetR,
        higherTimeframeCandles: regimeCandles, higherTimeframe: "4h", higherTimeframeRegimeFilter,
      });
      report.by_symbol[symbol][`tuned_${candidate}`] = compact(result);
      tuned[candidate].push(...result.trades);
      process.stdout.write(`${symbol} tuned_${candidate}: ${result.metrics.total_trades} trades, PF ${result.metrics.profit_factor}
`);
    }
    for (const [candidate, filter] of Object.entries(QUALITY_FILTERS)) {
      const config = validateLinePatternConfig({ ...baseConfig, targetProjectionMode: "robust_quantile" });
      const result = patternWalkForward(symbol, candles, funding, config, {
        folds: FOLDS, decisionStepBars: STEP, equity: 10000, riskPct: 1, cooldownBars: 3,
        entryQualityFilter: filter,
      });
      report.by_symbol[symbol][`quality_${candidate}`] = compact(result);
      qualityFiltered[candidate].push(...result.trades);
      report.by_symbol[symbol][`quality_${candidate}`].rejection_diagnostics = result.rejection_diagnostics;
      process.stdout.write(`${symbol} quality_${candidate}: ${result.metrics.total_trades} trades, PF ${result.metrics.profit_factor}
`);
    }
    acceptedSymbols.push(symbol);
  } catch (error) {
    for (const [key, length] of Object.entries(tradeCountsBefore.all)) all[key].length = length;
    for (const [key, length] of Object.entries(tradeCountsBefore.directional)) directionalAll[key].length = length;
    for (const [key, length] of Object.entries(tradeCountsBefore.tuned)) tuned[key].length = length;
    for (const [key, length] of Object.entries(tradeCountsBefore.quality)) qualityFiltered[key].length = length;
    delete report.datasets[symbol];
    delete report.by_symbol[symbol];
    report.errors[symbol] = String(error?.message || error);
    process.stdout.write(`Rejected ${symbol}: ${report.errors[symbol]}
`);
  }
  // Persist after each fully processed symbol so a workflow timeout still uploads useful partial data.
  writeCheckpoint(symbol);
}

for (const mode of ["legacy_best_match", "robust_quantile"]) {
  report.combined ||= {};
  const reverseTrades = all[mode].filter((t) => t.counterfactual_reverse).map((t) => ({
    ...t, direction: t.counterfactual_reverse.direction,
    result_r: t.counterfactual_reverse.result_r, status: t.counterfactual_reverse.status,
    bars_held: t.counterfactual_reverse.bars_held,
  }));
  report.combined[mode] = {
    metrics: metrics(all[mode], 10000, 1),
    outcomes: statusCounts(all[mode]),
    counterfactual_reverse: {
      metrics: metrics(reverseTrades, 10000, 1),
      outcomes: statusCounts(reverseTrades),
      paired_trades: reverseTrades.length,
      note: "Counterfactual replay of only original accepted entries; not an independently generated reverse strategy.",
    },
    trades_by_symbol: Object.fromEntries((SYMBOL_OVERRIDE ? SYMBOLS : acceptedSymbols).map((symbol) => [
      symbol, (report.by_symbol[symbol]?.[mode]?.outcomes?.trades ?? 0),
    ])),
    fold_metrics: Array.from({ length: FOLDS }, (_, index) => {
      const trades = all[mode].filter((t) => t.fold === index + 1);
      return { fold: index + 1, outcomes: statusCounts(trades), metrics: metrics(trades, 10000, 1) };
    }),
  };
}

report.directional_experiments = Object.fromEntries(Object.entries(directionalAll).map(([key, trades]) => {
  const training = trades.filter((t) => t.fold <= 3);
  const holdout = trades.filter((t) => t.fold === 4);
  return [key, {
    metrics: metrics(trades, 10000, 1), outcomes: statusCounts(trades),
    training: { metrics: metrics(training, 10000, 1), outcomes: statusCounts(training) },
    untouched_holdout_fold_4: { metrics: metrics(holdout, 10000, 1), outcomes: statusCounts(holdout) },
    folds: Array.from({ length: FOLDS }, (_, index) => {
      const rows = trades.filter((t) => t.fold === index + 1);
      return { fold: index + 1, outcomes: statusCounts(rows), metrics: metrics(rows, 10000, 1) };
    }),
    note: "Regenerated walk-forward simulation. Direction flips mirror the original entry-relative stop and target, then re-run exit timing, fees, slippage, funding, cooldown and subsequent signal admission. Research diagnostic only.",
  }];
}));
function bucket(value, edges) {
  if (!Number.isFinite(value)) return "missing";
  for (let i = 0; i < edges.length; i++) if (value < edges[i]) return `<${edges[i]}`;
  return `>=${edges.at(-1)}`;
}
function featureOutcomeDiagnostics(trades) {
  const dimensions = {
    setup: (t) => t.setup || "missing",
    setupReference: (t) => t.setup_reference || "missing",
    direction: (t) => t.direction || "missing",
    similarity: (t) => bucket(t.similarity, [0.65, 0.70, 0.75, 0.80]),
    dominance: (t) => bucket(t.dominance, [0.60, 0.65, 0.70, 0.80]),
    score: (t) => bucket(t.score, [70, 75, 80, 85]),
    netRR: (t) => bucket(t.net_rr, [2.5, 3, 4, 5]),
    entryDriftAtr: (t) => bucket(t.entry_drift_atr, [0.05, 0.10, 0.25, 0.50]),
    trendAligned: (t) => t.quality_features?.trendAligned ? "aligned" : "not_aligned",
    bodyFraction: (t) => bucket(t.quality_features?.bodyFraction, [0.35, 0.55]),
    directionalCloseLocation: (t) => bucket(t.quality_features?.directionalCloseLocation, [0.45, 0.65]),
    opposingWickFraction: (t) => bucket(t.quality_features?.opposingWickFraction, [0.30, 0.50]),
    extensionAtr: (t) => bucket(t.quality_features?.extensionAtr, [1.0, 2.0]),
    volumeRatio: (t) => bucket(t.quality_features?.volumeRatio, [0.8, 1.2]),
    momentum3Atr: (t) => bucket(t.quality_features?.momentum3Atr, [0.0, 0.2]),
  };
  const out = {};
  for (const [dimension, classify] of Object.entries(dimensions)) {
    const groups = {};
    for (const trade of trades) {
      const key = classify(trade);
      (groups[key] ||= []).push(trade);
    }
    out[dimension] = Object.fromEntries(Object.entries(groups).map(([key, rows]) => [key, {
      outcomes: statusCounts(rows), metrics: metrics(rows, 10000, 1),
    }]));
  }
  return out;
}
report.failure_diagnostics = {
  legacy_best_match: featureOutcomeDiagnostics(all.legacy_best_match),
  robust_quantile: featureOutcomeDiagnostics(all.robust_quantile),
};
report.quality_filter_tests = {};
for (const [candidate, trades] of Object.entries(qualityFiltered)) {
  const training = trades.filter((t) => t.fold <= 3), holdout = trades.filter((t) => t.fold === 4);
  const tm = metrics(training, 10000, 1), hm = metrics(holdout, 10000, 1);
  const trainingFolds = Array.from({ length: 3 }, (_, index) => {
    const rows = training.filter((t) => t.fold === index + 1);
    return { fold: index + 1, outcomes: statusCounts(rows), metrics: metrics(rows, 10000, 1) };
  });
  const trainingFoldsConsistent = trainingFolds.every((f) => {
    const pfPass = f.metrics.profit_factor === null
      ? f.metrics.losing_trades === 0 && f.metrics.winning_trades > 0
      : f.metrics.profit_factor > 1;
    return f.metrics.total_trades >= 10 && pfPass && f.metrics.net_r > 0 && f.metrics.expectancy_r > 0;
  });
  const trainPass = tm.total_trades >= MIN_SAMPLE_TRADES && tm.profit_factor !== null && tm.profit_factor > 1 && tm.expectancy_r > 0 && tm.net_r > 0;
  const holdoutPass = holdout.length >= 15 && hm.profit_factor !== null && hm.profit_factor > 1 && hm.expectancy_r > 0 && hm.net_r > 0;
  report.quality_filter_tests[candidate] = {
    parameters: QUALITY_FILTERS[candidate],
    training: { metrics: tm, outcomes: statusCounts(training), folds: trainingFolds },
    untouched_holdout_fold_4: { metrics: hm, outcomes: statusCounts(holdout) },
    total_rejection_count: Object.values(report.by_symbol).reduce((sum, row) => sum + Number(row[`quality_${candidate}`]?.rejection_diagnostics?.quality_filter_rejected || 0), 0),
    eligible_on_training_only: trainPass,
    training_folds_consistent: trainingFoldsConsistent,
    untouched_holdout_confirms_edge: holdoutPass,
    promotion_eligible: trainPass && trainingFoldsConsistent && holdoutPass,
  };
}

report.tuning = { candidates: {}, selected_candidate: null, selection_basis: "folds 1-3 only; fold 4 is held out" };
for (const [candidate, trades] of Object.entries(tuned)) {
  const training = trades.filter((t) => t.fold <= 3), holdout = trades.filter((t) => t.fold === 4);
  const tm = metrics(training, 10000, 1), hm = metrics(holdout, 10000, 1);
  const trainingFolds = Array.from({ length: 3 }, (_, index) => {
    const rows = training.filter((t) => t.fold === index + 1);
    return { fold: index + 1, outcomes: statusCounts(rows), metrics: metrics(rows, 10000, 1) };
  });
  const trainingFoldsConsistent = trainingFolds.every((f) => {
    const pfPass = f.metrics.profit_factor === null
      ? f.metrics.losing_trades === 0 && f.metrics.winning_trades > 0
      : f.metrics.profit_factor > 1;
    return f.metrics.total_trades >= 10 && pfPass && f.metrics.net_r > 0 && f.metrics.expectancy_r > 0;
  });
  const eligible = tm.total_trades >= MIN_SAMPLE_TRADES && tm.profit_factor !== null && tm.profit_factor > 1 && tm.expectancy_r > 0 && tm.net_r > 0;
  const holdoutConfirms = holdout.length >= 15 && hm.profit_factor !== null && hm.profit_factor > 1 && hm.expectancy_r > 0 && hm.net_r > 0;
  report.tuning.candidates[candidate] = {
    parameters: TUNING_CANDIDATES[candidate],
    training: { metrics: tm, outcomes: statusCounts(training), folds: trainingFolds },
    untouched_holdout_fold_4: { metrics: hm, outcomes: statusCounts(holdout) },
    eligible_on_training_only: eligible,
    training_folds_consistent: trainingFoldsConsistent,
    untouched_holdout_confirms_edge: holdoutConfirms,
    promotion_eligible: eligible && trainingFoldsConsistent && holdoutConfirms,
  };
}
const eligibleCandidates = Object.entries(report.tuning.candidates).filter(([, v]) => v.eligible_on_training_only && v.training_folds_consistent).sort((a, b) => b[1].training.metrics.expectancy_r - a[1].training.metrics.expectancy_r || b[1].training.metrics.profit_factor - a[1].training.metrics.profit_factor || a[1].training.metrics.max_drawdown_r - b[1].training.metrics.max_drawdown_r);
if (eligibleCandidates.length) report.tuning.selected_candidate = eligibleCandidates[0][0];
const targetSymbols = SYMBOL_OVERRIDE ? SYMBOLS : acceptedSymbols;
report.methodology.symbols = targetSymbols;
report.methodology.selected_symbols = targetSymbols;
report.methodology.rejected_candidates = report.errors;
const coveredSymbols = Object.keys(report.datasets).length;
const universeSelectionComplete = SYMBOL_OVERRIDE ? true : acceptedSymbols.length === UNIVERSE_LIMIT;
const expectedSymbols = SYMBOL_OVERRIDE ? SYMBOLS.length : UNIVERSE_LIMIT;
const coverage = coveredSymbols / expectedSymbols;
const datasetComplete = coveredSymbols === expectedSymbols;
const complete = datasetComplete && universeSelectionComplete && (SYMBOL_OVERRIDE ? Object.keys(report.errors).length === 0 : true);
report.verdict = {
  dataset_complete: datasetComplete,
  requested_universe_size: expectedSymbols,
  universe_selection_complete: universeSelectionComplete,
  dataset_coverage_sufficient: complete,
  dataset_coverage: `${coveredSymbols}/${expectedSymbols} (${(coverage * 100).toFixed(1)}%)`,
  same_dataset_for_both_modes: complete && targetSymbols.every((s) => report.datasets[s]?.sha256),
  eligible_for_interpretation: complete &&
    report.combined.legacy_best_match.metrics.total_trades >= MIN_SAMPLE_TRADES &&
    report.combined.robust_quantile.metrics.total_trades >= MIN_SAMPLE_TRADES,
  promotion_candidate: selectPromotionCandidate(
    report.quality_filter_tests, report.tuning.candidates, complete,
  ),
  note: "Promotion requires full identical dataset coverage, 30+ training trades, at least 10 trades and positive PF/net R in every training fold, plus at least 15 positive untouched holdout trades. No automatic promotion.",
};
mkdirSync("artifacts", { recursive: true });
writeFileSync("artifacts/paired-pattern-ab.json", JSON.stringify(report, null, 2));
process.stdout.write(JSON.stringify({ combined: report.combined, tuning: report.tuning, quality_filter_tests: report.quality_filter_tests, verdict: report.verdict, errors: report.errors }, null, 2) + "\n");
if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = [
    "# ADNANI FUTURES AI paired A/B",
    `- Dataset coverage: **${coveredSymbols}/${expectedSymbols} (${(coverage * 100).toFixed(1)}%)**; full coverage: **${datasetComplete}**`,
    `- Timeframe: **${TIMEFRAME}**, candles per symbol: **${BARS}**, folds: **${FOLDS}**`,
    "",
    "| Mode | Trades | Wins | Losses | Breakeven | Win rate | PF | Net R | Max DD R | Expectancy R |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const mode of ["legacy_best_match", "robust_quantile"]) {
    const m = report.combined[mode].metrics, o = report.combined[mode].outcomes;
    lines.push(`| ${mode} | ${o.trades} | ${o.wins} | ${o.losses} | ${o.breakeven} | ${m.win_rate == null ? "n/a" : (m.win_rate * 100).toFixed(1) + "%"} | ${m.profit_factor ?? "n/a"} | ${m.net_r} | ${m.max_drawdown_r} | ${m.expectancy_r} |`);
  }
  lines.push("", "## Parameter sensitivity: folds 1-3 train, fold 4 untouched holdout");
  for (const [candidate, value] of Object.entries(report.tuning.candidates)) {
    const m = value.training.metrics, h = value.untouched_holdout_fold_4.metrics;
    lines.push(`- ${candidate}: train ${m.total_trades} trades, PF ${m.profit_factor ?? "n/a"}, Net ${m.net_r}R; fold-consistent=${value.training_folds_consistent}; holdout ${h.total_trades} trades, PF ${h.profit_factor ?? "n/a"}, Net ${h.net_r}R; promotion=${value.promotion_eligible}`);
  }
  lines.push(`- Selected on training only: **${report.tuning.selected_candidate || "none"}**`);
  lines.push("", `Eligible for interpretation (30+ trades per mode): **${report.verdict.eligible_for_interpretation}**`, "", "## Dataset hashes");
  for (const [symbol, data] of Object.entries(report.datasets)) lines.push(`- ${symbol}: ${data.candles} candles, ${data.funding_rows} funding rows, SHA-256 ${data.sha256}`);
  if (Object.keys(report.errors).length) lines.push("", "## Data errors", ...Object.entries(report.errors).map(([s, e]) => `- ${s}: ${e}`));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}
if (!complete || !universeSelectionComplete) process.exitCode = 2;
