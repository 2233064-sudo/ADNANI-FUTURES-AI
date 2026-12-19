import { KuCoin, tfMs, findGaps, KLINE_PAGE } from "./kucoin.js";
import * as store from "./store.js";
import { lastClosedBar } from "./service.js";
import { patternWalkForwardStep } from "./line_pattern_backtest.js";
import { patternConfig } from "./pattern_mode.js";
import { validateLinePatternConfig } from "./line_pattern_strategy.js";

const JOB_KEY = "pattern:backtest:job";
const HISTORY_KEY = "pattern:backtest:history";
const HISTORY_LIMIT = 12;
const datasetKey = (symbol, timeframe = "1m") => `pattern:backtest:data:${timeframe}:${symbol}`;
const partialDatasetKey = (symbol, timeframe = "1m") => `pattern:backtest:download:${timeframe}:${symbol}`;

const REQUEST_BUDGET = 38;
const DOWNLOAD_REQUEST_RESERVE = 8;
const DOWNLOAD_MAX_PAGES_PER_TICK = 12;
function estimateDatasetRequests(config) {
  const klinePages = Math.ceil(config.backtestBars / KLINE_PAGE) + 2;
  const fundingDays = config.backtestBars * tfMs(config.backtestTimeframe || config.timeframe) / 86400000;
  const fundingChunks = Math.max(1, Math.ceil(fundingDays / 30));
  return { klinePages, fundingChunks, total: klinePages + fundingChunks };
}

export async function startPatternBacktest(db, symbols, actor, options = {}) {
  const existing = await store.kvGet(db, JOB_KEY, null);
  if (existing?.active) throw new Error("a pattern backtest is already running");
  const baseConfig = await patternConfig(db);
  const config = validateLinePatternConfig({ ...baseConfig, ...(options.timeframe ? { backtestTimeframe: options.timeframe } : {}) });
  const estimate = estimateDatasetRequests(config);
  if (estimate.total > REQUEST_BUDGET) {
    throw new Error(`backtest dataset needs ${estimate.total} KuCoin requests (${estimate.klinePages} candle pages + ${estimate.fundingChunks} funding windows); current timeframe/history exceeds the safe per-run budget of ${REQUEST_BUDGET}. Reduce timeframe or backtestBars.`);
  }
  const now = Date.now();
  const job = {
    active: true, completed: false, symbols: [...new Set(symbols)], index: 0,
    reports: {}, errors: {}, attempts: {}, started_at: now, updated_at: now, started_by: String(actor),
    timeframe: config.backtestTimeframe, bars: config.backtestBars, folds: config.backtestFolds, config,
    keepDataset: options.keepDataset === true,
  };
  if (!job.symbols.length) throw new Error("no symbols configured for backtest");
  await store.kvSet(db, JOB_KEY, job);
  return job;
}

export async function patternBacktestStatus(db) {
  return await store.kvGet(db, JOB_KEY, { active: false, completed: false, symbols: [], index: 0, reports: {}, errors: {} });
}

export async function patternBacktestHistory(db) {
  const rows = await store.kvGet(db, HISTORY_KEY, []);
  return Array.isArray(rows) ? rows : [];
}

