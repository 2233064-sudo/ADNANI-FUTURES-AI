import * as store from "./store.js";
import { REGISTRY } from "./filters.js";
import { TIMEFRAMES } from "./kucoin.js";
import { DEFAULT_LINE_PATTERN_CONFIG, validateLinePatternConfig } from "./line_pattern_strategy.js";

const MODE_KEY = "pattern:mode";
const RESTORE_KEY = "pattern:restore";
const CONFIG_KEY = "pattern:config";
const CONFIG_KEYS = new Set(Object.keys(DEFAULT_LINE_PATTERN_CONFIG));
// Detailed setup rejection codes are persisted with each completed symbol analysis.

export async function patternMode(db) {
  return (await store.kvGet(db, MODE_KEY, { active: false })) || { active: false };
}
export async function patternConfig(db) {
  return validateLinePatternConfig({ ...DEFAULT_LINE_PATTERN_CONFIG, ...(await store.kvGet(db, CONFIG_KEY, {})) });
}
export async function updatePatternConfig(db, key, raw, actor) {
  if (!CONFIG_KEYS.has(key)) throw new Error(`unknown pattern setting '${key}'`);
  let value = raw;
  if (!["timeframe", "backtestTimeframe", "targetProjectionMode"].includes(key)) {
    value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`invalid numeric value for ${key}`);
    if (["historyBars", "patternBars", "matchCount", "projectionBars", "minMatches", "pivotLeft", "pivotRight", "lineLookback", "minTouches", "backtestBars", "backtestFolds", "backtestStepBars", "backtestDecisionsPerTick"].includes(key) && !Number.isInteger(value)) throw new Error(`${key} must be an integer`);
  }
  if (["timeframe", "backtestTimeframe"].includes(key) && !Object.hasOwn(TIMEFRAMES, value)) throw new Error(`unsupported timeframe ${value}`);
  const current = await patternConfig(db);
  const next = validateLinePatternConfig({ ...current, [key]: value });
  await store.kvSet(db, CONFIG_KEY, next);
  await db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('pattern_config',?,?,?,?)")
    .bind(key, JSON.stringify(current[key]), JSON.stringify(next[key]), String(actor)).run();
  return next;
}

export async function activatePatternMode(db, actor) {
  const mtf = await store.kvGet(db, "mtf:mode", { active: false });
  if (mtf.active) throw new Error("ابتدا موتور MTF را خاموش و فیلترهای قبلی را بازگردانی کنید.");
  const mode = await patternMode(db);
  if (mode.active) return { changed: false, mode };
  const snap = await store.snapshot(db);
  const saved = Object.fromEntries(Object.entries(snap.filters).map(([id, f]) => [id, { enabled: !!f.enabled, params: f.params }]));
  const now = new Date().toISOString();
  const statements = [
    db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(RESTORE_KEY, JSON.stringify(saved), now),
  ];
  for (const [id, state] of Object.entries(saved)) {
    statements.push(db.prepare("UPDATE af_filter_settings SET enabled=0,version=version+1,updated_at=?,updated_by=? WHERE filter_id=?")
      .bind(now, String(actor), id));
    statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('filter',?,?,?,?)")
      .bind(id, JSON.stringify(state), JSON.stringify({ enabled: false, params: state.params }), String(actor)));
  }
  const nextMode = { active: true, activated_at: now, activated_by: String(actor), timeframe: (await patternConfig(db)).timeframe };
  statements.push(db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
    .bind(MODE_KEY, JSON.stringify(nextMode), now));
  statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('strategy_mode','active','false','true',?)").bind(String(actor)));
  await db.batch(statements);
  return { changed: true, mode: nextMode };
}

export async function restorePreviousFilters(db, actor) {
  const mode = await patternMode(db);
  if (!mode.active) return { changed: false, mode };
  const saved = await store.kvGet(db, RESTORE_KEY, null);
  if (!saved || typeof saved !== "object") throw new Error("saved filter state is missing; refusing unsafe restore");
  const now = new Date().toISOString(), statements = [];
  for (const [id, state] of Object.entries(saved)) {
    if (!REGISTRY[id] || typeof state.enabled !== "boolean" || !state.params) continue;
    const params = JSON.stringify(state.params);
    statements.push(db.prepare("UPDATE af_filter_settings SET enabled=?,params=?,version=version+1,updated_at=?,updated_by=? WHERE filter_id=?")
      .bind(state.enabled ? 1 : 0, params, now, String(actor), id));
    statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('filter',?,?,?,?)")
      .bind(id, JSON.stringify({ enabled: false }), JSON.stringify(state), String(actor)));
  }
  const inactive = { active: false, restored_at: now, restored_by: String(actor) };
  statements.push(db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
    .bind(MODE_KEY, JSON.stringify(inactive), now));
  statements.push(db.prepare("DELETE FROM af_kv WHERE key=?").bind(RESTORE_KEY));
  statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('strategy_mode','active','true','false',?)").bind(String(actor)));
  await db.batch(statements);
  return { changed: true, mode: inactive };
}

