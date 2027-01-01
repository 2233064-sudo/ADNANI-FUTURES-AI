// Local-only AI Council controller. It coordinates verified project telemetry and
// existing deterministic engines; it does not pretend external LLMs are connected.
import * as store from "./store.js";
import { liveStats } from "./api_engines.js";
import { tfMs } from "./kucoin.js";
import { MTF_PRESETS } from "./mtf_strategy.js";
const KEY = "ai:council:state";
// Conservative free-tier safeguard: at most one three-model panel per UTC day.
const INTERVAL_MS = 24 * 60 * 60 * 1000;
const AI_MODELS = Object.freeze([
  // Current, distinct model families already observed in this account's Workers AI usage.
  // JSON is requested in the prompt and accepted only after strict local schema validation.
  { id: "@cf/qwen/qwen3.8-27b", name: "Qwen 3.8 27B", jsonMode: false },
  { id: "@cf/google/gemma-4-26b-a4b-it", name: "Google Gemma 4 26B", jsonMode: false },
  { id: "@cf/zai-org/glm-4.7-flash", name: "Z.ai GLM 4.7 Flash", jsonMode: false },
]);
const DEFAULT_STATE = Object.freeze({ enabled: false, mode: "local-only", provider_status: "AI binding not configured", last_cycle_at: null, last_report: null, last_actor: null });
const htmlSafe = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Admin briefings are sent per chat: a changed safety state is immediate, otherwise
// a compact digest is sent at most once every six hours.
export function councilNoticeDue(state, report, now = Date.now(), chat = "default") {
  const gates = report?.gates || {};
  const signature = JSON.stringify({
    data_healthy: gates.data_healthy === true,
    risk_safe: gates.risk_safe === true,
    owner_pause_preserved: gates.owner_pause_preserved === true,
  });
  const prior = state?.last_admin_notice_by_chat?.[String(chat)] || {};
  const age = prior.at ? now - Date.parse(prior.at) : Infinity;
  return { due: prior.signature !== signature || age >= 6 * 60 * 60 * 1000, signature };
}
export async function councilState(db) {
  const saved = await store.kvGet(db, KEY, null);
  return { ...DEFAULT_STATE, ...(saved && typeof saved === "object" ? saved : {}) };
}
export async function setCouncilEnabled(db, enabled, actor) {
  const before = await councilState(db);
  const next = { ...before, enabled: Boolean(enabled), last_actor: String(actor), changed_at: new Date().toISOString() };
  await db.batch([
    db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(KEY, JSON.stringify(next)),
    db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor,reason) VALUES ('ai_council','enabled',?,?,?,?)").bind(JSON.stringify(before.enabled), JSON.stringify(next.enabled), String(actor), "Telegram AI Council master switch; local-only; signal pause unchanged"),
  ]);
  return next;
}
export function refreshCouncilSafetySnapshot(state, settings, autonomousEnabled, now = Date.now()) {
  if (!state?.last_report) return { ...state, autonomous_issuance_enabled: Boolean(autonomousEnabled) };
  const paused = Boolean(settings?.paused);
  const report = state.last_report;
  const seats = (report.seats || []).map((seat) => seat.id !== "risk" ? seat : ({
    ...seat,
    status: !Number.isFinite(Number(settings?.risk_pct)) || Number(settings.risk_pct) <= 0 || Number(settings.risk_pct) > 1
      ? "VETO_RISK_CONFIG" : paused ? "VETO_PAUSED" : "GUARDED",
    finding: `مکث صدور سیگنال: ${paused ? "روشن" : "خاموش"}؛ ریسک تنظیم‌شده: ${Number(settings?.risk_pct)}%； وضعیت مکث از تنظیم زنده D1 تازه‌سازی شد.`,
  }));
  return {
    ...state,
    autonomous_issuance_enabled: Boolean(autonomousEnabled),
    owner_risk_pct: Number(settings?.risk_pct),
    safety_status_refreshed_at: new Date(now).toISOString(),
    last_report: {
      ...report,
      seats,
      gates: { ...(report.gates || {}), risk_safe: Number.isFinite(Number(settings?.risk_pct)) && Number(settings.risk_pct) > 0 && Number(settings.risk_pct) <= 1, owner_pause_preserved: paused, owner_pause_active: paused },
    },
  };
}

export function refreshCouncilDataSnapshot(state, marketData, heartbeatAgeMs, dataErrors = 0, now = Date.now()) {
  if (!state?.last_report) return state;
  const report = state.last_report;
  const healthy = heartbeatAgeMs !== null && heartbeatAgeMs < 180000 &&
    Number(dataErrors || 0) === 0 && marketData?.healthy !== false;
  const previous = report.market_data || {};
  const changed = previous.enabled !== marketData?.enabled ||
    previous.healthy !== marketData?.healthy ||
    previous.universe_symbols !== marketData?.universe_symbols ||
    previous.expected_bar !== marketData?.expected_bar ||
    JSON.stringify(previous.stale_sample || []) !== JSON.stringify(marketData?.stale_sample || []) ||
    previous.fresh_symbols !== marketData?.fresh_symbols ||
    previous.stale_symbols !== marketData?.stale_symbols ||
    previous.missing_symbols !== marketData?.missing_symbols ||
    previous.data_errors_last_hour !== Number(dataErrors || 0) ||
    report.gates?.data_healthy !== healthy ||
    report.gates?.market_data_fresh !== (marketData?.healthy !== false);
  // Persist only material health changes. The live health endpoint reports the moving heartbeat age.
  if (!changed) return state;
  const checkedAt = new Date(now).toISOString();
  const checkedMarketData = marketData ? { ...marketData, data_errors_last_hour: Number(dataErrors || 0), as_of: checkedAt } : null;
  const seats = (report.seats || []).map((seat) => seat.id !== "data" ? seat : ({
    ...seat,
    status: healthy ? "HEALTHY" : "WARNING",
    finding: `${heartbeatAgeMs === null ? "ضربان زمان‌بندی موجود نیست." : `سن ضربان ${Math.round(heartbeatAgeMs / 1000)} ثانیه؛ خطاهای سیستم اخیر: ${Number(dataErrors || 0)}.`} ${checkedMarketData?.enabled ? `پوشش MTF: ${checkedMarketData.fresh_symbols}/${checkedMarketData.universe_symbols} نماد تازه؛ ${checkedMarketData.stale_symbols} نماد کهنه یا فاقد ارزیابی.${checkedMarketData.stale_details?.length ? ` نمونه: ${checkedMarketData.stale_details.slice(0, 5).map((x) => `${x.symbol}(${x.reason}${x.last_scan_gaps ? `, gap=${x.last_scan_gaps} [trend ${x.last_scan_trend_gaps}/entry ${x.last_scan_entry_gaps}]` : ""}${x.last_scan_stale ? ", missing latest bar" : ""})`).join(", ")}.` : ""}` : ""}`,
  }));
  const nextReport = {
    ...report,
    market_data: checkedMarketData,
    metrics: { ...(report.metrics || {}), market_data: checkedMarketData },
    seats,
    gates: { ...(report.gates || {}), data_healthy: healthy, market_data_fresh: checkedMarketData?.healthy !== false },
    // Preserve original report/evidence generation time: a health poll is not a new evidence build.
    data_status_refreshed_at: checkedAt,
  };
  // This is a data-health check timestamp, not a new evidence snapshot or model review.
  return { ...state, last_report: nextReport, data_status_refreshed_at: checkedAt };
}

export function summarizeMarketDataFreshness({ symbols = [], lastBars = {}, lastScans = {}, expectedBar, staleAfterMs = 30 * 60 * 1000, asOf = Date.now() } = {}) {
  const unique = [...new Set(Array.isArray(symbols) ? symbols.filter((s) => typeof s === "string" && s) : [])];
  const expected = expectedBar == null ? Number.NaN : Number(expectedBar);
  const stale = unique.filter((symbol) => {
    const raw = lastBars[symbol], bar = Number(raw);
    return !Number.isFinite(expected) || raw == null || !Number.isFinite(bar) || bar > expected || expected - bar > staleAfterMs;
  });
  const missing = stale.filter((symbol) => lastBars[symbol] == null || !Number.isFinite(Number(lastBars[symbol])));
  const stale_details = stale.slice(0, 12).map((symbol) => {
    const raw = lastBars[symbol], bar = Number(raw);
    const validBar = raw != null && Number.isFinite(bar);
    const reason = !Number.isFinite(expected) ? "expected_bar_unavailable" :
      !validBar ? "missing_evaluation" : bar > expected ? "future_bar" : "older_than_threshold";
    const scan = lastScans?.[symbol] || null;
    return { symbol, last_bar: validBar ? bar : null,
      age_ms: validBar && Number.isFinite(expected) ? Math.max(0, expected - bar) : null, reason,
      last_scan_at: scan?.at || null, last_scan_reason: scan?.reason || null,
      last_scan_gaps: Number(scan?.gaps) || 0,
      last_scan_trend_gaps: Number(scan?.trend_recent_gaps) || 0,
      last_scan_entry_gaps: Number(scan?.entry_recent_gaps) || 0,
      last_scan_stale: scan?.stale === true, last_scan_late_minutes: Number.isFinite(Number(scan?.late_minutes)) ? Number(scan.late_minutes) : null };
  });
  return {
    enabled: true, healthy: unique.length > 0 && stale.length === 0,
    universe_symbols: unique.length, fresh_symbols: unique.length - stale.length,
    stale_symbols: stale.length, missing_symbols: missing.length,
    stale_after_ms: staleAfterMs, expected_bar: Number.isFinite(expected) ? expected : null,
    as_of: new Date(asOf).toISOString(), stale_sample: stale.slice(0, 12), stale_details,
  };
}

