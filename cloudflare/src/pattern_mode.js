import * as store from "./store.js";
import { REGISTRY } from "./filters.js";
import { TIMEFRAMES } from "./kucoin.js";
import { DEFAULT_LINE_PATTERN_CONFIG, validateLinePatternConfig } from "./line_pattern_strategy.js";

const MODE_KEY = "pattern:mode";
const RESTORE_KEY = "pattern:restore";
const CONFIG_KEY = "pattern:config";
const CONFIG_KEYS = new Set(Object.keys(DEFAULT_LINE_PATTERN_CONFIG));

export async function patternMode(db) {
  return (await store.kvGet(db, MODE_KEY, { active: false })) || { active: false };
}
export async function patternConfig(db) {
  return validateLinePatternConfig({ ...DEFAULT_LINE_PATTERN_CONFIG, ...(await store.kvGet(db, CONFIG_KEY, {})) });
}
export async function updatePatternConfig(db, key, raw, actor) {
  if (!CONFIG_KEYS.has(key)) throw new Error(`unknown pattern setting '${key}'`);
  let value = raw;
  if (key !== "timeframe") {
    value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`invalid numeric value for ${key}`);
    if (["historyBars", "patternBars", "matchCount", "projectionBars", "minMatches", "pivotLeft", "pivotRight", "lineLookback", "minTouches", "backtestBars", "backtestFolds", "backtestStepBars", "backtestDecisionsPerTick", "refreshSymbolsPerTick"].includes(key) && !Number.isInteger(value)) throw new Error(`${key} must be an integer`);
  }
  if (!Object.hasOwn(TIMEFRAMES, value) && key === "timeframe") throw new Error(`unsupported timeframe ${value}`);
  const current = await patternConfig(db);
  const next = validateLinePatternConfig({ ...current, [key]: value });
  await store.kvSet(db, CONFIG_KEY, next);
  await db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('pattern_config',?,?,?,?)")
    .bind(key, JSON.stringify(current[key]), JSON.stringify(next[key]), String(actor)).run();
  return next;
}

export async function activatePatternMode(db, actor) {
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

export function summarizePatternProgress(symbols, caches, config) {
  const fingerprint = JSON.stringify(config);
  const rows = symbols.map((symbol) => {
    const row = caches[symbol];
    const candles = Array.isArray(row?.candles) ? row.candles : [];
    const complete = Boolean(row?.timeframe === config.timeframe && row?.complete === true && candles.length >= config.historyBars && !(row.gapCount > 0) && row.latestBarOk !== false);
    const lastTs = candles.length ? candles[candles.length - 1].ts : null;
    const analyzed = complete && row.analysis?.barTime === lastTs && row.analysis?.config === fingerprint;
    const result = row?.analysis?.result;
    const reason = complete
      ? (result?.reason
        ? `${result.reason}${result.diagnostics ? `؛ تطبیق ${result.diagnostics.matchesFound}/${result.diagnostics.requiredMatches}؛ بهترین شباهت ${result.diagnostics.maxSimilarity === null ? "-" : Number(result.diagnostics.maxSimilarity).toFixed(3)}؛ غلبه ${Math.round(Number(result.diagnostics.dominance || 0) * 100)}٪` : ""}`
        : (result?.signal ? `سیگنال ${result.signal.direction}` : analyzed ? "تحلیل انجام شد؛ بدون سیگنال" : "در انتظار تحلیل"))
      : (candles.length ? `داده ناقص ${candles.length}/${config.historyBars}؛ شکاف ${Number(row?.gapCount || 0)}؛ آخرین کندل ${row?.latestBarOk === false ? "غایب" : "موجود"}` : "تاریخچه دریافت نشده");
    return { symbol, candles: candles.length, complete, analyzed, reason };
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
  const symbols = snap.settings.symbols || [];
  const entries = await Promise.all(symbols.map(async (symbol) => [symbol, await store.kvGet(db, `pattern:candles:${symbol}`, null)]));
  const caches = Object.fromEntries(entries);
  const progress = summarizePatternProgress(symbols, caches, c);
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
    for (const item of progress.pendingHistory.slice(0, 6)) lines.push(`• ${item.symbol}: ${item.candles}/${c.historyBars} | ${item.reason}`);
    if (progress.pendingHistory.length > 6) lines.push(`• و ${progress.pendingHistory.length - 6} ارز دیگر`);
  }
  if (progress.pendingAnalysis.length) lines.push(`در صف تحلیل: ${progress.pendingAnalysis.map((x) => x.symbol).slice(0, 6).join("، ")}`);
  const rejected = progress.rows.filter((x) => x.complete && x.analyzed && x.reason && !x.reason.startsWith("سیگنال "));
  if (rejected.length) {
    lines.push("علت نداشتن سیگنال در ارزهای آماده:");
    for (const item of rejected.slice(0, 6)) lines.push(`• ${item.symbol}: ${item.reason}`);
  }
  if (last) lines.push(`آخرین اجرای زمان‌بندی‌شده: آماده ${last.ready ?? last.scanned ?? 0}/${last.symbols || progress.total} | داده بارگذاری‌شده ${last.loaded ?? last.scanned ?? 0} | تحلیل در انتظار ${last.analysisPending || 0} | کاندیدا ${last.candidates || 0} | ${last.issue || "بدون نتیجه ثبت‌شده"}`);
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