export function patternStatusSymbols(settingsSymbols, universe) {
  const active = Array.isArray(universe?.symbols)
    ? [...new Set(universe.symbols.filter((symbol) => /^[A-Z0-9]{2,26}USDTM$/.test(String(symbol || ""))))]
    : [];
  return active.length ? active.slice(0, 50) : (Array.isArray(settingsSymbols) ? settingsSymbols : []);
}

export function summarizePatternProgress(symbols, caches, config, bootstrap = {}) {
  const fingerprint = JSON.stringify(config);
  const rows = symbols.map((symbol) => {
    const row = caches[symbol];
    const candles = Array.isArray(row?.candles) ? row.candles : [];
    const partial = bootstrap[symbol];
    const partialCandles = Array.isArray(partial?.candles) ? partial.candles : [];
    const count = candles.length ? candles.length : partialCandles.length;
    const complete = Boolean(row?.timeframe === config.timeframe && candles.length >= config.historyBars);
    const bootstrapping = !complete && partial?.timeframe === config.timeframe && partialCandles.length > 0;
    const lastTs = candles.length ? candles[candles.length - 1].ts : null;
    const analyzed = complete && row.analysis?.barTime === lastTs && row.analysis?.config === fingerprint;
    const result = row?.analysis?.result || null;
    const patterns = result?.patterns || null;
    const matches = Number(result?.matches ?? patterns?.matches?.length ?? 0);
    const directionalMatches = Number(result?.directionalMatches ?? patterns?.totalDirectional ?? 0);
    const requiredMatches = Number(result?.requiredMatches ?? config.minMatches ?? 0);
    const dominance = Number(result?.dominance ?? patterns?.dominance ?? 0);
    const reason = result?.reason || null;
    const setupRejections = Array.isArray(result?.setupRejections) ? result.setupRejections : [];
    const setupRejected = Boolean(complete && analyzed && !result?.signal && !reason);
    return {
      symbol, candles: count, complete, bootstrapping, analyzed,
      reason, matches, directionalMatches, requiredMatches, dominance, setupRejected, setupRejections,
    };
  });
  return {
    total: rows.length,
    complete: rows.filter((x) => x.complete).length,
    analyzed: rows.filter((x) => x.analyzed).length,
    pendingHistory: rows.filter((x) => !x.complete),
    pendingAnalysis: rows.filter((x) => x.complete && !x.analyzed),
    rows,
  };
}