async function loadMarketDataFreshness(db, now = Date.now()) {
  const mode = await store.kvGet(db, "mtf:mode", null);
  if (!mode?.active) return { enabled: false, healthy: true, reason: "MTF research scanner is inactive", as_of: new Date(now).toISOString() };
  const profile = mode.profile || "scalp";
  const preset = MTF_PRESETS[profile] || MTF_PRESETS.scalp;
  const step = tfMs(preset.entryTf);
  const expectedBar = Math.floor(now / step) * step - step;
  const universe = await store.kvGet(db, "universe:active", null);
  const symbols = Array.isArray(universe?.symbols) ? universe.symbols : [];
  if (!symbols.length) return summarizeMarketDataFreshness({ symbols, expectedBar, asOf: now });
  const rows = await db.prepare("SELECT key,value FROM af_kv WHERE key LIKE ?").bind(`mtf:lastbar:${profile}:%`).all();
  const prefix = `mtf:lastbar:${profile}:`;
  const lastBars = Object.fromEntries((rows.results || []).map((r) => [String(r.key).slice(prefix.length), Number(r.value)]));
  // Attach the last MTF evaluation outcome so stale coverage can be diagnosed as
  // candle gaps, missing latest bars, or an overdue retry instead of a bare age.
  const scanRows = await db.prepare("SELECT symbol,details,created_at FROM af_scan_log WHERE timeframe=? AND id IN (SELECT MAX(id) FROM af_scan_log WHERE timeframe=? AND json_valid(details) AND json_extract(details,'$.source')='mtf' AND json_extract(details,'$.profile')=? GROUP BY symbol)")
    .bind(preset.entryTf, preset.entryTf, profile).all();
  const lastScans = {};
  for (const row of scanRows.results || []) {
    let details = {};
    try { details = JSON.parse(row.details || "{}"); } catch {}
    lastScans[row.symbol] = {
      at: row.created_at, reason: details.reason || details.issue || null,
      gaps: details.gaps, trend_recent_gaps: details.trend_recent_gaps,
      entry_recent_gaps: details.entry_recent_gaps, stale: details.stale,
      late_minutes: details.late_minutes,
    };
  }
  return summarizeMarketDataFreshness({ symbols, lastBars, lastScans, expectedBar, asOf: now });
}

export function evaluateCouncilEvidence(input) {
  const trades = Math.max(0, Number(input.trades) || 0), wins = Math.max(0, Number(input.wins) || 0);
  const grossWin = Math.max(0, Number(input.gross_win_r) || 0), grossLoss = Math.max(0, Number(input.gross_loss_r) || 0);
  const expectancy = trades ? Number(input.expectancy_r) : null;
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : null;
  const heartbeatAge = input.heartbeat_age_ms == null ? null : Math.max(0, Number(input.heartbeat_age_ms));
  const dataHealthy = heartbeatAge !== null && heartbeatAge < 180000 && Number(input.data_errors || 0) === 0 && input.market_data?.healthy !== false;
  const sampleSufficient = trades >= 30, evidencePositive = sampleSufficient && expectancy > 0 && pf > 1;
  const paused = Boolean(input.paused), riskPct = Number(input.risk_pct), riskSafe = Number.isFinite(riskPct) && riskPct > 0 && riskPct <= 1;
  const long = Math.max(0, Number(input.long_candidates) || 0), short = Math.max(0, Number(input.short_candidates) || 0), active = Math.max(0, Number(input.active_signals) || 0);
  const engines = input.engine_stats?.engines || {};
  const engineMetric = (id) => engines[id] || { trades: 0, profit_factor: null, expectancy_r: null, evaluations: 0 };
  const quant = engineMetric("C_quant"), smc = engineMetric("B_smc"), mtf = engineMetric("E_mtf"), baseline = engineMetric("baseline");
  const quantReady = Number(quant.trades) >= 30;
  const quantPositive = quantReady && Number(quant.profit_factor) > 1 && Number(quant.expectancy_r) > 0;
  const preliminaryLiveShadowIds = Object.entries(engines).filter(([id, m]) => id !== "baseline" && Number(m.trades) >= 30 &&
    Number(m.profit_factor) > 1 && Number(m.expectancy_r) > 0 && Number(m.delta_expectancy_vs_baseline) > 0).map(([id]) => id).sort();
  const liveWindow = input.engine_stats ? { days: Number(input.engine_stats.days) || null, window_start: input.engine_stats.window_start || null, as_of: input.engine_stats.as_of || null, cohort: input.engine_stats.cohort || "unspecified", rows: Number(input.engine_stats.rows) || 0, resolved_statuses: Array.isArray(input.engine_stats.resolved_statuses) ? input.engine_stats.resolved_statuses : [] } : null;
  return {
    verdict: "MONITORING_ONLY", publish_allowed: false, settings_change_allowed: false,
    metrics: { trades, wins, win_rate: trades ? wins / trades : null, profit_factor: Number.isFinite(pf) ? pf : null, expectancy_r: expectancy, gross_win_r: grossWin, gross_loss_r: grossLoss, signals_issued_90d: Math.max(0, Number(input.signals_issued_90d) || 0), signals_active_now: active, issued_window_days: 90, closed_window_days: 90, market_data: input.market_data || null },
    engine_evidence_scope: liveWindow, preliminary_live_shadow_screen_passes: preliminaryLiveShadowIds,
    seats: [
      { id: "coordinator", name: "مدیر ارشد", status: "COMPLETE", finding: "گزارش هفت نقش از داده‌های تأییدشده جمع‌بندی شد؛ اختیار عبور از محدودیت‌ها ندارد." },
      { id: "market", name: "تحلیل‌گر ساختار بازار", status: "OBSERVATION", finding: `آخرین ارزیابی‌ها: LONG=${long}، SHORT=${short}؛ Shadow اسمارت‌مانی ${smc.trades} معامله و MTF ${mtf.trades} معامله حل‌شده دارد. این‌ها رأی موتورهای پژوهشی‌اند، نه سیگنال زنده.` },
      { id: "quant", name: "پژوهشگر کمی", status: quantReady ? (quantPositive ? "POSITIVE_NOT_PROMOTED" : "REJECT") : "INSUFFICIENT_SAMPLE", finding: `موتور C_Quant: ${quant.trades} معامله حل‌شده، PF=${quant.profit_factor == null ? "ناموجود" : Number(quant.profit_factor).toFixed(2)}، امیدریاضی=${quant.expectancy_r == null ? "ناموجود" : Number(quant.expectancy_r).toFixed(3) + "R"}؛ پایه: ${baseline.trades} معامله، PF=${baseline.profit_factor == null ? "ناموجود" : Number(baseline.profit_factor).toFixed(2)}. این نتایج Shadow هستند و مجوز فعال‌سازی نیستند.` },
      { id: "risk", name: "مسئول ریسک", status: riskSafe ? (paused ? "VETO_PAUSED" : "GUARDED") : "VETO_RISK_CONFIG", finding: `مکث صدور سیگنال: ${paused ? "روشن" : "خاموش"}؛ ریسک تنظیم‌شده: ${Number.isFinite(riskPct) ? riskPct + "%" : "نامشخص"}؛ سیگنال فعال: ${active}.` },
      { id: "skeptic", name: "منتقد مستقل", status: "NO_PROMOTION", finding: preliminaryLiveShadowIds.length
        ? `غربال مقدماتی زنده ۹۰روزه این موتورهای Shadow را با حداقل ۳۰ نتیجه حل‌شده، PF>1، امیدریاضی مثبت و برتری امیدریاضی نسبت به Baseline یافته است: ${preliminaryLiveShadowIds.join(", ")}؛ این هنوز تأیید OOS نیست.`
        : "در پنجره زنده ۹۰روزه هیچ موتور Shadow (به‌جز Baseline) هم‌زمان شرط حداقل ۳۰ نتیجه حل‌شده، PF>1، امیدریاضی مثبت و برتری نسبت به Baseline را ندارد؛ ارتقا ممنوع است." },
      { id: "data", name: "ناظر داده و عملیات", status: dataHealthy ? "HEALTHY" : "WARNING", finding: `${heartbeatAge === null ? "ضربان زمان‌بندی موجود نیست." : `سن ضربان ${Math.round(heartbeatAge / 1000)} ثانیه؛ خطاهای سیستم اخیر: ${Number(input.data_errors || 0)}.`} ${input.market_data?.enabled ? `پوشش MTF: ${input.market_data.fresh_symbols}/${input.market_data.universe_symbols} نماد تازه؛ ${input.market_data.stale_symbols} نماد کهنه یا فاقد ارزیابی.` : ""}` },
      { id: "operations", name: "مدیر عملیات تلگرام", status: "LOCAL_ONLY", finding: "وضعیت ربات و گزارش‌ها از پایگاه داده خوانده شد؛ هیچ فرمان مخرب یا پیام همگانی اجرا نشد." },
    ],
    engine_evidence: Object.fromEntries(Object.entries(engines).map(([id, m]) => [id, {
      evaluations: m.evaluations, trades: m.trades, profit_factor: m.profit_factor, expectancy_r: m.expectancy_r,
      delta_expectancy_vs_baseline: m.delta_expectancy_vs_baseline, by_pair: m.by_pair || {}, by_reason: m.by_reason || {},
      by_regime: m.by_regime || {}, by_direction: { LONG: m.long || {}, SHORT: m.short || {} },
      by_trade_reason_family: m.by_trade_reason_family || {}, by_rejection_reason_family: m.by_rejection_reason_family || {},
    }])),
    gates: { data_healthy: dataHealthy, market_data_fresh: input.market_data?.healthy !== false, risk_safe: riskSafe, sample_sufficient: sampleSufficient, evidence_positive: evidencePositive, owner_pause_preserved: paused, owner_pause_active: paused },
    evidence_snapshot_at: input.evidence_snapshot_at || new Date(Number(input.now_ms) || Date.now()).toISOString(),
    market_data: input.market_data || null,
    generated_at: new Date(Number(input.now_ms) || Date.now()).toISOString(),
  };
}

