// Local-only AI Council controller. It coordinates verified project telemetry and
// existing deterministic engines; it does not pretend external LLMs are connected.
import * as store from "./store.js";
import { liveStats } from "./api_engines.js";
const KEY = "ai:council:state";
// Conservative free-tier safeguard: at most one three-model panel per UTC day.
const INTERVAL_MS = 24 * 60 * 60 * 1000;
const AI_MODELS = Object.freeze([
  { id: "@cf/google/gemma-4-26b-a4b-it", name: "Google Gemma 4" },
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", name: "Meta Llama 3.3 70B" },
  { id: "@cf/qwen/qwen3.8-27b", name: "Qwen 3.8 27B" },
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
export function evaluateCouncilEvidence(input) {
  const trades = Math.max(0, Number(input.trades) || 0), wins = Math.max(0, Number(input.wins) || 0);
  const grossWin = Math.max(0, Number(input.gross_win_r) || 0), grossLoss = Math.max(0, Number(input.gross_loss_r) || 0);
  const expectancy = trades ? Number(input.expectancy_r) : null;
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : null;
  const heartbeatAge = input.heartbeat_age_ms == null ? null : Math.max(0, Number(input.heartbeat_age_ms));
  const dataHealthy = heartbeatAge !== null && heartbeatAge < 180000 && Number(input.data_errors || 0) === 0;
  const sampleSufficient = trades >= 30, evidencePositive = sampleSufficient && expectancy > 0 && pf > 1;
  const paused = Boolean(input.paused), riskPct = Number(input.risk_pct), riskSafe = Number.isFinite(riskPct) && riskPct > 0 && riskPct <= 1;
  const long = Math.max(0, Number(input.long_candidates) || 0), short = Math.max(0, Number(input.short_candidates) || 0), active = Math.max(0, Number(input.active_signals) || 0);
  const engines = input.engine_stats?.engines || {};
  const engineMetric = (id) => engines[id] || { trades: 0, profit_factor: null, expectancy_r: null, evaluations: 0 };
  const quant = engineMetric("C_quant"), smc = engineMetric("B_smc"), mtf = engineMetric("E_mtf"), baseline = engineMetric("baseline");
  const quantReady = Number(quant.trades) >= 30;
  const quantPositive = quantReady && Number(quant.profit_factor) > 1 && Number(quant.expectancy_r) > 0;
  const validatedEngines = Object.entries(engines).filter(([id, m]) => id !== "baseline" && Number(m.trades) >= 30 && Number(m.profit_factor) > 1 && Number(m.expectancy_r) > 0).length;
  return {
    verdict: "MONITORING_ONLY", publish_allowed: false, settings_change_allowed: false,
    metrics: { trades, wins, win_rate: trades ? wins / trades : null, profit_factor: Number.isFinite(pf) ? pf : null, expectancy_r: expectancy, gross_win_r: grossWin, gross_loss_r: grossLoss },
    seats: [
      { id: "coordinator", name: "مدیر ارشد", status: "COMPLETE", finding: "گزارش هفت نقش از داده‌های تأییدشده جمع‌بندی شد؛ اختیار عبور از محدودیت‌ها ندارد." },
      { id: "market", name: "تحلیل‌گر ساختار بازار", status: "OBSERVATION", finding: `آخرین ارزیابی‌ها: LONG=${long}، SHORT=${short}؛ Shadow اسمارت‌مانی ${smc.trades} معامله و MTF ${mtf.trades} معامله حل‌شده دارد. این‌ها رأی موتورهای پژوهشی‌اند، نه سیگنال زنده.` },
      { id: "quant", name: "پژوهشگر کمی", status: quantReady ? (quantPositive ? "POSITIVE_NOT_PROMOTED" : "REJECT") : "INSUFFICIENT_SAMPLE", finding: `موتور C_Quant: ${quant.trades} معامله حل‌شده، PF=${quant.profit_factor == null ? "ناموجود" : Number(quant.profit_factor).toFixed(2)}، امیدریاضی=${quant.expectancy_r == null ? "ناموجود" : Number(quant.expectancy_r).toFixed(3) + "R"}؛ پایه: ${baseline.trades} معامله، PF=${baseline.profit_factor == null ? "ناموجود" : Number(baseline.profit_factor).toFixed(2)}. این نتایج Shadow هستند و مجوز فعال‌سازی نیستند.` },
      { id: "risk", name: "مسئول ریسک", status: riskSafe ? (paused ? "VETO_PAUSED" : "GUARDED") : "VETO_RISK_CONFIG", finding: `مکث صدور سیگنال: ${paused ? "روشن" : "خاموش"}؛ ریسک تنظیم‌شده: ${Number.isFinite(riskPct) ? riskPct + "%" : "نامشخص"}؛ سیگنال فعال: ${active}.` },
      { id: "skeptic", name: "منتقد مستقل", status: "NO_PROMOTION", finding: `از میان موتورهای Shadow، ${validatedEngines} موتور به‌صورت اولیه PF>1 و امیدریاضی مثبت با حداقل ۳۰ معامله دارند؛ این غربال ساده جای آزمون OOS چندگانه و بوت‌استرپ را نمی‌گیرد.` },
      { id: "data", name: "ناظر داده و عملیات", status: dataHealthy ? "HEALTHY" : "WARNING", finding: heartbeatAge === null ? "ضربان زمان‌بندی موجود نیست." : `سن ضربان ${Math.round(heartbeatAge / 1000)} ثانیه؛ خطاهای سیستم اخیر: ${Number(input.data_errors || 0)}.` },
      { id: "operations", name: "مدیر عملیات تلگرام", status: "LOCAL_ONLY", finding: "وضعیت ربات و گزارش‌ها از پایگاه داده خوانده شد؛ هیچ فرمان مخرب یا پیام همگانی اجرا نشد." },
    ],
    engine_evidence: Object.fromEntries(Object.entries(engines).map(([id, m]) => [id, { evaluations: m.evaluations, trades: m.trades, profit_factor: m.profit_factor, expectancy_r: m.expectancy_r, delta_expectancy_vs_baseline: m.delta_expectancy_vs_baseline }])),
    gates: { data_healthy: dataHealthy, risk_safe: riskSafe, sample_sufficient: sampleSufficient, evidence_positive: evidencePositive, owner_pause_preserved: paused },
    generated_at: new Date(Number(input.now_ms) || Date.now()).toISOString(),
  };
}
export function formatCouncilReport(state, report = state.last_report) {
  const panel = report?.ai_panel;
  const lines = ["🤖 <b>شورای هوش مصنوعی ADNANI</b>", `وضعیت مدیریت: <b>${state.enabled ? "🟢 روشن" : "⚪ خاموش"}</b>`, `حالت: ${state.mode === "cloudflare-workers-ai" ? "شورای چندمدلی Cloudflare Workers AI" : state.provider_status === "اتصال آماده؛ اجرای مدل‌ها تا تأیید سهمیه رایگان متوقف است" ? "اتصال آماده؛ اجرای مدل‌ها موقتاً متوقف است" : "تحلیل محلی؛ اتصال مدل‌ها در دسترس نیست"}`, `وضعیت مدل‌ها: <b>${htmlSafe(state.provider_status || "نامشخص")}</b>`, `آخرین چرخه: ${state.last_cycle_at || "هنوز اجرا نشده"}`, "━━━━━━━━━━━━━━"];
  if (panel?.models?.length) {
    lines.push("🧠 <b>اعضای مستقل شورا:</b>");
    for (const model of panel.models) {
      lines.push(`${model.status === "OK" ? "✅" : "⚠️"} <b>${htmlSafe(model.name)}:</b> ${model.status === "OK" ? htmlSafe(model.finding) : "در این چرخه پاسخ نداد"}`);
    }
  }
  if (!report) lines.push("هنوز گزارشی تولید نشده است. با روشن بودن شورا، چرخه پایش زمان‌بندی‌شده اجرا می‌شود.");
  else {
    lines.push(`نتیجه: <b>${report.verdict}</b>`, `معاملات بسته‌شده: ${report.metrics.trades}`);
    const pf = report.metrics.profit_factor;
    lines.push(`PF: ${pf == null ? "ناموجود" : Number(pf).toFixed(2)} | امیدریاضی: ${report.metrics.expectancy_r == null ? "ناموجود" : Number(report.metrics.expectancy_r).toFixed(3) + "R"}`);
    for (const seat of report.seats) lines.push(`${["HEALTHY","COMPLETE","GUARDED"].includes(seat.status) ? "✅" : seat.status.startsWith("VETO") || seat.status === "REJECT" ? "⛔" : "ℹ️"} <b>${seat.name}:</b> ${seat.finding}`);
    if (report.engine_evidence && Object.keys(report.engine_evidence).length) {
      lines.push("🧩 <b>موتورهای Shadow در ۹۰ روز اخیر:</b>");
      for (const [id, m] of Object.entries(report.engine_evidence)) lines.push(`• ${id}: ${m.trades} معامله | PF ${m.profit_factor == null ? "-" : Number(m.profit_factor).toFixed(2)} | امیدریاضی ${m.expectancy_r == null ? "-" : Number(m.expectancy_r).toFixed(3) + "R"}`);
    }
    lines.push("━━━━━━━━━━━━━━", "صدور سیگنال توسط شورا: <b>غیرفعال</b>", `مکث ایمنی صدور سیگنال: <b>${report.gates.owner_pause_preserved ? "روشن و حفظ‌شده" : "خاموش"}</b>`);
  }
  lines.push("", "⚠️ مدل‌ها فقط شواهد را نقد و خلاصه می‌کنند؛ اجازه صدور سیگنال، تغییر تنظیمات یا ثبت سفارش ندارند.");
  return lines.join("\n");
}
export async function runExternalPanel(env, report) {
  // External inference stays disabled until the owner verifies a zero-cost account limit.
  if (String(env?.AI_COUNCIL_EXTERNAL_ENABLED || "false").toLowerCase() !== "true") {
    return { status: "paused_free_tier_verification", success_count: 0, models: AI_MODELS.map((m) => ({ ...m, status: "PAUSED" })) };
  }
  if (!env?.AI || typeof env.AI.run !== "function") {
    return { status: "unavailable", success_count: 0, models: AI_MODELS.map((m) => ({ ...m, status: "UNAVAILABLE" })) };
  }
  const evidence = {
    verdict: report.verdict,
    metrics: report.metrics,
    gates: report.gates,
    engines: report.engine_evidence,
    policy: "Research-only. Do not generate trade entries or orders. Identify data-quality concerns, contradictory evidence, and validation gaps."
  };
  const prompt = [
    "You are an independent reviewer in the ADNANI Futures research council.",
    "Review only the supplied verified summary. Do not invent market facts, prices, signals, or performance.",
    "Do not recommend LONG/SHORT entries. Do not authorize trades or configuration changes.",
    "Return a concise Persian assessment (maximum 70 words): strongest evidence, main concern, and one validation step.",
    JSON.stringify(evidence)
  ].join("\n\n");
  const results = await Promise.allSettled(AI_MODELS.map(async (model) => {
    const response = await env.AI.run(model.id, {
      messages: [
        { role: "system", content: "Be skeptical, evidence-bound, concise, and answer in Persian. Never issue trading instructions." },
        { role: "user", content: prompt }
      ],
      max_tokens: 180,
      temperature: 0.1,
      chat_template_kwargs: { enable_thinking: false }
    });
    const finding = response?.response || response?.choices?.[0]?.message?.content || response?.result?.response || "";
    if (typeof finding !== "string" || !finding.trim()) throw new Error("empty model response");
    return { ...model, status: "OK", finding: finding.trim().slice(0, 1200), usage: response?.usage || null };
  }));
  const models = results.map((result, index) => result.status === "fulfilled"
    ? result.value
    : { ...AI_MODELS[index], status: "ERROR", error: String(result.reason?.message || result.reason || "provider error").slice(0, 180) });
  const success_count = models.filter((m) => m.status === "OK").length;
  return { status: success_count === AI_MODELS.length ? "healthy" : success_count > 0 ? "degraded" : "failed", success_count, models, checked_at: new Date().toISOString() };
}

export async function runCouncilCycle(env, now = Date.now(), { force = false } = {}) {
  const db = env.DB, state = await councilState(db);
  if (!state.enabled) return { skipped: "disabled" };
  if (state.last_cycle_at && now - Date.parse(state.last_cycle_at) < INTERVAL_MS) {
    // One-time activation bridge: if the local report predates external inference,
    // run the three-model panel once without rebuilding metrics or bypassing the
    // normal 24-hour evidence-cycle limit. Persist even a failed attempt to avoid
    // repeated free-tier calls on every minute cron.
    if (state.last_report && !state.last_report.ai_panel &&
        String(env?.AI_COUNCIL_EXTERNAL_ENABLED || "false").toLowerCase() === "true") {
      const report = { ...state.last_report };
      const aiPanel = await runExternalPanel(env, report).catch((e) => ({
        status: "failed", success_count: 0,
        models: AI_MODELS.map((m) => ({ ...m, status: "ERROR", error: String(e.message || e).slice(0, 180) }))
      }));
      report.ai_panel = aiPanel;
      const next = {
        ...state,
        mode: aiPanel.success_count > 0 ? "cloudflare-workers-ai" : "local-only",
        provider_status: `${aiPanel.success_count}/${AI_MODELS.length} مدل پاسخ دادند`,
        last_report: report,
        last_activation_panel_at: new Date(now).toISOString(),
        last_activation_panel_status: aiPanel.status
      };
      await store.kvSet(db, KEY, next);
      await store.log(db, "INFO", "ai_council", `one-time activation panel complete; models=${aiPanel.success_count}/${AI_MODELS.length}`);
      return { report, state: next, activation_panel: true };
    }
    return { skipped: "daily-free-tier-limit" };
  }
  const settings = await store.allSettings(db), heartbeat = await store.kvGet(db, "heartbeat:cron", null);
  const heartbeatAge = heartbeat?.at ? Math.max(0, now - Number(heartbeat.at)) : null, cutoff = new Date(now - 90 * 86400000).toISOString();
  const stats = await db.prepare("SELECT COUNT(*) AS trades, SUM(CASE WHEN result_r>0 THEN 1 ELSE 0 END) AS wins, SUM(CASE WHEN result_r>0 THEN result_r ELSE 0 END) AS gross_win_r, SUM(CASE WHEN result_r<0 THEN -result_r ELSE 0 END) AS gross_loss_r, AVG(result_r) AS expectancy_r FROM af_signals WHERE result_r IS NOT NULL AND closed_at>=?").bind(cutoff).first();
  const active = await db.prepare("SELECT COUNT(*) AS n FROM af_signals WHERE status IN ('ACTIVE','TP1_OPEN') AND admin_state IS NULL").first();
  const pairs = await db.prepare("SELECT SUM(CASE WHEN last_decision='LONG' AND last_error IS NULL THEN 1 ELSE 0 END) AS longs, SUM(CASE WHEN last_decision='SHORT' AND last_error IS NULL THEN 1 ELSE 0 END) AS shorts FROM af_pair_state").first();
  const errors = await db.prepare("SELECT COUNT(*) AS n FROM af_logs WHERE level='ERROR' AND created_at>=?").bind(new Date(now - 3600000).toISOString()).first();
  const engineStats = await liveStats(db, 90).catch((e) => { store.log(db, "WARN", "ai_council", `engine stats unavailable: ${e.message}`); return null; });
  const report = evaluateCouncilEvidence({ trades: stats?.trades, wins: stats?.wins, gross_win_r: stats?.gross_win_r, gross_loss_r: stats?.gross_loss_r, expectancy_r: stats?.expectancy_r, heartbeat_age_ms: heartbeatAge, data_errors: errors?.n || 0, paused: Boolean(settings.paused), risk_pct: settings.risk_pct, active_signals: active?.n || 0, long_candidates: pairs?.longs || 0, short_candidates: pairs?.shorts || 0, engine_stats: engineStats, now_ms: now });
  const aiPanel = await runExternalPanel(env, report).catch((e) => ({ status: "failed", success_count: 0, models: AI_MODELS.map((m) => ({ ...m, status: "ERROR", error: String(e.message || e).slice(0, 180) })) }));
  report.ai_panel = aiPanel;
  const next = { ...state, mode: aiPanel.success_count > 0 ? "cloudflare-workers-ai" : "local-only", provider_status: aiPanel.status === "paused_free_tier_verification" ? "اتصال آماده؛ اجرای مدل‌ها تا تأیید سهمیه رایگان متوقف است" : `${aiPanel.success_count}/${AI_MODELS.length} مدل پاسخ دادند`, last_cycle_at: new Date(now).toISOString(), last_report: report, last_cycle_status: "complete" };
  await store.kvSet(db, KEY, next);
  await store.log(db, "INFO", "ai_council", `local council cycle complete; trades=${report.metrics.trades}; verdict=${report.verdict}; publish=false`);
  return { report, state: next };
}