export async function patternStatusText(db) {
  const mode = await patternMode(db), c = await patternConfig(db), snap = await store.snapshot(db);
  const universe = await store.kvGet(db, "universe:active", null);
  const symbols = patternStatusSymbols(snap.settings.symbols, universe);
  const entries = await Promise.all(symbols.map(async (symbol) => [
    symbol,
    await store.kvGet(db, `pattern:candles:${symbol}`, null),
    await store.kvGet(db, `pattern:bootstrap:data:${symbol}`, null),
  ]));
  const caches = Object.fromEntries(entries.map(([symbol, row]) => [symbol, row]));
  const bootstrap = Object.fromEntries(entries.map(([symbol, , row]) => [symbol, row]));
  const progress = summarizePatternProgress(symbols, caches, c, bootstrap);
  const heartbeat = await store.kvGet(db, "heartbeat:cron", null);
  const last = heartbeat?.pattern;
  const lines = [
    "🎯 استراتژی خطوط + کپی الگوی کندلی",
    `وضعیت: ${mode.active ? "🟢 فعال" : "⚪ غیرفعال"}`,
    `تایم‌فریم: ${c.timeframe} | تاریخچه: ${c.historyBars} کندل بسته`,
    `پیشرفت داده: ${progress.complete}/${progress.total} ارز کامل | در انتظار: ${progress.pendingHistory.length}`,
    `تحلیل جاری: ${progress.analyzed}/${progress.total} ارز`,
  ];
  if (progress.pendingHistory.length) {
    lines.push("تاریخچه ناقص:");
    for (const item of progress.pendingHistory.slice(0, 6)) {
      const suffix = item.bootstrapping ? " | دریافت ادامه دارد" : " | هنوز شروع نشده";
      lines.push(`• ${item.symbol}: ${item.candles}/${c.historyBars}${suffix}`);
    }
    if (progress.pendingHistory.length > 6) lines.push(`• و ${progress.pendingHistory.length - 6} ارز دیگر`);
  }
  if (progress.pendingAnalysis.length) lines.push(`در صف تحلیل: ${progress.pendingAnalysis.map((x) => x.symbol).slice(0, 6).join("، ")}`);
  const reasons = progress.rows.filter((x) => x.complete && x.analyzed && x.reason)
    .reduce((acc, x) => { acc[x.reason] = (acc[x.reason] || 0) + 1; return acc; }, {});
  const setupRejected = progress.rows.filter((x) => x.setupRejected).length;
  if (setupRejected) reasons["رد در مرحله ساخت ستاپ/تأیید خطوط/RR/امتیاز"] = setupRejected;
  const reasonSummary = Object.entries(reasons).map(([reason, count]) => `${reason}: ${count}`).join(" | ");
  if (reasonSummary) lines.push(`علت نبود کاندیدا: ${reasonSummary}`);
  const analyzedRows = progress.rows.filter((x) => x.analyzed);
  if (analyzedRows.length) {
    lines.push("جزئیات تحلیل هر ارز:");
    for (const item of analyzedRows) {
      if (item.reason === "not enough historical matches") {
        lines.push(`• ${item.symbol}: تطبیق ${item.matches}/${item.requiredMatches} | جهت‌دار ${item.directionalMatches}`);
      } else if (item.reason === "query window contains candle gap") {
        lines.push(`• ${item.symbol}: رد به‌علت شکاف در پنجره ${c.patternBars} کندلی`);
      } else if (item.reason === "no dominant scenario") {
        lines.push(`• ${item.symbol}: غلبه ${(item.dominance * 100).toFixed(1)}% | حداقل ${Math.round(c.dominancePct * 100)}%`);
      } else if (item.setupRejected) {
        const labels = {
          no_valid_trendline: "خط روند معتبر پیدا نشد",
          trendline_rejection_not_confirmed: "واکنش معتبر به خط روند تأیید نشد",
          break_retest_confirmation_missing: "شکست و پولبک با کندل تأیید کامل نشد",
          invalid_or_missing_target_stop: "حدضرر یا هدف معتبر نبود",
          net_rr_below_minimum: "نسبت سود به زیان خالص کمتر از حداقل بود",
          score_below_minimum: "امتیاز ستاپ کمتر از حداقل بود",
        };
        const details = item.setupRejections.map((x) => `${x.setup}: ${labels[x.code] || x.code}`);
        lines.push(`• ${item.symbol}: ${details.length ? details.join("؛ ") : "ستاپ بدون علت جزئی ثبت‌شده رد شد"}`);
      } else if (item.reason) {
        lines.push(`• ${item.symbol}: ${item.reason}`);
      } else if (item.matches) {
        lines.push(`• ${item.symbol}: ${item.matches} تطبیق | غلبه ${(item.dominance * 100).toFixed(1)}%`);
      }
    }
  }
  if (last) lines.push(
    `آخرین اجرای زمان‌بندی‌شده: آماده ${last.ready ?? last.scanned ?? 0}/${last.symbols || progress.total} | بررسی ${last.scanned || 0} | کاندیدا ${last.candidates || 0} | ${last.issue || "بدون نتیجه ثبت‌شده"}`,
    `آخرین دور دریافت داده: ${(last.bootstrappedSymbols || []).length} ارز تکمیل‌شده | ${(last.refreshed || []).length} ارز به‌روزرسانی‌شده`,
  );
  lines.push(
    `الگوی مقایسه: ${c.patternBars} کندل | ادامه: ${c.projectionBars}`,
    `حداقل شباهت: ${c.minSimilarity} | غلبه: ${Math.round(c.dominancePct * 100)}%`,
    `تعداد تطبیق: ${c.matchCount} | حداقل تطبیق: ${c.minMatches}`,
    `پیوت: ${c.pivotLeft}/${c.pivotRight} | محدوده خطوط: ${c.lineLookback} | تلرانس: ${c.toleranceAtr} ATR`,
    `حداقل RR خالص: ${c.minNetRR} | حداقل امتیاز: ${c.minScore}`,
    `تازگی سیگنال: حداکثر ${c.maxSignalDelayBars} کندل | انحراف ورود: ${c.maxEntryDriftAtr} ATR`,
    `اسکن چرخشی: ${c.refreshSymbolsPerTick} ارز در هر اجرا`,
    `ابطال: ${c.invalidationBars} کندل | همبستگی کمتر از ${c.invalidationCorrelation}`,
    `وزن امتیاز: شباهت ${c.scoreWeightSimilarity} | غلبه ${c.scoreWeightDominance} | برخورد ${c.scoreWeightTouches} | RR ${c.scoreWeightRR}`,
    `بک‌تست: ${c.backtestBars} کندل | ${c.backtestFolds} فولد | هر ${c.backtestStepBars} کندل | ${c.backtestDecisionsPerTick} تصمیم در هر دقیقه`,
    "حالت اجرا: Paper / فقط سیگنال پژوهشی؛ ارسال سفارش واقعی غیرفعال است.",
    "تغییر پارامتر: /pattern set timeframe 1m یا /pattern set minSimilarity 0.85",
  );
  return lines.join("\n");
}