function parseReview(raw) {
  const text = String(raw || "").trim();
  let x = null;
  try { x = JSON.parse(text); } catch {}
  const keys = x && typeof x === "object" && !Array.isArray(x) ? Object.keys(x).sort() : [];
  const expectedKeys = ["main_concern", "stance", "strongest_evidence", "validation_step"];
  const exactSchema = keys.length === expectedKeys.length && keys.every((key, index) => key === expectedKeys[index]);
  const validStance = exactSchema && ["SUPPORT", "CONCERN", "NEUTRAL"].includes(x.stance);
  const boundedStrings = exactSchema && [
    ["strongest_evidence", 300], ["main_concern", 300], ["validation_step", 240],
  ].every(([key, max]) => typeof x[key] === "string" && x[key].trim().length > 0 && x[key].length <= max);
  if (validStance && boundedStrings) return {
    stance: x.stance, structured: true,
    strongest_evidence: x.strongest_evidence,
    main_concern: x.main_concern,
    validation_step: x.validation_step,
  };
  const lower = text.toLowerCase();
  const inferred = /weak|negative|concern|risk|insufficient|ضعف|منفی|نگران|ناکافی|رد/.test(lower) ? "CONCERN" :
    /positive|strong|supports|مثبت|قوی|تأیید/.test(lower) ? "SUPPORT" : "NEUTRAL";
  return { stance: inferred, structured: false, strongest_evidence: "",
    main_concern: text.slice(0, 500), validation_step: "خروجی JSON دقیق، کامل و مطابق schema نبود؛ این برداشت رأی معتبر محسوب نمی‌شود." };
}
export function adjudicateResearch(engineEvidence = {}, oosEvidence = [], reviews = []) {
  const rowsByEngine = {};
  for (const row of oosEvidence || []) {
    if (!row?.engine || !row.symbol || !row.timeframe) continue;
    const pairKey = [row.symbol, row.timeframe].join("|");
    const prior = rowsByEngine[row.engine]?.[pairKey];
    if (!rowsByEngine[row.engine]) rowsByEngine[row.engine] = {};
    if (!prior || Number(row.id || 0) > Number(prior.id || 0)) rowsByEngine[row.engine][pairKey] = row;
  }
  const engines = {};
  const baselinePairs = engineEvidence?.baseline?.by_pair || {};
  const baselineRows = Object.values(rowsByEngine.baseline || {});
  const baseline_oos_pairs = baselineRows.map((row) => {
    const key = [row.symbol, row.timeframe].join("|"), livePair = baselinePairs[key] || null, o = row.oos || {};
    const folds = Array.isArray(o.folds) ? o.folds.filter(Number.isFinite) : [];
    const ciLower = Number(o.expectancy_ci95?.lower), bootstrapP = Number(row.verdict?.bootstrap_p);
    const oosPass = row.status === "ELIGIBLE_FOR_SHADOW_PROMOTION" && Number(o.trades) >= 30 && Number(o.pf) > 1 &&
      Number(o.expectancy_r) > 0 && folds.length >= 3 && folds.every((v) => v > 0) &&
      Number.isFinite(ciLower) && ciLower > 0 && Number.isFinite(bootstrapP) && bootstrapP <= 0.05;
    const livePass = Boolean(livePair && Number(livePair.trades) >= 30 && Number(livePair.profit_factor) > 1 && Number(livePair.expectancy_r) > 0);
    return { symbol: row.symbol, timeframe: row.timeframe, status: row.status, oos_trades: Number(o.trades) || 0,
      oos_pf: o.pf ?? null, oos_expectancy_r: o.expectancy_r ?? null, expectancy_ci95: o.expectancy_ci95 || null,
      bootstrap_p: row.verdict?.bootstrap_p ?? null, live_trades: Number(livePair?.trades) || 0,
      live_pf: livePair?.profit_factor ?? null, live_expectancy_r: livePair?.expectancy_r ?? null,
      oos_pass: oosPass, live_pair_pass: livePass,
      decision: oosPass && livePass ? "BASELINE_PAIR_QUALIFIED" : "BASELINE_PAIR_NOT_QUALIFIED" };
  });
  for (const [id, live] of Object.entries(engineEvidence || {})) {
    if (id === "baseline") continue;
    const pairRows = Object.values(rowsByEngine[id] || {});
    const oosPairs = pairRows.map((row) => {
      const key = [row.symbol, row.timeframe].join("|");
      const livePair = live.by_pair?.[key] || null;
      const basePair = baselinePairs[key] || null;
      const o = row.oos || {};
      const folds = Array.isArray(o.folds) ? o.folds.filter(Number.isFinite) : [];
      const ciLower = Number(o.expectancy_ci95?.lower);
      const pairedLower = Number(row.verdict?.paired_vs_baseline?.ci95?.[0]);
      const pAdjusted = Number(row.verdict?.bootstrap_p_adjusted);
      const oosPass = row.status === "ELIGIBLE_FOR_SHADOW_PROMOTION" && Number(o.trades) >= 30 &&
        Number(o.pf) > 1 && Number(o.expectancy_r) > 0 && folds.length >= 3 && folds.every((v) => v > 0) &&
        Number.isFinite(ciLower) && ciLower > 0 && Number.isFinite(pAdjusted) && pAdjusted <= 0.05 &&
        Number.isFinite(pairedLower) && pairedLower > 0;
      const livePass = Boolean(livePair && basePair && Number(livePair.trades) >= 30 &&
        Number(livePair.profit_factor) > 1 && Number(livePair.expectancy_r) > 0 &&
        Number(livePair.delta_expectancy_vs_baseline) > 0 && Number(basePair.trades) >= 30);
      return { symbol: row.symbol, timeframe: row.timeframe, oos_status: row.status, oos_trades: Number(o.trades) || 0,
        oos_pf: o.pf ?? null, oos_expectancy_r: o.expectancy_r ?? null,
        expectancy_ci95: o.expectancy_ci95 || null, bootstrap_p: row.verdict?.bootstrap_p ?? null,
        bootstrap_p_adjusted: row.verdict?.bootstrap_p_adjusted ?? null,
        paired_vs_baseline: row.verdict?.paired_vs_baseline || null,
      rejection_reasons: Array.isArray(row.verdict?.reasons) ? row.verdict.reasons.slice(0, 3) : [],
      edge_proven: row.verdict?.edge_proven === true, oos_pass: oosPass,
        live_pair_pass: livePass, live_trades: Number(livePair?.trades) || 0,
        live_pf: livePair?.profit_factor ?? null, live_expectancy_r: livePair?.expectancy_r ?? null,
        oos_diagnostics: o.diagnostics || null,
        decision: oosPass && livePass ? "ELIGIBLE_FOR_OWNER_REVIEW" : "KEEP_SHADOW_AND_RESEARCH" };
    });
    const liveTrades = Number(live.trades) || 0;
    const livePass = liveTrades >= 30 && Number(live.profit_factor) > 1 && Number(live.expectancy_r) > 0 &&
      Number(live.delta_expectancy_vs_baseline) > 0;
    const pairQualified = oosPairs.some((pair) => pair.decision === "ELIGIBLE_FOR_OWNER_REVIEW");
    engines[id] = { live_pass: livePass, live_trades: liveTrades, live_pf: live.profit_factor ?? null,
      live_expectancy_r: live.expectancy_r ?? null, oos_pairs: oosPairs,
      decision: pairQualified ? "ELIGIBLE_FOR_OWNER_REVIEW" :
        liveTrades < 30 ? "INSUFFICIENT_LIVE_SAMPLE" : !livePass ? "KEEP_SHADOW_AND_RESEARCH" :
        "OOS_VALIDATION_REQUIRED" };
  }
  const validReviews = AI_MODELS.map((expected) => reviews.find((r) =>
    r.status === "OK" && r.name === expected.name && r.review?.structured === true)).filter(Boolean);
  const stances = validReviews.map((r) => r.review.stance);
  const counts = Object.fromEntries(["SUPPORT","CONCERN","NEUTRAL"].map((s) => [s, stances.filter((x) => x === s).length]));
  const disagreement = validReviews.length !== 3
    ? `اجماع معتبر تشکیل نشد: فقط ${validReviews.length} از ۳ پاسخ، ساختاریافته و کامل بود؛ برداشت متنی رأی محسوب نمی‌شود.`
    : new Set(stances.filter((s) => s !== "NEUTRAL")).size > 1 || counts.NEUTRAL > 0 && stances.some((s) => s !== "NEUTRAL")
      ? "اختلاف نظر ثبت شد؛ هیچ رأیی به‌تنهایی ملاک نیست."
      : "اختلاف صریح در برچسب موضع شناسایی نشد.";
  const oosStatusCounts = {};
  for (const row of oosEvidence || []) oosStatusCounts[row.status || "UNKNOWN"] = (oosStatusCounts[row.status || "UNKNOWN"] || 0) + 1;
  return { stage: "DETERMINISTIC_STATISTICAL_ADJUDICATION", model_reviews: reviews.length,
    valid_structured_reviews: validReviews.length, stance_counts: counts, disagreement, baseline_oos_pairs,
    oos_status_counts: oosStatusCounts, oos_report_count: (oosEvidence || []).length, engines,
    policy: "هیچ موتور با این داوری فعال نمی‌شود. نتیجه ELIGIBLE_FOR_OWNER_REVIEW فقط اجازه بررسی انسانی و PR مستقل است؛ فعال‌سازی خودکار ممنوع است." };
}
export function backfillDeliberation(report, oosEvidence = [], forceRefresh = false) {
  if (!report?.ai_panel) return report;
  const models = (report.ai_panel.models || []).map((model) => model.status === "OK" &&
    (!model.review || typeof model.review.structured !== "boolean")
    ? { ...model, review: parseReview(model.finding) } : model);
  const needsAdjudicationRefresh = forceRefresh ||
    !Number.isInteger(report.ai_panel.adjudication?.valid_structured_reviews) ||
    models.some((model) => model.status === "OK" && typeof model.review?.structured !== "boolean");
  const ai_panel = { ...report.ai_panel, models,
    adjudication: needsAdjudicationRefresh
      ? adjudicateResearch(report.engine_evidence || {}, oosEvidence, models.filter((m) => m.status === "OK"))
      : report.ai_panel.adjudication };
  return { ...report, oos_evidence: oosEvidence, ai_panel };
}
async function latestOosEvidenceId(db) {
  try {
    const row = await db.prepare("SELECT MAX(id) AS id FROM af_engine_reports").first();
    return Number(row?.id) || 0;
  } catch { return 0; }
}
async function loadOosEvidence(db) {
  try {
    const rows = (await db.prepare("SELECT id,engine,symbol,timeframe,status,oos,verdict FROM af_engine_reports ORDER BY id DESC LIMIT 500").all()).results || [];
    const seen = new Set(), out = [];
    for (const row of rows) {
      const key = [row.engine,row.symbol,row.timeframe].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      try { out.push({ ...row, oos: JSON.parse(row.oos || "{}"), verdict: JSON.parse(row.verdict || "{}") }); } catch {}
    }
    return out;
  } catch { return []; }
}
export function formatCouncilReport(state, report = state.last_report) {
  const panel = report?.ai_panel;
  const deliberation = report?.ai_panel?.adjudication;
  const lines = ["🤖 <b>شورای پژوهشی هوش مصنوعی ADNANI</b>", `وضعیت مدیریت: <b>${state.enabled ? "🟢 روشن" : "⚪ خاموش"}</b>`, `حالت: ${state.mode === "cloudflare-workers-ai" ? "شورای چندمدلی Cloudflare Workers AI" : state.provider_status === "اتصال آماده؛ اجرای مدل‌ها تا تأیید سهمیه رایگان متوقف است" ? "اتصال آماده؛ اجرای مدل‌ها موقتاً متوقف است" : "تحلیل محلی؛ اتصال مدل‌ها در دسترس نیست"}`, `وضعیت مدل‌ها: <b>${htmlSafe(state.provider_status || "نامشخص")}</b>`, `آخرین چرخه شواهد: ${state.last_cycle_at || "هنوز اجرا نشده"}`, `آخرین تحلیل مستقل مدل‌ها: ${panel?.checked_at || "هنوز اجرا نشده"}`,
    `زمان مبنای شواهد مدل‌ها: ${panel?.evidence_snapshot_at || "نامشخص؛ زمان snapshot مدل‌ها ثبت نشده است"}`,
    `شروع تحلیل مدل‌ها: ${panel?.analysis_started_at || "در نسخه قدیمی ثبت نشده"}`,
    `پایان تحلیل مدل‌ها: ${panel?.analysis_completed_at || panel?.checked_at || "هنوز اجرا نشده"}`,
    `آخرین به‌روزرسانی گزارش تجمیعی: ${report?.generated_at || "نامشخص"}`,
    `آخرین تازه‌سازی سلامت داده: ${report?.data_status_refreshed_at || report?.market_data?.as_of || "هنوز ثبت نشده"}`,
    ...(report?.market_data?.stale_details?.length ? [`نمونه علت نمادهای کهنه: ${report.market_data.stale_details.slice(0, 8).map((x) => `${htmlSafe(x.symbol)}: ${x.reason}`).join(" | ")}`] : []),
    "━━━━━━━━━━━━━━"];
  const reportUpdatedAt = Date.parse(report?.generated_at || "");
  const modelCheckedAt = Date.parse(panel?.checked_at || "");
  if (Number.isFinite(reportUpdatedAt) && Number.isFinite(modelCheckedAt) && reportUpdatedAt > modelCheckedAt) {
    lines.push("⚠️ گزارش تجمیعی پس از آخرین تحلیل مدل‌ها تازه‌سازی شده است؛ پاسخ مدل‌ها لزوماً این نسخهٔ جدید را پوشش نمی‌دهند.");
  }
  const dataRefreshAt = Date.parse(report?.data_status_refreshed_at || report?.market_data?.as_of || "");
  if (Number.isFinite(dataRefreshAt) && Number.isFinite(modelCheckedAt) && dataRefreshAt > modelCheckedAt) {
    lines.push("⚠️ وضعیت سلامت داده پس از آخرین تحلیل مدل‌ها به‌روزرسانی شده است؛ پاسخ مدل‌ها لزوماً این وضعیت جدید را پوشش نمی‌دهند.");
  }
  if (panel?.models?.length) {
    lines.push("🧠 <b>تحلیل مستقل سه مدل (بدون مشاهده نظر یکدیگر):</b>");
    for (const model of panel.models) {
      const stanceFa = { SUPPORT: "موافق", CONCERN: "نگران", NEUTRAL: "بی‌طرف" };
      const review = model.review;
      const detail = review
        ? `${review.structured ? "رأی ساختاریافته معتبر" : "تحلیل متنی غیرساختاریافته، موضع استنباطی و غیرقابل استناد به‌عنوان رأی"} | موضع: ${stanceFa[review.stance] || "نامشخص"} | شواهد: ${htmlSafe(review.strongest_evidence || "ذکر نشده")} | نگرانی: ${htmlSafe(review.main_concern || "ذکر نشده")} | گام بعدی: ${htmlSafe(review.validation_step || "ذکر نشده")}`
        : htmlSafe(model.finding || "در این چرخه پاسخ نداد");
      lines.push(`${model.status === "OK" && review?.structured === true ? "✅" : "⚠️"} <b>${htmlSafe(model.name)}:</b> ${model.status === "OK" ? detail : "در این چرخه پاسخ نداد"}`);
    }
  }
  if (deliberation) {
    lines.push("⚖️ <b>اختلاف نظر و داوری آماری:</b>", `رأی ساختاریافته معتبر: ${deliberation.valid_structured_reviews ?? 0}/3`, `مواضع معتبر: موافق ${deliberation.stance_counts?.SUPPORT || 0} | نگران ${deliberation.stance_counts?.CONCERN || 0} | خنثی ${deliberation.stance_counts?.NEUTRAL || 0}`, htmlSafe(deliberation.disagreement));
    const oosStatusSummary = Object.entries(deliberation.oos_status_counts || {}).map(([status, count]) => `${status}: ${count}`).join(" | ");
    lines.push(`گزارش‌های مستقل OOS: ${deliberation.oos_report_count ?? 0}${oosStatusSummary ? ` | ${oosStatusSummary}` : ""}`);
    lines.push("راهنما: REJECTED یعنی شروط ارتقا/برتری آماری کامل نشده‌اند؛ لزوماً به معنی منفی بودن بازده مستقل نیست.");
    for (const [id, item] of Object.entries(deliberation.engines || {})) {
      const pairItems = item.oos_pairs || [];
      const pairs = pairItems.slice(0, 2).map((p) => {
        const ci = p.expectancy_ci95;
        const ciText = ci ? `, CI95 [${ci.lower}, ${ci.upper}]` : "، CI95 ناموجود";
        const pairedCi = p.paired_vs_baseline?.ci95;
        const pairedText = Array.isArray(pairedCi) && pairedCi.length === 2 ? `, CI اختلاف با پایه [${pairedCi[0]}, ${pairedCi[1]}]` : "";
        const rejectionText = p.rejection_reasons?.length ? `; علت: ${p.rejection_reasons.join("؛ ")}` : "";
        const edgeText = p.edge_proven ? "؛ لبه مستقل مثبت گزارش شده" : "";
        return `${p.symbol}/${p.timeframe}: OOS ${p.oos_status || "نامشخص"}، ${p.oos_trades} نتیجه، PF ${p.oos_pf ?? "-"}، E ${p.oos_expectancy_r ?? "-"}${ciText}، p_adj=${p.bootstrap_p_adjusted ?? "-"}${pairedText}${edgeText}؛ زنده هم‌نماد ${p.live_trades}؛ ${p.decision}${rejectionText}`;
      }).join(" | ");
      const more = pairItems.length > 2 ? `؛ ${pairItems.length - 2} جفت دیگر در گزارش کامل` : "";
      lines.push(`• ${id}: ${item.decision} | زنده تجمیعی ${item.live_trades} معامله | ${pairs || "فاقد گزارش OOS هم‌نماد/تایم‌فریم"}${more}`);
      if (["C_quant", "D_orderflow", "E_mtf"].includes(id)) {
        const diagnostics = pairItems.slice(0, 2).map((p) => {
          const d = p.oos_diagnostics || {};
          const families = Object.entries(d.by_reason_family || {}).sort((a, b) => (b[1].trades || 0) - (a[1].trades || 0))
            .slice(0, 2).map(([name, m]) => `${name}: ${m.trades ?? 0} معامله، E=${m.expectancy_r ?? "-"}R`);
          const regimes = Object.entries(d.by_regime || {}).sort((a, b) => (b[1].trades || 0) - (a[1].trades || 0))
            .slice(0, 2).map(([name, m]) => `${name} ${m.expectancy_r ?? "-"}R`);
          if (!p.oos_trades && id === "D_orderflow") return `${p.symbol}: داده تاریخی Order Flow موجود نیست`;
          return `${p.symbol}: ${families.join("؛ ") || "علت معامله‌ای ثبت نشده"}؛ رژیم‌ها: ${regimes.join(", ") || "نمونه ناکافی"}`;
        }).filter(Boolean);
        if (diagnostics.length) lines.push(`  علت OOS: ${diagnostics.join(" | ")}`);
      }
    }
  }
  if (!report) lines.push("هنوز گزارشی تولید نشده است. با روشن بودن شورا، چرخه پایش زمان‌بندی‌شده اجرا می‌شود.");
  else {
    lines.push(`نتیجه: <b>${report.verdict}</b>`, `سیگنال‌های پژوهشی بسته‌شده در ۹۰ روز اخیر: ${report.metrics.trades}`);
    if (Number.isFinite(Number(report.metrics.signals_issued_90d))) lines.push(`سیگنال‌های ثبت‌شده در ۹۰ روز اخیر: ${report.metrics.signals_issued_90d} | سیگنال‌های فعال فعلی: ${report.metrics.signals_active_now ?? 0}`);
    const pf = report.metrics.profit_factor;
    lines.push(`PF: ${pf == null ? "ناموجود" : Number(pf).toFixed(2)} | امیدریاضی: ${report.metrics.expectancy_r == null ? "ناموجود" : Number(report.metrics.expectancy_r).toFixed(3) + "R"}`);
    for (const seat of report.seats) lines.push(`${["HEALTHY","COMPLETE","GUARDED"].includes(seat.status) ? "✅" : seat.status.startsWith("VETO") || seat.status === "REJECT" ? "⛔" : "ℹ️"} <b>${seat.name}:</b> ${seat.finding}`);
    if (report.engine_evidence && Object.keys(report.engine_evidence).length) {
      const scope = report.engine_evidence_scope || {};
      lines.push(`🧩 <b>آمار Shadow در ${scope.days || 90} روز اخیر (بر اساس زمان ثبت ارزیابی، نه زمان بسته‌شدن):</b>`);
      if (scope.as_of) lines.push(`مبنای زمانی: ${scope.as_of} | شروع پنجره: ${scope.window_start || "نامشخص"}`);
      const positive = report.preliminary_live_shadow_screen_passes || [];
      lines.push(`موتورهای Shadow عبورکرده از غربال مقدماتی زنده (غیر از Baseline): ${positive.length ? positive.join(", ") : "هیچ‌کدام"}`);
      for (const [id, m] of Object.entries(report.engine_evidence)) lines.push(`• ${id}: ${m.trades} معامله | PF ${m.profit_factor == null ? "-" : Number(m.profit_factor).toFixed(2)} | امیدریاضی ${m.expectancy_r == null ? "-" : Number(m.expectancy_r).toFixed(3) + "R"}`);
      lines.push("🔎 <b>علت‌یابی C_Quant / D_Orderflow / E_MTF:</b>");
      for (const id of ["C_quant", "D_orderflow", "E_mtf"]) {
        const evidence = report.engine_evidence[id] || {};
        const tradeReasons = Object.entries(evidence.by_trade_reason_family || {}).slice(0, 2)
          .map(([reason, m]) => `${htmlSafe(reason)}: ${m.trades} معامله، PF ${m.profit_factor == null ? "-" : Number(m.profit_factor).toFixed(2)}، E ${m.expectancy_r == null ? "-" : Number(m.expectancy_r).toFixed(3) + "R"}`);
        const rejections = Object.entries(evidence.by_rejection_reason_family || {}).slice(0, 2)
          .map(([reason, m]) => `${htmlSafe(reason)}: ${m.evaluations} ارزیابی`);
        const parts = [];
        if (tradeReasons.length) parts.push(`معاملات: ${tradeReasons.join("؛ ")}`);
        if (rejections.length) parts.push(`عدم ورود: ${rejections.join("؛ ")}`);
        lines.push(`• ${id}: ${parts.length ? parts.join(" | ") : "علت‌یابی زنده هنوز در داده‌های ذخیره‌شده موجود نیست"}`);
      }
    }
    const ownerPause = report.gates.owner_pause_active ?? report.gates.owner_pause_preserved;
    const autonomous = state.autonomous_issuance_enabled === true;
    const baselinePairs = deliberation?.baseline_oos_pairs || [];
    const baselineCandidateReady = baselinePairs.some((p) => p.decision === "BASELINE_PAIR_QUALIFIED");
    const modelReviewReady = state.external_inference_enabled === true && autonomous && state.enabled && !ownerPause &&
      report.gates?.data_healthy === true && report.gates?.risk_safe === true &&
      report.gates?.sample_sufficient === true && report.gates?.evidence_positive === true &&
      report.ai_panel?.success_count === 3 && report.ai_panel?.valid_review_count === 3;
    const candidateReviewReady = modelReviewReady && baselineCandidateReady;
    if (baselinePairs.length) {
      lines.push("📌 <b>صلاحیت Baseline به تفکیک نماد/تایم‌فریم:</b>",
        `جفت‌های عبورکرده از OOS و نمونه زنده: ${baselinePairs.filter((p) => p.decision === "BASELINE_PAIR_QUALIFIED").length}/${baselinePairs.length}`);
      for (const p of baselinePairs.slice(0, 8)) lines.push(`• ${p.symbol}/${p.timeframe}: OOS ${p.status}، ${p.oos_trades} نتیجه، PF ${p.oos_pf ?? "-"}، E ${p.oos_expectancy_r ?? "-"}، p=${p.bootstrap_p ?? "-"}؛ زنده هم‌نماد ${p.live_trades} نتیجه؛ ${p.decision}`);
    }
    const candidateStatus = !modelReviewReady ? "مدل‌ها یا کنترل‌های ایمنی آماده نیستند"
      : !baselineCandidateReady ? "مدل‌ها سالم‌اند؛ در انتظار Baseline واجد OOS و نمونه زنده هم‌نماد"
      : "آماده بررسی نامزدهای واجد شرایط";
    lines.push("━━━━━━━━━━━━━━",
      `درگاه بررسی سه‌مدلی: <b>${candidateStatus}</b>`,
      `وضعیت صدور: <b>این گزارش مجوز صدور نیست؛ هر نامزد Baseline باید OOS همان نماد/تایم‌فریم، داده سالم، ریسک مجاز و رأی متفق سه مدل را جداگانه بگذراند.</b>`,
      `موتورهای Shadow: <b>فقط پژوهشی؛ ارتقا نیازمند OOS معتبر و تأیید مالک است.</b>`,
      `مکث ایمنی مالک: <b>${ownerPause ? "روشن" : "خاموش"}</b>`,
      state.safety_status_refreshed_at ? `آخرین ثبت کامل وضعیت ایمنی: ${state.safety_status_refreshed_at} (ضربان زنده در ردیف ناظر داده جداگانه است)` : "");
  }
  lines.push("", "⚠️ مدل‌ها فقط فرصت مشخص را بررسی می‌کنند؛ حق تغییر Entry/SL/TP، ریسک یا ثبت سفارش ندارند. انتشار پژوهشی فقط پس از اجماع هر سه مدل و عبور از کنترل‌های قطعی ممکن است.");
  return lines.join("\n");
}
export async function runExternalPanel(env, report) {
  if (String(env?.AI_COUNCIL_EXTERNAL_ENABLED || "false").toLowerCase() !== "true") {
    return { status: "paused_free_tier_verification", success_count: 0, models: AI_MODELS.map((m) => ({ ...m, status: "PAUSED" })) };
  }
  if (!env?.AI || typeof env.AI.run !== "function") {
    return { status: "unavailable", success_count: 0, models: AI_MODELS.map((m) => ({ ...m, status: "UNAVAILABLE" })) };
  }
  if (!report?.evidence_snapshot_at || !Number.isFinite(Date.parse(report.evidence_snapshot_at))) {
    return { status: "blocked_missing_evidence_snapshot", success_count: 0, valid_review_count: 0,
      models: AI_MODELS.map((m) => ({ ...m, status: "BLOCKED_MISSING_EVIDENCE_SNAPSHOT" })) };
  }
  const snapshotAt = Date.parse(report.evidence_snapshot_at), reportAt = Date.parse(report.generated_at || "");
  if (Number.isFinite(reportAt) && reportAt - snapshotAt > 5 * 60 * 1000) {
    return { status: "blocked_report_newer_than_evidence", success_count: 0, valid_review_count: 0,
      models: AI_MODELS.map((m) => ({ ...m, status: "BLOCKED_STALE_EVIDENCE_SNAPSHOT" })) };
  }
  // Keep the model context useful but compact: aggregate engine metrics and only the
  // statistical fields required to understand OOS evidence. Large by_pair/reason
  // diagnostics stay in D1 and are never copied into model prompts.
  const engines = Object.fromEntries(Object.entries(report.engine_evidence || {}).map(([id, engine]) => [id, {
    evaluations: engine?.evaluations ?? null,
    trades: engine?.trades ?? null,
    profit_factor: engine?.profit_factor ?? null,
    expectancy_r: engine?.expectancy_r ?? null,
    delta_expectancy_vs_baseline: engine?.delta_expectancy_vs_baseline ?? null,
  }]));
  const allOosRows = Array.isArray(report.oos_evidence) ? report.oos_evidence : [];
  const malformedOosIdentity = allOosRows.some((row) =>
    [row?.engine, row?.symbol, row?.timeframe, row?.status].some((value) => value != null && String(value).length > 128));
  if (malformedOosIdentity) {
    return { status: "blocked_payload_too_large", success_count: 0, valid_review_count: 0,
      models: AI_MODELS.map((m) => ({ ...m, status: "BLOCKED_PAYLOAD_LIMIT" })) };
  }
  const oosEvidence = allOosRows.slice(0, 64).map((row) => ({
    id: row?.id ?? null,
    engine: row?.engine ?? null,
    symbol: row?.symbol ?? null,
    timeframe: row?.timeframe ?? null,
    status: row?.status ?? null,
    oos: {
      trades: row?.oos?.trades ?? null,
      pf: row?.oos?.pf ?? null,
      expectancy_r: row?.oos?.expectancy_r ?? null,
      folds: Array.isArray(row?.oos?.folds) ? row.oos.folds.slice(0, 4) : [],
      expectancy_ci95: row?.oos?.expectancy_ci95 ? {
        lower: row.oos.expectancy_ci95.lower ?? null,
        upper: row.oos.expectancy_ci95.upper ?? null,
        n: row.oos.expectancy_ci95.n ?? null,
      } : null,
    },
    verdict: {
      bootstrap_p: row?.verdict?.bootstrap_p ?? null,
      bootstrap_p_adjusted: row?.verdict?.bootstrap_p_adjusted ?? null,
      paired_vs_baseline: row?.verdict?.paired_vs_baseline ? {
        ci95: row.verdict.paired_vs_baseline.ci95 ?? null,
      } : null,
    },
  }));
  const evidence = {
    evidence_snapshot_at: report.evidence_snapshot_at || null,
    market_data: report.market_data || null,
    verdict: report.verdict,
    metrics: report.metrics,
    gates: report.gates,
    engines,
    oos_report_count: allOosRows.length, oos_reports_included: oosEvidence.length,
    oos_reports_omitted: Math.max(0, allOosRows.length - oosEvidence.length),
    oos_evidence_scope: "bounded_recent_sample; full OOS adjudication is performed deterministically from the complete local evidence set",
    oos_evidence: oosEvidence,
    policy: "Research only. Never propose entries, orders, setting changes, or engine activation.",
  };
  let evidenceText = JSON.stringify(evidence);
  // Keep as many recent compact OOS rows as fit; trim only the model prompt sample.
  // Full OOS evidence remains in D1 and is adjudicated locally without truncation.
  while (evidenceText.length > 10500 && oosEvidence.length > 1) {
    oosEvidence.pop();
    evidence.oos_reports_included = oosEvidence.length;
    evidence.oos_reports_omitted = Math.max(0, allOosRows.length - oosEvidence.length);
    evidenceText = JSON.stringify(evidence);
  }
  // Hard input-size ceiling bounds inference work; malformed oversized evidence still fails closed.
  if (evidenceText.length > 12000) {
    return { status: "blocked_payload_too_large", success_count: 0, valid_review_count: 0,
      models: AI_MODELS.map((m) => ({ ...m, status: "BLOCKED_PAYLOAD_LIMIT" })) };
  }
  const analysis_started_at = new Date().toISOString();
  const lenses = [
    "تمرکز تو: اعتبار آماری، اندازه نمونه، PF، امیدریاضی و خطر بیش‌برازش.",
    "تمرکز تو: کیفیت داده، ساختار بازار، رژیم‌ها و سازگاری شواهد موتورهای Shadow.",
    "تمرکز تو: ریسک، افت سرمایه، آزمون خارج از نمونه و امکان ابطال نتیجه."
  ];
  const results = await Promise.allSettled(AI_MODELS.map(async (model, index) => {
    // All models receive the same frozen evidence and none of the other reviews.
    const prompt = [
      "نقش: داور مستقل شورای پژوهشی ADNANI FUTURES.",
      "فقط شواهد تأییدشده زیر را بررسی کن؛ هیچ عدد یا واقعیت تازه‌ای نساز.",
      "هیچ پیشنهاد LONG/SHORT، سفارش، تغییر تنظیمات یا فعال‌سازی موتور نده.",
      lenses[index],
      'فقط یک شیء JSON معتبر با دقیقاً این کلیدها برگردان: stance (SUPPORT یا CONCERN یا NEUTRAL)، strongest_evidence، main_concern، validation_step.',
      "تمام مقدارها فارسی و کوتاه باشند؛ هر مقدار حداکثر ۱۲۰ نویسه. فقط JSON خام مطابق schema؛ Markdown، کدبلاک، کلید اضافه یا توضیح بیرون JSON ممنوع است.",
      evidenceText
    ].join("\n\n");
    const response = await env.AI.run(model.id, { messages: [
      { role: "system", content: "فقط فارسی پاسخ بده. خروجی فقط یک JSON معتبر، کوتاه و بدون Markdown باشد." },
      { role: "user", content: prompt }
    ], max_tokens: 320, temperature: 0.1, chat_template_kwargs: { enable_thinking: false } });
    const rawFinding = response?.response ?? response?.choices?.[0]?.message?.content ?? response?.result?.response ?? "";
    const finding = typeof rawFinding === "string" ? rawFinding :
      rawFinding && typeof rawFinding === "object" ? JSON.stringify(rawFinding) : "";
    if (!finding.trim()) throw new Error("empty model response");
    return { ...model, status: "OK", finding: finding.trim().slice(0, 1200), review: parseReview(finding), usage: response?.usage || null };
  }));
  const models = results.map((result, index) => result.status === "fulfilled" ? result.value :
    { ...AI_MODELS[index], status: "ERROR", error: String(result.reason?.message || result.reason || "provider error").slice(0, 180) });
  const success_count = models.filter((m) => m.status === "OK").length;
  const adjudication = adjudicateResearch(report.engine_evidence || {}, report.oos_evidence || [], models.filter((m) => m.status === "OK"));
  const valid_review_count = Number(adjudication.valid_structured_reviews) || 0;
  const analysis_completed_at = new Date().toISOString();
  return { status: valid_review_count === AI_MODELS.length ? "healthy" : success_count > 0 ? "degraded" : "failed",
    success_count, valid_review_count, models, adjudication,
    evidence_snapshot_at: report.evidence_snapshot_at,
    analysis_started_at, analysis_completed_at, checked_at: analysis_completed_at };
}
export function councilPanelNeedsRetry(state, now = Date.now()) {
  const panel = state?.last_report?.ai_panel;
  const blocked = panel?.status === "blocked_payload_too_large" ||
    (Array.isArray(panel?.models) && panel.models.length > 0 &&
      panel.models.every((model) => model.status === "BLOCKED_PAYLOAD_LIMIT"));
  const lastRetry = Date.parse(state?.last_payload_retry_at || "");
  return Boolean(blocked && (!Number.isFinite(lastRetry) || now - lastRetry >= 10 * 60 * 1000));
}

