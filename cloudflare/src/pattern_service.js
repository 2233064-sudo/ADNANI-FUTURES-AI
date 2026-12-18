import { KuCoin, tfMs, findGaps } from "./kucoin.js";
import * as store from "./store.js";
import { activeSignals, issue, lastClosedBar } from "./service.js";
import { patternConfig, patternMode } from "./pattern_mode.js";
import { analyzeLinePattern, patternPathCorrelation, patternChartUrl, calculateNetRR } from "./line_pattern_strategy.js";

const cacheKey = (symbol) => `pattern:candles:${symbol}`;
const signalKey = (id) => `pattern:signal:${id}`;
const configFingerprint = (config) => JSON.stringify(config);

export function staleAnalysisSymbols(symbols, caches, fingerprint) {
  return symbols.filter((symbol) => {
    const row = caches[symbol];
    if (!row || !Array.isArray(row.candles) || !row.candles.length) return false;
    const lastTs = row.candles[row.candles.length - 1].ts;
    return row.analysis?.barTime !== lastTs || row.analysis?.config !== fingerprint;
  });
}

function storedLine(line) {
  if (!line) return null;
  const { kind, slope, intercept, touches, firstIdx, lastIdx } = line;
  return { kind, slope, intercept, touches, firstIdx, lastIdx };
}
function restoreLine(line) {
  return line && Number.isFinite(line.slope) && Number.isFinite(line.intercept)
    ? { ...line, valueAt: (idx) => line.slope * idx + line.intercept }
    : null;
}
function restoreAnalysis(row) {
  const saved = row?.analysis?.result;
  if (!saved) return null;
  const result = structuredClone(saved);
  if (result.lines) {
    result.lines.risingLow = restoreLine(result.lines.risingLow);
    result.lines.fallingHigh = restoreLine(result.lines.fallingHigh);
  }
  return result;
}
const closedOnly = (rows, tf, now) => rows.filter((x) => x.ts + tfMs(tf) <= now);

async function bootstrapSymbol(db, kc, symbol, config, now) {
  const tf = config.timeframe, step = tfMs(tf), end = lastClosedBar(tf, now);
  const start = end - (config.historyBars - 1) * step;
  const rows = await kc.klines(symbol, tf, start, end, { nowMs: now, maxPages: Math.ceil(config.historyBars / 200) + 2 });
  const candles = closedOnly(rows, tf, now);
  if (!candles.length) {
    await store.log(db, "WARN", "pattern-data", `${symbol}: bootstrap returned no closed candles`);
    return null;
  }
  // Keep partial exchange history as a resumable cache. It is never analyzed or
  // eligible for signal issuance until it reaches the full, gap-free 3000-bar window.
  const exact = candles.slice(-config.historyBars);
  const gaps = findGaps(exact, tf);
  const latestOk = exact[exact.length - 1].ts === end;
  const complete = exact.length >= config.historyBars && latestOk && gaps.length === 0;
  const row = {
    symbol, timeframe: tf, candles: exact, updated_at: now, complete,
    historyCount: exact.length, gapCount: gaps.length, latestBarOk: latestOk,
  };
  await store.kvSet(db, cacheKey(symbol), row);
  if (!complete) {
    await store.log(db, "WARN", "pattern-data", `${symbol}: partial cache saved ${exact.length}/${config.historyBars}; gaps=${gaps.length}; latest=${latestOk}`);
  }
  return row;
}

async function updateSymbol(db, kc, symbol, config, now, cached) {
  if (!cached || !Array.isArray(cached.candles) || !cached.candles.length) return bootstrapSymbol(db, kc, symbol, config, now);
  const tf = config.timeframe, step = tfMs(tf), end = lastClosedBar(tf, now);
  const last = cached.candles[cached.candles.length - 1];
  if (last.ts === end) return cached;
  if (last.ts > end) {
    const trimmed = { ...cached, candles: cached.candles.filter((x) => x.ts <= end) };
    return updateSymbol(db, kc, symbol, config, now, trimmed);
  }
  if (end - last.ts > step * 180 && cached.complete === true) return bootstrapSymbol(db, kc, symbol, config, now);
  const added = closedOnly(await kc.klines(symbol, tf, last.ts + step, end, { nowMs: now, maxPages: 3 }), tf, now);
  if (!added.length) return cached;
  const merged = [...cached.candles, ...added].sort((a, b) => a.ts - b.ts);
  const dedup = [...new Map(merged.map((x) => [x.ts, x])).values()].slice(-config.historyBars);
  const gaps = findGaps(dedup, tf);
  const latestOk = dedup[dedup.length - 1]?.ts === end;
  const complete = dedup.length >= config.historyBars && latestOk && gaps.length === 0;
  const row = {
    symbol, timeframe: tf, candles: dedup, updated_at: now, complete,
    historyCount: dedup.length, gapCount: gaps.length, latestBarOk: latestOk,
  };
  await store.kvSet(db, cacheKey(symbol), row);
  return row;
}