export async function recordPatternBacktestHistory(db, job, now = Date.now()) {
  if (!job?.completed) return null;
  const id = String(job.started_at || now);
  const history = await patternBacktestHistory(db);
  const results = Object.fromEntries(Object.entries(job.reports || {}).map(([symbol, report]) => {
    const m = report.metrics || {};
    return [symbol, {
      total_trades: m.total_trades ?? 0, win_rate: m.win_rate ?? null,
      profit_factor: m.profit_factor ?? null, net_r: m.net_r ?? null,
      max_drawdown_r: m.max_drawdown_r ?? 0, expectancy_r: m.expectancy_r ?? null,
      sample_status: m.sample_status || "UNKNOWN",
      rejection_diagnostics: report.rejection_diagnostics || {},
      assumptions: report.assumptions || {},
    }];
  }));
  const reportEntries = Object.entries(job.reports || {});
  const reports = reportEntries.map(([, report]) => report);
  const fundingRowsBySymbol = Object.fromEntries(reportEntries.map(([symbol, report]) => [symbol, Number(report.assumptions?.funding_rows || 0)]));
  const entry = {
    id, started_at: job.started_at || now, completed_at: now,
    started_by: job.started_by || null, timeframe: job.timeframe || null,
    bars: job.bars || null, folds: job.folds || null,
    symbols: [...(job.symbols || [])], completed_symbols: Object.keys(results),
    skipped: { ...(job.skipped || {}) }, errors: { ...(job.errors || {}) },
    config: { ...(job.config || {}) }, results,
    assumptions: {
      research_only: true, orders_sent: false,
      no_lookahead: reports.length > 0 && reports.every((report) => report.assumptions?.no_lookahead === true),
      fees_included: true, slippage_included: true,
      funding_included: reports.length > 0 && reports.every((report) => Number(report.assumptions?.funding_rows || 0) > 0),
      funding_rows_by_symbol: fundingRowsBySymbol,
    },
  };
  await store.kvSet(db, HISTORY_KEY, [entry, ...history.filter((x) => x.id !== id)].slice(0, HISTORY_LIMIT));
  job.history_recorded_at = now;
  await store.kvSet(db, JOB_KEY, job);
  return entry;
}

export function formatPatternBacktestHistory(rows = []) {
  if (!rows.length) return "📚 هنوز سابقه‌ای از بک‌تست الگو ثبت نشده است.";
  const lines = ["📚 <b>تاریخچه بک‌تست‌های الگو</b>", "فقط نتایج پژوهشی؛ بدون سفارش واقعی."];
  for (const run of rows.slice(0, 8)) {
    const date = run.completed_at ? new Date(run.completed_at).toISOString().slice(0, 16).replace("T", " ") : "-";
    lines.push(`\n<b>${run.timeframe || "-"} | ${date} UTC</b> · ${run.completed_symbols?.length || 0}/${run.symbols?.length || 0} ارز · ${run.bars || "-"} کندل · ${run.folds || "-"} فولد`);
    for (const [symbol, m] of Object.entries(run.results || {}).slice(0, 12)) {
      const win = m.win_rate == null ? "-" : `${(m.win_rate * 100).toFixed(1)}%`;
      lines.push(`${symbol}: ${m.total_trades} معامله | Win ${win} | PF ${m.profit_factor ?? "-"} | Net ${m.net_r ?? "-"}R | MDD ${m.max_drawdown_r}R | ${m.sample_status}`);
    }
    const skipped = Object.keys(run.skipped || {});
    if (skipped.length) lines.push(`نمادهای ردشده: ${skipped.join(", ")}`);
  }
  return lines.join("\n");
}

export async function extendPatternBacktestUniverse(db, symbols = []) {
  const job = await patternBacktestStatus(db);
  if (!job.active || !Array.isArray(symbols) || !symbols.length) return job;
  const known = new Set(job.symbols || []);
  const additions = symbols.map((x) => String(x || "").toUpperCase()).filter((x) => x && !known.has(x));
  if (additions.length) {
    job.symbols = [...(job.symbols || []), ...additions];
    job.updated_at = Date.now();
    await store.kvSet(db, JOB_KEY, job);
  }
  return job;
}