export async function runCouncilCycle(env, now = Date.now(), { force = false } = {}) {
  const db = env.DB;
  let state = await councilState(db);
  const externalEnabled = String(env?.AI_COUNCIL_EXTERNAL_ENABLED || "false").toLowerCase() === "true";
  if (state.external_inference_enabled !== externalEnabled) {
    state = { ...state, external_inference_enabled: externalEnabled };
    await store.kvSet(db, KEY, state);
  }
  if (!state.enabled) return { skipped: "disabled" };
  const settings = await store.allSettings(db);
  const autonomousEnabled = String(env?.AI_COUNCIL_AUTONOMOUS_ISSUANCE || "false").toLowerCase() === "true";
  const refreshed = refreshCouncilSafetySnapshot(state, settings, autonomousEnabled, now);
  const previousPause = state.last_report?.gates?.owner_pause_active ?? state.last_report?.gates?.owner_pause_preserved;
  const safetyChanged = refreshed.autonomous_issuance_enabled !== state.autonomous_issuance_enabled ||
    refreshed.owner_risk_pct !== state.owner_risk_pct ||
    (state.last_report ? Boolean(refreshed.last_report?.gates?.owner_pause_active) !== Boolean(previousPause) : false);
  if (safetyChanged) {
    state = refreshed;
    await store.kvSet(db, KEY, state);
  }
  const retryBlockedPanel = councilPanelNeedsRetry(state, now);
  if (state.last_cycle_at && now - Date.parse(state.last_cycle_at) < INTERVAL_MS && !force && !retryBlockedPanel) {
    // Re-check live market freshness every cron tick without spending model inference.
    const liveHeartbeat = await store.kvGet(db, "heartbeat:cron", null);
    const liveHeartbeatAge = liveHeartbeat?.at ? Math.max(0, now - Number(liveHeartbeat.at)) : null;
    const liveErrors = await db.prepare("SELECT COUNT(*) AS n FROM af_logs WHERE level='ERROR' AND created_at>=?").bind(new Date(now - 3600000).toISOString()).first().catch(() => ({ n: 0 }));
    const marketData = await loadMarketDataFreshness(db, now).catch(() => ({ enabled: true, healthy: false, universe_symbols: 0, fresh_symbols: 0, stale_symbols: 0, missing_symbols: 0, reason: "market freshness query failed", as_of: new Date(now).toISOString() }));
    const previousMarket = state.last_report?.market_data || {};
    const marketDataChanged = previousMarket.enabled !== marketData?.enabled ||
      previousMarket.healthy !== marketData?.healthy ||
      previousMarket.fresh_symbols !== marketData?.fresh_symbols ||
      previousMarket.stale_symbols !== marketData?.stale_symbols ||
      previousMarket.missing_symbols !== marketData?.missing_symbols;
    const dataRefreshed = refreshCouncilDataSnapshot(state, marketData, liveHeartbeatAge, Number(liveErrors?.n) || 0, now);
    if (dataRefreshed !== state) {
      state = dataRefreshed;
      await store.kvSet(db, KEY, state);
      if (marketDataChanged) await store.log(db, "INFO", "ai_council", `live market freshness changed; fresh=${marketData.fresh_symbols || 0}/${marketData.universe_symbols || 0}; stale=${marketData.stale_symbols || 0}; no model inference`);
    }
    // Refresh saved statistical adjudication when a new OOS report arrives.
    // Only the indexed MAX(id) is checked each minute; full report rows are read only on change.
    if (state.last_report?.ai_panel) {
      const latestId = await latestOosEvidenceId(db);
      const savedMaxId = Math.max(0, ...(state.last_report.oos_evidence || []).map((r) => Number(r.id) || 0));
      const oosChanged = latestId > savedMaxId;
      const legacyReview = !Number.isInteger(state.last_report.ai_panel.adjudication?.valid_structured_reviews) ||
        (state.last_report.ai_panel.models || []).some((m) => m.status === "OK" && typeof m.review?.structured !== "boolean");
      const scopeMissing = !state.last_report.engine_evidence_scope || !Array.isArray(state.last_report.preliminary_live_shadow_screen_passes);
      const metricsMissing = !Number.isFinite(Number(state.last_report.metrics?.signals_issued_90d));
      const diagnosticsMissing = Object.values(state.last_report.engine_evidence || {}).some((m) =>
        !m || !m.by_trade_reason_family || !m.by_rejection_reason_family);
      if (oosChanged || legacyReview || diagnosticsMissing || scopeMissing || metricsMissing) {
        const freshOos = await loadOosEvidence(db);
        let sourceReport = state.last_report;
        const refreshed = diagnosticsMissing || scopeMissing ? await liveStats(db, 90).catch(() => null) : null;
        const liveHeartbeat = await store.kvGet(db, "heartbeat:cron", null);
        const liveHeartbeatAge = liveHeartbeat?.at ? Math.max(0, now - Number(liveHeartbeat.at)) : null;
        const liveErrors = await db.prepare("SELECT COUNT(*) AS n FROM af_logs WHERE level='ERROR' AND created_at>=?").bind(new Date(now - 3600000).toISOString()).first().catch(() => ({ n: 0 }));
        const marketData = await loadMarketDataFreshness(db, now).catch(() => ({ enabled: true, healthy: false, universe_symbols: 0, fresh_symbols: 0, stale_symbols: 0, missing_symbols: 0, reason: "market freshness query failed", as_of: new Date(now).toISOString() }));
        const issuedStats = metricsMissing
          ? await db.prepare("SELECT COUNT(*) AS n FROM af_signal_events WHERE event='ISSUED' AND created_at>=?")
            .bind(new Date(now - 90 * 86400000).toISOString()).first().catch(() => ({ n: 0 }))
          : null;
        if (refreshed?.engines) {
          const engine_evidence = Object.fromEntries(Object.entries(refreshed.engines).map(([id, m]) => [id, {
            evaluations: m.evaluations, trades: m.trades, profit_factor: m.profit_factor, expectancy_r: m.expectancy_r,
            delta_expectancy_vs_baseline: m.delta_expectancy_vs_baseline, by_pair: m.by_pair || {}, by_reason: m.by_reason || {},
            by_regime: m.by_regime || {}, by_direction: { LONG: m.long || {}, SHORT: m.short || {} },
            by_trade_reason_family: m.by_trade_reason_family || {}, by_rejection_reason_family: m.by_rejection_reason_family || {},
          }]));
          const metrics = sourceReport.metrics || {};
          const rebuilt = evaluateCouncilEvidence({
            trades: metrics.trades, wins: metrics.wins, gross_win_r: metrics.gross_win_r, gross_loss_r: metrics.gross_loss_r,
            expectancy_r: metrics.expectancy_r, heartbeat_age_ms: liveHeartbeatAge,
            data_errors: Number(liveErrors?.n) || 0, market_data: marketData, evidence_snapshot_at: new Date().toISOString(), paused: Boolean(settings.paused), risk_pct: settings.risk_pct,
            active_signals: metrics.signals_active_now ?? 0,
            signals_issued_90d: metricsMissing ? Number(issuedStats?.n) || 0 : metrics.signals_issued_90d,
            engine_stats: refreshed, now_ms: now,
          });
          sourceReport = { ...rebuilt, engine_evidence, ai_panel: sourceReport.ai_panel, oos_evidence: sourceReport.oos_evidence };
        } else if (metricsMissing) {
          sourceReport = { ...sourceReport, metrics: { ...sourceReport.metrics, signals_issued_90d: Number(issuedStats?.n) || 0 } };
        }
        const report = backfillDeliberation(sourceReport, freshOos, oosChanged || diagnosticsMissing || scopeMissing);
        const next = { ...state, last_report: report, last_deliberation_backfill_at: new Date(now).toISOString() };
        await store.kvSet(db, KEY, next);
        const reason = oosChanged ? "new OOS evidence adjudicated against matching live symbol/timeframe" :
          legacyReview ? "legacy model reviews reclassified; unstructured prose is not counted as votes" :
          scopeMissing ? "live evidence cohort and explicit engine qualification refreshed" :
          metricsMissing ? "actual issued research-signal count backfilled separately from closed outcomes" :
          "live engine reason-family diagnostics refreshed";
        await store.log(db, "INFO", "ai_council", reason + "; no new model inference");
        return { report, state: next, deliberation_backfill: legacyReview, oos_evidence_refresh: oosChanged,
          live_diagnostics_refresh: diagnosticsMissing };
      }
    }
    // One-time activation bridge: if the local report predates external inference,
    // run the three-model panel once without rebuilding metrics or bypassing the
    // normal 24-hour evidence-cycle limit. Persist even a failed attempt to avoid
    // repeated free-tier calls on every minute cron.
    if (state.last_report && !state.last_report.ai_panel &&
        String(env?.AI_COUNCIL_EXTERNAL_ENABLED || "false").toLowerCase() === "true") {
      const report = { ...state.last_report, oos_evidence: await loadOosEvidence(db) };
      const aiPanel = await runExternalPanel(env, report).catch((e) => ({
        status: "failed", success_count: 0,
        models: AI_MODELS.map((m) => ({ ...m, status: "ERROR", error: String(e.message || e).slice(0, 180) }))
      }));
      report.ai_panel = aiPanel;
      const next = {
        ...state,
        mode: aiPanel.success_count > 0 ? "cloudflare-workers-ai" : "local-only",
        provider_status: `${aiPanel.success_count}/${AI_MODELS.length} پاسخ؛ ${aiPanel.valid_review_count || 0}/${AI_MODELS.length} رأی ساختاریافته معتبر`,
        last_report: report,
        last_activation_panel_at: new Date(now).toISOString(),
        last_activation_panel_status: aiPanel.status
      };
      await store.kvSet(db, KEY, next);
      await store.log(db, "INFO", "ai_council", `one-time activation panel complete; models=${aiPanel.success_count}/${AI_MODELS.length}`);
      return { report, state: next, activation_panel: true };
    }
    // Return the saved report on every scheduled tick. The caller's notice signature
    // suppresses unchanged messages, while newly detected data-health vetoes are sent
    // immediately even when the 24-hour model-inference window has not elapsed.
    return { report: state.last_report, state, safety_refresh: safetyChanged, data_health_refresh: true };
  }
  const heartbeat = await store.kvGet(db, "heartbeat:cron", null);
  const heartbeatAge = heartbeat?.at ? Math.max(0, now - Number(heartbeat.at)) : null, cutoff = new Date(now - 90 * 86400000).toISOString();
  const stats = await db.prepare("SELECT COUNT(*) AS trades, SUM(CASE WHEN result_r>0 THEN 1 ELSE 0 END) AS wins, SUM(CASE WHEN result_r>0 THEN result_r ELSE 0 END) AS gross_win_r, SUM(CASE WHEN result_r<0 THEN -result_r ELSE 0 END) AS gross_loss_r, AVG(result_r) AS expectancy_r FROM af_signals WHERE result_r IS NOT NULL AND closed_at>=?").bind(cutoff).first();
  const issuedStats = await db.prepare("SELECT COUNT(*) AS n FROM af_signal_events WHERE event='ISSUED' AND created_at>=?").bind(cutoff).first();
  const active = await db.prepare("SELECT COUNT(*) AS n FROM af_signals WHERE status IN ('ACTIVE','TP1_OPEN') AND admin_state IS NULL").first();
  const pairs = await db.prepare("SELECT SUM(CASE WHEN last_decision='LONG' AND last_error IS NULL THEN 1 ELSE 0 END) AS longs, SUM(CASE WHEN last_decision='SHORT' AND last_error IS NULL THEN 1 ELSE 0 END) AS shorts FROM af_pair_state").first();
  const errors = await db.prepare("SELECT COUNT(*) AS n FROM af_logs WHERE level='ERROR' AND created_at>=?").bind(new Date(now - 3600000).toISOString()).first();
  const marketData = await loadMarketDataFreshness(db, now).catch((e) => ({ enabled: true, healthy: false, universe_symbols: 0, fresh_symbols: 0, stale_symbols: 0, missing_symbols: 0, reason: String(e.message || e).slice(0, 160), as_of: new Date(now).toISOString() }));
  const engineStats = await liveStats(db, 90).catch((e) => { store.log(db, "WARN", "ai_council", `engine stats unavailable: ${e.message}`); return null; });
  const report = evaluateCouncilEvidence({ trades: stats?.trades, wins: stats?.wins, gross_win_r: stats?.gross_win_r, gross_loss_r: stats?.gross_loss_r, expectancy_r: stats?.expectancy_r, heartbeat_age_ms: heartbeatAge, data_errors: errors?.n || 0, market_data: marketData, evidence_snapshot_at: new Date().toISOString(), paused: Boolean(settings.paused), risk_pct: settings.risk_pct, active_signals: active?.n || 0, signals_issued_90d: issuedStats?.n || 0, long_candidates: pairs?.longs || 0, short_candidates: pairs?.shorts || 0, engine_stats: engineStats, now_ms: now });
  report.oos_evidence = await loadOosEvidence(db);
  const aiPanel = await runExternalPanel(env, report).catch((e) => ({ status: "failed", success_count: 0, models: AI_MODELS.map((m) => ({ ...m, status: "ERROR", error: String(e.message || e).slice(0, 180) })) }));
  report.ai_panel = aiPanel;
  const next = { ...state, autonomous_issuance_enabled: autonomousEnabled, external_inference_enabled: externalEnabled, last_payload_retry_at: retryBlockedPanel ? new Date(now).toISOString() : (state.last_payload_retry_at || null), safety_status_refreshed_at: new Date(now).toISOString(), mode: aiPanel.success_count > 0 ? "cloudflare-workers-ai" : "local-only", provider_status: aiPanel.status === "paused_free_tier_verification" ? "اتصال آماده؛ اجرای مدل‌ها تا تأیید سهمیه رایگان متوقف است" : `${aiPanel.success_count}/${AI_MODELS.length} پاسخ؛ ${aiPanel.valid_review_count || 0}/${AI_MODELS.length} رأی ساختاریافته معتبر`, last_cycle_at: new Date(now).toISOString(), last_report: report, last_cycle_status: "complete" };
  await store.kvSet(db, KEY, next);
  await store.log(db, "INFO", "ai_council", `local council cycle complete; trades=${report.metrics.trades}; verdict=${report.verdict}; publish=false`);
  return { report, state: next };
}