async function monitorPatternPaths(db, symbols, config, notify) {
  const open = await activeSignals(db, null, config.timeframe, { tracking: true });
  for (const signal of open) {
    const meta = await store.kvGet(db, signalKey(signal.id), null);
    if (!meta || meta.path_checked || !symbols[signal.symbol] || symbols[signal.symbol].complete !== true) continue;
    const cs = symbols[signal.symbol].candles;
    const idx = cs.findIndex((x) => x.ts === signal.bar_time);
    if (idx < 0 || idx + config.invalidationBars >= cs.length) continue;
    const actual = cs.slice(idx, idx + config.invalidationBars + 1);
    if (findGaps(actual, config.timeframe).length) continue;
    const corr = patternPathCorrelation(meta.scenario, actual, config.invalidationBars);
    if (corr === null) continue;
    meta.path_checked = true;
    meta.path_correlation = corr;
    meta.path_invalidated = corr < config.invalidationCorrelation;
    meta.path_checked_at = Date.now();
    await store.kvSet(db, signalKey(signal.id), meta);
    if (corr < config.invalidationCorrelation) {
      await notify("pattern_invalid", { signal, correlation: corr, checked_bars: config.invalidationBars, threshold: config.invalidationCorrelation });
    }
  }
}

/**
 * Called under the shared scan lease. One missing symbol is bootstrapped per minute (15-ish
 * KuCoin pages for 3000 one-minute candles); once warm, each symbol needs only its newest page.
 */