export async function processPatternBacktest(db, kc = new KuCoin(), now = Date.now(), universeSymbols = null) {
  let job = await patternBacktestStatus(db);
  if (!job.active) return { active: false, completed: !!job.completed, job };
  if (Array.isArray(universeSymbols) && universeSymbols.length) job = await extendPatternBacktestUniverse(db, universeSymbols);
  const storedConfig = job.config || await patternConfig(db);
  // Jobs created before the independent backtest timeframe was introduced keep
  // their saved timeframe so an in-flight walk-forward fingerprint is not invalidated.
  const legacyBacktestTimeframe = !Object.hasOwn(storedConfig, "backtestTimeframe");
  const config = validateLinePatternConfig(legacyBacktestTimeframe
    ? { ...storedConfig, backtestTimeframe: job.timeframe || storedConfig.timeframe || "1m" }
    : storedConfig);
  if (legacyBacktestTimeframe) {
    // The validator now adds backtestTimeframe to the config fingerprint. Reset
    // only the current symbol's CPU walk-forward cursor once, while reusing any
    // already downloaded legacy-timeframe dataset and preserving prior reports.
    job.config = config;
    job.timeframe = config.backtestTimeframe;
    job.progressState = null;
    job.updated_at = now;
    await store.kvSet(db, JOB_KEY, job);
  }
  const backtestConfig = validateLinePatternConfig({ ...config, timeframe: config.backtestTimeframe || config.timeframe });
  if (job.index >= job.symbols.length) {
    job.active = false; job.completed = true; job.updated_at = now;
    await recordPatternBacktestHistory(db, job, now);
    return { active: false, completed: true, job };
  }

  const symbol = job.symbols[job.index], tf = backtestConfig.timeframe, step = tfMs(tf);
  try {
    // Candle acquisition is checkpointed page-by-page. The original implementation
    // required all 27 Kline pages plus funding in one invocation, which could defer
    // forever after the live scanner had consumed part of the shared request budget.
    let dataset = await store.kvGet(db, datasetKey(symbol, tf), null);
    if (!dataset || !Array.isArray(dataset.candles) || !Array.isArray(dataset.funding)) {
      const estimate = estimateDatasetRequests(backtestConfig);
      if (estimate.total > REQUEST_BUDGET) {
        job.active = false;
        job.blocked = true;
        job.blocked_reason = `dataset needs ${estimate.total} KuCoin requests (${estimate.klinePages} candle pages + ${estimate.fundingChunks} funding windows), above the safe per-run budget of ${REQUEST_BUDGET}`;
        job.updated_at = now;
        await store.kvSet(db, JOB_KEY, job);
        return { active: false, completed: false, blocked: true, reason: job.blocked_reason, job };
      }

      let partial = await store.kvGet(db, partialDatasetKey(symbol, tf), null);
      if (!partial || partial.timeframe !== tf || !Number.isFinite(partial.start) ||
          !Number.isFinite(partial.end) || !Number.isFinite(partial.nextStart) ||
          !Array.isArray(partial.candles)) {
        const end = lastClosedBar(tf, now);
        partial = {
          symbol, timeframe: tf, start: end - (config.backtestBars - 1) * step,
          end, nextStart: end - (config.backtestBars - 1) * step,
          candles: [], pagesDownloaded: 0, candlesComplete: false, created_at: now,
        };
      }

      if (!partial.candlesComplete) {
        const usedRequests = Number(kc.calls || 0);
        const availablePages = Math.min(
          DOWNLOAD_MAX_PAGES_PER_TICK,
          REQUEST_BUDGET - usedRequests - DOWNLOAD_REQUEST_RESERVE,
        );
        if (availablePages < 1) {
          return {
            active: true, completed: false, deferred: true,
            reason: "request budget reserved for live scanner and scheduled tasks",
            used_requests: usedRequests, request_budget: REQUEST_BUDGET,
            index: job.index, total: job.symbols.length, job,
          };
        }
        const chunk = await kc.klinesChunk(symbol, tf, partial.nextStart, partial.end, {
          nowMs: now, maxPages: availablePages,
        });
        const byTs = new Map(partial.candles.map((c) => [c.ts, c]));
        for (const candle of chunk.candles) byTs.set(candle.ts, candle);
        partial.candles = [...byTs.values()].sort((a, b) => a.ts - b.ts);
        partial.nextStart = chunk.nextStart;
        partial.pagesDownloaded += chunk.pages;
        partial.candlesComplete = chunk.done;
        partial.updated_at = now;
        await store.kvSet(db, partialDatasetKey(symbol, tf), partial);

        if (!partial.candlesComplete) {
          job.downloadProgress = {
            symbol, candles: partial.candles.length, required: config.backtestBars,
            pages: partial.pagesDownloaded, next_page_pending: true,
          };
          job.updated_at = now;
          await store.kvSet(db, JOB_KEY, job);
          return {
            active: true, completed: false, downloading: symbol,
            candles: partial.candles.length, required: config.backtestBars,
            pages: partial.pagesDownloaded, index: job.index, total: job.symbols.length, job,
          };
        }
      }

      const usedForFunding = Number(kc.calls || 0);
      if (usedForFunding + estimate.fundingChunks > REQUEST_BUDGET) {
        job.downloadProgress = {
          symbol, candles: partial.candles.length, required: config.backtestBars,
          pages: partial.pagesDownloaded, funding_pending: true,
        };
        job.updated_at = now;
        await store.kvSet(db, JOB_KEY, job);
        return {
          active: true, completed: false, deferred: true,
          reason: "candle history saved; funding download awaits the next request window",
          used_requests: usedForFunding, estimated_requests: estimate.fundingChunks,
          request_budget: REQUEST_BUDGET, index: job.index, total: job.symbols.length, job,
        };
      }
      if (partial.candles.length < config.backtestBars) {
        throw new Error(`history incomplete: ${partial.candles.length}/${config.backtestBars} closed bars`);
      }
      const exact = partial.candles.slice(-config.backtestBars);
      if (exact[exact.length - 1].ts !== partial.end || findGaps(exact, tf).length) {
        throw new Error("history contains a gap or latest closed candle is missing");
      }
      const funding = await kc.fundingHistory(symbol, partial.start, partial.end + step);
      dataset = { candles: exact, funding, saved_at: now };
      await store.kvSet(db, datasetKey(symbol, tf), dataset);
      await db.prepare("DELETE FROM af_kv WHERE key=?").bind(partialDatasetKey(symbol, tf)).run();
      delete job.downloadProgress;
      job.progressState = null;
    }

    const chunk = patternWalkForwardStep(symbol, dataset.candles, dataset.funding, backtestConfig, job.progressState || null, {
      folds: backtestConfig.backtestFolds,
      decisionStepBars: backtestConfig.backtestStepBars,
      maxDecisions: backtestConfig.backtestDecisionsPerTick,
    });
    job.errors ||= {};
    delete job.errors[symbol];
    job.current_symbol = symbol;
    job.progressState = chunk.state;
    job.updated_at = now;

    if (chunk.completed) {
      job.reports[symbol] = chunk.report;
      job.index++;
      job.progressState = null;
      delete job.current_symbol;
      if (!job.keepDataset) await db.prepare("DELETE FROM af_kv WHERE key=?").bind(datasetKey(symbol, tf)).run();
      if (job.index >= job.symbols.length) { job.active = false; job.completed = true; }
      if (job.completed) await recordPatternBacktestHistory(db, job, now);
      else await store.kvSet(db, JOB_KEY, job);
      return {
        active: job.active, completed: job.completed, processed: symbol,
        index: job.index, total: job.symbols.length, metrics: chunk.report.metrics, job,
      };
    }

    await store.kvSet(db, JOB_KEY, job);
    return {
      active: true, completed: false, processing: symbol, index: job.index,
      total: job.symbols.length, decisions: chunk.state.decisionsProcessed,
      decisions_total: chunk.state.totalDecisions, folds_completed: chunk.state.foldIndex,
      folds_total: config.backtestFolds, job,
    };
  } catch (e) {
    job.errors[symbol] = String(e.message || e).slice(0, 400);
    job.attempts ||= {};
    job.attempts[symbol] = Number(job.attempts[symbol] || 0) + 1;
    const attempts = job.attempts[symbol];
    if (attempts >= 3) {
      job.index++;
      job.skipped ||= {};
      job.skipped[symbol] = { attempts, error: job.errors[symbol], skipped_at: now };
      job.progressState = null;
      delete job.current_symbol;
      await db.batch([
        ...(job.keepDataset ? [] : [db.prepare("DELETE FROM af_kv WHERE key=?").bind(datasetKey(symbol, tf))]),
        db.prepare("DELETE FROM af_kv WHERE key=?").bind(partialDatasetKey(symbol, tf)),
      ]);
      delete job.downloadProgress;
      if (job.index >= job.symbols.length) { job.active = false; job.completed = true; }
    }
    job.updated_at = now;
    if (job.completed) await recordPatternBacktestHistory(db, job, now);
    else await store.kvSet(db, JOB_KEY, job);
    await store.log(db, "WARN", "pattern-backtest", `${symbol}: attempt ${attempts}/3: ${job.errors[symbol]}`);
    return { active: job.active, completed: job.completed, failed: symbol, attempts, skipped: attempts >= 3, error: job.errors[symbol], index: job.index, total: job.symbols.length, job };
  }
}

