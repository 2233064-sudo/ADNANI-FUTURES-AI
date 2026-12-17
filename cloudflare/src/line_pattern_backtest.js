// Walk-forward, out-of-sample validation for the isolated Lines + Bars Pattern strategy.
// Each decision sees only the trailing closed history window. Future candles are passed only
// to the execution simulator after a signal has been frozen.
import { analyzeLinePattern, validateLinePatternConfig, calculateNetRR } from "./line_pattern_strategy.js";
import { simulate } from "./sim.js";
import { metrics } from "./metrics.js";
import { tfMs } from "./kucoin.js";

const configBacktestFolds = (cfg) => Number(cfg?.backtestFolds || 4);

export function patternWalkForward(symbol, candles, funding = [], inputConfig = {}, {
  folds = configBacktestFolds(inputConfig), equity = 10000, riskPct = 1, cooldownBars = 3, decisionStepBars = inputConfig.backtestStepBars || 5, progress = null,
} = {}) {
  const config = validateLinePatternConfig(inputConfig);
  if (!Number.isInteger(decisionStepBars) || decisionStepBars < 1 || decisionStepBars > 60) throw new Error("decisionStepBars must be an integer from 1 to 60");
  if (!Array.isArray(candles) || candles.length < config.historyBars + folds * 20) {
    throw new Error(`not enough candles: need at least ${config.historyBars + folds * 20}`);
  }
  if (!Number.isInteger(folds) || folds < 2 || folds > 10) throw new Error("folds must be between 2 and 10");
  const step = tfMs(config.timeframe), warmup = config.historyBars;
  const usable = candles.length - warmup;
  const trades = [], foldReports = [];
  let busyUntil = -1;
  for (let fold = 0; fold < folds; fold++) {
    // Expanding-window walk-forward: earlier bars form the history/training window;
    // only the next chronological slice is scored as out-of-sample.
    const testStart = warmup + Math.floor(usable * (fold + 1) / (folds + 1));
    const testEnd = warmup + Math.floor(usable * (fold + 2) / (folds + 1));
    const foldTrades = [];
    for (let i = testStart; i < testEnd; i += decisionStepBars) {
      if (i <= busyUntil) continue;
      const history = candles.slice(i - warmup, i);
      const signalAt = candles[i].ts;
      const decision = analyzeLinePattern(history, config, signalAt);
      if (!decision.signal) continue;
      const p = decision.signal;
      const future = candles.slice(i, Math.min(testEnd, i + config.projectionBars));
      if (!future.length) continue;
      // Model manual execution at the next bar open. If price has already crossed SL/TP
      // before entry, the setup is skipped rather than counted as a trade.
      const actualEntry = Number(future[0].open);
      if (!Number.isFinite(actualEntry) || actualEntry <= 0) continue;
      const crossedBeforeEntry = p.direction === "LONG"
        ? actualEntry <= p.stopLoss || actualEntry >= p.takeProfit
        : actualEntry >= p.stopLoss || actualEntry <= p.takeProfit;
      if (crossedBeforeEntry) continue;
      // Use only the latest funding rate known at decision time. Future funding rows
      // are passed to the execution simulator, never leaked into the entry decision.
      const knownFunding = [...funding].filter((x) => Number(x[0]) <= signalAt).sort((a, b) => a[0] - b[0]).at(-1);
      const estimatedFundingRate = knownFunding ? Number(knownFunding[1]) : config.fundingRate;
      const actualRR = calculateNetRR(p.direction, actualEntry, p.stopLoss, p.takeProfit,
        { ...config, fundingRate: estimatedFundingRate }, config.projectionBars * step / 3600000);
      if (actualRR < config.minNetRR) continue;
      const outcome = simulate(p.direction, actualEntry, p.stopLoss, p.takeProfit, p.takeProfit,
        signalAt, future, config.projectionBars, {
          fee: config.takerFee, slipBps: config.slippageBps, funding,
          finalize: future.length >= config.projectionBars,
        });
      if (outcome.result_r === null) continue;
      const trade = {
        symbol, timeframe: config.timeframe, fold: fold + 1, entry_ts: signalAt, exit_ts: outcome.exit_ts,
        direction: p.direction, setup: p.setup, signal_entry: p.entry, entry: actualEntry, stop_loss: p.stopLoss, take_profit: p.takeProfit,
        net_rr: actualRR, similarity: p.similarity, dominance: p.dominance, score: p.score,
        status: outcome.status, result_r: outcome.result_r, bars_held: outcome.bars_held,
        fees: outcome.fees, funding_paid: outcome.funding, funding_price_basis: outcome.funding_price_basis,
      };
      trades.push(trade); foldTrades.push(trade);
      busyUntil = i + outcome.bars_held + cooldownBars;
    }
    foldReports.push({ fold: fold + 1, test_start: candles[testStart]?.ts || null, test_end: candles[Math.max(testStart, testEnd - 1)]?.ts || null,
      test_bars: Math.max(0, testEnd - testStart), trades: foldTrades.length,
      metrics: metrics(foldTrades, equity, riskPct) });
    if (progress) progress(fold + 1, folds);
  }
  const summary = metrics(trades, equity, riskPct);
  return { symbol, timeframe: config.timeframe, mode: "walk-forward-oos", candles: candles.length,
    warmup_bars: warmup, folds: foldReports, trades, metrics: summary,
    assumptions: { fee_per_side: config.takerFee, slippage_bps_per_side: config.slippageBps,
      funding_rows: funding.length, max_holding_bars: config.projectionBars, cooldown_bars: cooldownBars, decision_step_bars: decisionStepBars,
      no_lookahead: true, orders_sent: false } };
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