export async function tickPattern(env, { kc = new KuCoin(), now = Date.now(), notify = async () => {} } = {}) {
  const db = env.DB, snap = await store.snapshot(db), config = await patternConfig(db);
  const mode = await patternMode(db);
  if (!mode.active) return { inactive: true };
  const symbols = snap.settings.symbols;
  const caches = {};
  const missing = [];
  for (const symbol of symbols) {
    const row = await store.kvGet(db, cacheKey(symbol), null);
    if (!row || row.timeframe !== config.timeframe || !Array.isArray(row.candles) || !row.candles.length) missing.push(symbol);
    else caches[symbol] = row;
  }

  // Track only symbols whose candles were fetched/refreshed this invocation. Their
  // analysis is recomputed once per new closed bar, not once per cron tick.
  const analysisRefresh = new Set();
  // Fair, persistent round-robin bootstrap: one failed symbol must never starve the rest.
  // The cursor advances before the request, so a timeout/gap is retried only after a full rotation.
  let bootstrapped = null;
  if (missing.length && symbols.length) {
    const cursorRow = await store.kvGet(db, "pattern:bootstrap:cursor", { next: 0 });
    const startAt = Number.isInteger(cursorRow?.next) ? cursorRow.next % symbols.length : 0;
    let chosen = null, chosenIndex = -1;
    for (let offset = 0; offset < symbols.length; offset++) {
      const i = (startAt + offset) % symbols.length;
      if (missing.includes(symbols[i])) { chosen = symbols[i]; chosenIndex = i; break; }
    }
    if (chosen !== null) {
      await store.kvSet(db, "pattern:bootstrap:cursor", { next: (chosenIndex + 1) % symbols.length });
      try {
        const row = await bootstrapSymbol(db, kc, chosen, config, now);
        if (row) { caches[chosen] = row; bootstrapped = chosen; analysisRefresh.add(chosen); }
      } catch (e) { await store.log(db, "WARN", "pattern-bootstrap", `${chosen}: ${e.message}`); }
    }
  }

  // Refresh warm symbols in a bounded round-robin batch. This prevents a large watchlist
  // from exhausting a Worker invocation or bursting the exchange API on every minute tick.
  const warm = symbols.filter((symbol) => caches[symbol]);
  const refreshLimit = Math.max(1, Math.min(2, Number(config.refreshSymbolsPerTick) || 2));
  const refreshRow = await store.kvGet(db, "pattern:refresh:cursor", { next: 0 });
  const refreshStart = Number.isInteger(refreshRow?.next) ? refreshRow.next % Math.max(1, warm.length) : 0;
  // A 3000-bar bootstrap can consume most of the Free Worker request budget.
  // Never run warm refreshes in the same invocation as a bootstrap.
  const refreshBatch = warm.length && !bootstrapped
    ? Array.from({ length: Math.min(refreshLimit, warm.length) }, (_, i) => warm[(refreshStart + i) % warm.length])
    : [];
  if (warm.length && refreshBatch.length) await store.kvSet(db, "pattern:refresh:cursor", { next: (refreshStart + refreshBatch.length) % warm.length });
  for (const symbol of refreshBatch) {
    try {
      const row = await updateSymbol(db, kc, symbol, config, now, caches[symbol]);
      if (row) { caches[symbol] = row; analysisRefresh.add(symbol); }
    } catch (e) { await store.log(db, "WARN", "pattern-update", `${symbol}: ${e.message}`); }
  }

  // Recompute expensive pattern analysis only for symbols whose closed-candle cache
  // was refreshed this tick (or whose config fingerprint changed). Persist the result
  // beside the candle cache so the next cron tick can rank all symbols cheaply.
  const fingerprint = configFingerprint(config);
  // A settings change invalidates cached analysis even when the exchange has not
  // published a new candle yet (important on 1h/4h timeframes). Recompute a bounded
  // number per tick so the Worker stays within its CPU/request budget.
  const stale = staleAnalysisSymbols(symbols, caches, fingerprint).filter((symbol) => !analysisRefresh.has(symbol) && caches[symbol]?.complete === true);
  const analysisLimit = Math.max(1, Math.min(8, Number(config.refreshSymbolsPerTick) || 4));
  for (const symbol of stale.slice(0, Math.max(0, analysisLimit - analysisRefresh.size))) analysisRefresh.add(symbol);
  for (const symbol of analysisRefresh) {
    const row = caches[symbol];
    if (!row || row.complete !== true || row.candles.length < config.historyBars || row.gapCount > 0 || row.latestBarOk === false) continue;
    const lastTs = row.candles[row.candles.length - 1].ts;
    if (row.analysis?.barTime === lastTs && row.analysis?.config === fingerprint) continue;
    const result = analyzeLinePattern(row.candles, config, now);
    row.analysis = {
      barTime: lastTs,
      config: fingerprint,
      result: {
        ...result,
        lines: result.lines ? {
          ...result.lines,
          risingLow: storedLine(result.lines.risingLow),
          fallingHigh: storedLine(result.lines.fallingHigh),
        } : null,
      },
    };
    await store.kvSet(db, cacheKey(symbol), row);
  }

  await monitorPatternPaths(db, caches, config, notify);
  const candidates = [];
  let analysisPending = 0;
  // Do not publish a 'best of market' signal while even one configured symbol is still
  // missing its full, gap-free history or a current analysis for the active config.
  if (!snap.settings.paused) {
    for (const symbol of symbols) {
      const row = caches[symbol];
      // A data-deficient symbol is isolated, not allowed to block every other
      // fully validated symbol in the market universe.
      if (!row || row.complete !== true || row.candles.length < config.historyBars || row.gapCount > 0 || row.latestBarOk === false) { analysisPending++; continue; }
      const end = lastClosedBar(config.timeframe, now);
      const lastTs = row.candles[row.candles.length - 1].ts;
      const ageBars = Math.floor((end - lastTs) / tfMs(config.timeframe));
      if (ageBars < 0 || ageBars > config.maxSignalDelayBars || findGaps(row.candles, config.timeframe).length) { analysisPending++; continue; }
      if (row.analysis?.barTime !== lastTs || row.analysis?.config !== fingerprint) { analysisPending++; continue; }
      const analysis = restoreAnalysis(row);
      if (analysis?.signal) candidates.push({ symbol, analysis, candles: row.candles });
    }
  }
  const ready = symbols.filter((symbol) => {
    const row = caches[symbol];
    return row?.complete === true && row.candles?.length >= config.historyBars && !(row.gapCount > 0) && row.latestBarOk !== false;
  }).length;
  candidates.sort((a, b) => b.analysis.signal.score - a.analysis.signal.score || a.symbol.localeCompare(b.symbol));
  const best = candidates[0] || null;
  let issued = null;
  let issueMessage = ready === 0
    ? "waiting for complete, gap-free history; no symbol is eligible yet"
    : ready < symbols.length
      ? `no candidate among ${ready}/${symbols.length} data-ready symbols; remaining symbols are still preparing`
      : "no candidate met all conditions";
  if (best) {
    const p = best.analysis.signal;
    try {
      if (now - p.barTime > config.maxSignalDelayBars * tfMs(config.timeframe)) {
        issueMessage = "candidate expired: latest closed bar is older than maxSignalDelayBars";
        throw new Error(issueMessage);
      }
      const [contract, funding, ticker] = await Promise.all([
        kc.contract(best.symbol),
        kc.fundingCurrent(best.symbol).catch(() => null),
        kc.ticker(best.symbol),
      ]);
      const livePrice = Number(ticker?.price);
      if (!Number.isFinite(livePrice) || livePrice <= 0) throw new Error("live price unavailable; refusing to publish a stale setup");
      const crossedBeforeEntry = p.direction === "LONG"
        ? livePrice <= p.stopLoss || livePrice >= p.takeProfit
        : livePrice >= p.stopLoss || livePrice <= p.takeProfit;
      const entryDrift = Math.abs(livePrice - p.entry);
      const maxEntryDrift = config.maxEntryDriftAtr * best.analysis.lines.atr;
      if (crossedBeforeEntry) {
        issueMessage = `cancelled before entry: live price ${livePrice} crossed SL/TP levels`;
        await store.log(db, "INFO", "pattern-entry", `${best.symbol}: ${issueMessage}`);
      } else if (entryDrift > maxEntryDrift) {
        issueMessage = `cancelled before entry: live price drift ${(entryDrift / best.analysis.lines.atr).toFixed(2)} ATR exceeds ${config.maxEntryDriftAtr}`;
        await store.log(db, "INFO", "pattern-entry", `${best.symbol}: ${issueMessage}`);
      } else {
      const fundingRate = funding && Number.isFinite(Number(funding.value)) ? Number(funding.value) : 0;
      const holdingHours = config.projectionBars * tfMs(config.timeframe) / 3600000;
      p.netRR = calculateNetRR(p.direction, p.entry, p.stopLoss, p.takeProfit, { ...config, fundingRate }, holdingHours);
      if (p.netRR < config.minNetRR) {
        issueMessage = `rejected after live funding adjustment: net RR ${p.netRR.toFixed(2)} < ${config.minNetRR}`;
        throw new Error(issueMessage);
      }
      const riskPerUnit = Math.abs(p.entry - p.stopLoss);
      const d = {
        decision: p.direction, symbol: best.symbol, timeframe: config.timeframe, bar_time: p.barTime,
        setup_score: p.score, quality: p.score >= 85 ? "A" : p.score >= 75 ? "B" : "C",
        results: [], reasons: [
          `Line + Bars Pattern setup ${p.setup}`,
          `Similarity ${p.similarity.toFixed(3)}; dominance ${(p.dominance * 100).toFixed(1)}%`,
          `Line touches ${p.lineTouches}; net RR ${p.netRR.toFixed(2)}`,
        ],
        levels: { entry: p.entry, stop_loss: p.stopLoss, tp1: p.takeProfit, tp2: p.takeProfit, risk_per_unit: riskPerUnit, sl_atr: riskPerUnit / best.analysis.lines.atr },
        net_rr: p.netRR,
      };
      const [signal, msg] = await issue(db, d, snap.settings, contract, fundingRate);
      issueMessage = msg;
      if (signal) {
        const meta = {
          strategy: "line_pattern", setup: p.setup, direction: p.direction, similarity: p.similarity,
          dominance: p.dominance, match_count: p.matchCount, line_touches: p.lineTouches,
          score_parts: p.scoreParts, net_rr: p.netRR, scenario: p.scenario,
          bullish_scenario: best.analysis.patterns.bullish, bearish_scenario: best.analysis.patterns.bearish,
          path_checked: false, path_invalidated: false,
        };
        await store.kvSet(db, signalKey(signal.id), meta);
        const chartUrl = patternChartUrl(best.candles, best.analysis.lines, best.analysis.patterns, {
          direction: p.direction, setup: p.setup, score: p.score, netRR: p.netRR, entry: p.entry, stopLoss: p.stopLoss, takeProfit: p.takeProfit,
        });
        issued = { signal, pattern: meta, chartUrl };
        await notify("pattern_signal", issued);
      }
      }
    } catch (e) {
      issueMessage = e.message;
      await store.log(db, "ERROR", "pattern-issue", `${best.symbol}: ${e.message}`);
    }
  }

  let backtest = null;
  try {
    const job = await import("./pattern_backtest_job.js");
    const status = await job.patternBacktestStatus(db);
    if (status.active) {
      backtest = await job.processPatternBacktest(db, kc, now);
      if (backtest.completed) await notify("pattern_backtest", { text: job.formatPatternBacktest(backtest.job) });
    }
  } catch (e) { await store.log(db, "WARN", "pattern-backtest", e.message); }
  return {
    active: true, timeframe: config.timeframe, symbols: symbols.length, ready, bootstrapping: symbols.length - ready, bootstrapped, refreshed: refreshBatch,
    scanned: ready, loaded: Object.keys(caches).length, analysisPending, candidates: candidates.length,
    best: best ? { symbol: best.symbol, score: best.analysis.signal.score, direction: best.analysis.signal.direction, setup: best.analysis.signal.setup } : null,
    issued: issued ? issued.signal.id : null, issue: issueMessage, backtest, kucoinCalls: kc.calls,
  };
}