export function formatPatternBacktest(job) {
  const lines = [
    "🧪 <b>بک‌تست Walk-forward استراتژی الگو</b>",
    `وضعیت: ${job.completed ? "✅ تکمیل" : job.active ? "⏳ در حال اجرا" : "⚪ شروع نشده"}`,
    `پیشرفت ارزها: ${job.index || 0}/${(job.symbols || []).length}`,
    job.downloadProgress ? `دریافت داده: ${job.downloadProgress.symbol} | ${job.downloadProgress.candles}/${job.downloadProgress.required} کندل | ${job.downloadProgress.pages} صفحه دریافت‌شده` : "",
    job.current_symbol ? `ارز در حال پردازش: ${job.current_symbol} | تصمیم‌ها: ${job.progressState?.decisionsProcessed || 0}/${job.progressState?.totalDecisions || 0} | فولدهای تکمیل‌شده: ${job.progressState?.foldIndex || 0}/${job.folds || 0}` : "",
    `نوع اجرا: ${job.timeframe === "5m" ? "مقایسه مستقل ۵ دقیقه‌ای، بدون تغییر اسکن زنده" : "بک‌تست تایم‌فریم فعال"}\nتایم‌فریم: ${job.timeframe || "-"} | کندل: ${job.bars || "-"} | فولد: ${job.folds || "-"}`,
  ].filter(Boolean);
  for (const symbol of job.symbols || []) {
    const r = job.reports?.[symbol], e = job.errors?.[symbol];
    if (r) {
      const m = r.metrics;
      lines.push(`\n<b>${symbol}</b> | معاملات: ${m.total_trades} | Win: ${m.win_rate === null ? "-" : (m.win_rate * 100).toFixed(1) + "%"} | PF: ${m.profit_factor ?? "-"} | MDD: ${m.max_drawdown_r}R | Expectancy: ${m.expectancy_r ?? "-"}R | ${m.sample_status}`);
      const rejected = Object.entries(r.rejection_diagnostics || {}).filter(([key, value]) => key !== "decisions_evaluated" && key !== "accepted_trades" && Number(value) > 0).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 6);
      if (rejected.length) lines.push(`ردهای پرتکرار: ${rejected.map(([key, value]) => `${key}=${value}`).join(" | ")} | تصمیم‌ها: ${r.rejection_diagnostics.decisions_evaluated ?? "-"}`);
    } else if (e) lines.push(`\n<b>${symbol}</b> | ⚠️ ${e}`);
    else lines.push(`\n<b>${symbol}</b> | در صف`);
  }
  return lines.join("\n");
}
