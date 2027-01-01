// Telegram command router for the research-signal engine. Everything it does not handle is passed
// unchanged to the existing membership / subscription UI (legacy/telegram-ui.mjs).
import { REGISTRY, validateParams } from "./filters.js";
import { GLOBAL_SCHEMA } from "./settings.js";
import * as store from "./store.js";
import { activeSignals, getSignal, scanAll, pairs, portfolio, rowOut, effectiveScanSettings } from "./service.js";
import { KuCoin } from "./kucoin.js";
import { signalCard, signalUpdateCard, signalBrief, detailButton, liveButton, signalMarkup, isOpen, liveCard, liveMarkup, signalClosureReport, fmtPrice, tsUtc, DECISION_FA, STATUS_FA, faReason, registerFilterNames } from "./format.js";
import { BUTTONS, adminKeyboard, userKeyboard } from "./keyboards.js";
import { displaySymbol, coinName, parseSymbolInput } from "./symbols.js";
import { userHelp, adminHelp } from "./help.js";
import { liveView } from "./service.js";
import { telegramConfigured } from "./brand.js";
import * as groups from "./groups.js";
import * as cleanup from "./cleanup.js";
import * as lifecycle from "./lifecycle.js";
registerFilterNames(REGISTRY);
import { fixed } from "./pyfmt.js";
import { metrics } from "./metrics.js";
import { createLoginLink } from "./auth.js";
import { ENGINES } from "./engines.js";
import { liveStats } from "./api_engines.js";
import { marketView, coinView, coinPicker, marketSymbols, sizeView, addAlert, listAlerts, deleteAlert, alertUsage, dailyReport, contracts } from "./market.js";
import { patternMode, patternConfig, updatePatternConfig, activatePatternMode, restorePreviousFilters, patternStatusText } from "./pattern_mode.js";
import { mtfMode, mtfStatusText, activateMtfMode, restoreMtfFilters } from "./mtf_mode.js";
import { MTF_PRESETS, DEFAULT_MTF_FILTERS, normalizeMtfFilters, validateMtfFilters } from "./mtf_strategy.js";
import * as versions from "./versions.js";
import { councilState, setCouncilEnabled, formatCouncilReport } from "./ai_council.js";

export const FA_ALIASES = {
  "شروع": "start", "راهنما": "help", "کمک": "help", "وضعیت": "status", "سیگنال": "signals", "سیگنال‌ها": "signals", "سیگنالها": "signals",
  "فعال": "active", "عملکرد": "performance", "بکتست": "backtest", "بک‌تست": "backtest", "تنظیمات": "settings", "فیلترها": "filters",
  "فیلتر": "filter", "روشن": "enable", "خاموش": "disable", "نمادها": "symbols", "تایم‌فریم": "timeframes", "تایمفریم": "timeframes",
  "توقف": "pause", "ادامه": "resume", "خطاها": "errors", "داشبورد": "dashboard", "اسکن": "scan", "استراتژی الگو": "pattern", "موتور چندتایم‌فریمی": "mtf", "بازگشت فیلترها": "pattern_restore",
  "بازار": "market", "تحلیل": "coin", "هوش مصنوعی": "ai", "هشدار": "alert", "هشدارها": "alerts", "حجم": "size", "گزارش": "report",
};
const FEATURE = { status: "status", scan: "manual_scan", watchlist: "watchlist", history: "history", signals: "signals", active: "signals", performance: "signals", signal: "signals", market: "*", coin: "*", alert: "*", alerts: "*", size: "*" };
const ADMIN_CMDS = new Set(["pattern5m", "patternstatus", "settings", "set", "filters", "filter", "enable", "disable", "reset", "symbols", "timeframes", "pause", "resume", "backtest", "errors", "dashboard", "audit", "adduser", "removeuser", "report", "cleanup", "groups", "cancel", "invalidate", "pattern", "pattern_restore", "mtf", "mtf_restore", "engines", "ai"]);
export const OWN_CMDS = new Set(["panel", "help", "status", "scan", "watchlist", "history", "signals", "active", "performance", "signal", "market", "coin", "alert", "alerts", "size", ...ADMIN_CMDS]);

export const HELP_TEXT = `ADNANI FUTURES AI – ربات سیگنال پژوهشی KuCoin USDT-M Futures
⚠️ فقط سیگنال پژوهشی؛ هیچ سفارش واقعی ارسال نمی‌شود. Research signals only - no orders are ever placed.

عمومی / General (طبق طرح اشتراک)
/status – وضعیت سیستم / system status
/scan – اسکن فوری همه نمادها / scan now
/watchlist – آخرین تصمیم هر نماد و تایم‌فریم
/signals – آخرین سیگنال‌ها   /active – سیگنال‌های فعال
/signal ID – جزئیات یک سیگنال
/performance – عملکرد واقعی فوروارد تست + آخرین بک‌تست‌ها
/history – تاریخچه سیگنال‌ها

مدیر / Admin
/dashboard – لینک ورود یک‌بار مصرف به داشبورد وب (۱۰ دقیقه)
/filters – وضعیت و روشن/خاموش فیلترها   /filter ID – جزئیات
/enable ID   /disable ID
/set ID param value – پارامتر فیلتر (مثال: /set rsi period 9)
/set key value – تنظیم سراسری (مثال: /set min_score 40)
/reset ID|all – بازگشت به پیش‌فرض
/settings – تنظیمات موتور و ریسک
/symbols [set XBTUSDTM ETHUSDTM]   /timeframes [set 1h 4h]
/pattern – استراتژی خطوط + کپی الگو | /mtf – موتور چندتایم‌فریمی | /mtf filters، /mtf set و /mtf shadow start
/pattern backtest start – بک‌تست تایم‌فریم فعال | /pattern backtest start 5m – مقایسه مستقل ۵ دقیقه‌ای | /pattern backtest status – گزارش پیشرفت | /pattern backtest history – سابقه اجراها
/engines – وضعیت موتورهای Shadow و AI (فقط مدیر)
/ai status – وضعیت شورای هوش مصنوعی؛ دکمه اختصاصی برای روشن/خاموش کردن
/pause   /resume – توقف/ادامه صدور سیگنال
/backtest – نتایج بک‌تست/واک‌فوروارد (اجرا از داشبورد)
/errors – آخرین خطاها   /audit – تاریخچه تغییرات تنظیمات
/adduser ID admin   /removeuser ID – مدیران ربات
مدیریت اعضا و اشتراک‌ها: دکمه‌های 👥 کاربران / 🛂 درخواست‌ها / 💎 تعرفه‌ها

کلمات فارسی هم کار می‌کنند: وضعیت، اسکن، سیگنال‌ها، فعال، عملکرد، فیلترها، تنظیمات، توقف، ادامه، خطاها، داشبورد، راهنما`;

export async function tg(env, method, payload) {
  if (!telegramConfigured(env)) throw new Error(`Telegram ${method} skipped: TELEGRAM_BOT_TOKEN is not configured`);
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(12000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(`Telegram ${method} failed: ${j.description || r.status}`);
  return j.result;
}
export function telegramPlainText(value) {
  return String(value ?? "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}
export async function send(env, chat, text, markup, opts = {}) {
  const chunks = [];
  for (let t = String(text); t.length; ) { let cut = t.length > 4000 ? t.lastIndexOf("\n", 4000) : t.length; if (cut <= 0) cut = 4000; chunks.push(t.slice(0, cut)); t = t.slice(cut).replace(/^\n/, ""); }
  for (let i = 0; i < chunks.length; i++) {
    const payload = { chat_id: chat, text: chunks[i], disable_web_page_preview: true, ...opts, ...(markup && i === chunks.length - 1 ? { reply_markup: markup } : {}) };
    try {
      await tg(env, "sendMessage", payload);
    } catch (error) {
      if (opts.parse_mode !== "HTML" || !/can't parse entities|unsupported start tag|can't find end of the entity/i.test(String(error?.message || error))) throw error;
      const { parse_mode, ...plainOpts } = opts;
      await tg(env, "sendMessage", { ...payload, text: telegramPlainText(chunks[i]), ...plainOpts, ...(markup && i === chunks.length - 1 ? { reply_markup: markup } : {}) });
    }
  }
}

export const adminEnv = (env) => new Set(String(env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean));
export async function isAdmin(env, id) { return adminEnv(env).has(String(id)) || !!(await env.DB.prepare("SELECT 1 AS x FROM bot_admins WHERE telegram_user_id=?").bind(String(id)).first()); }
export async function userFeatures(env, id) {
  const r = await env.DB.prepare("SELECT p.features_json FROM user_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.telegram_user_id=? AND s.status='ACTIVE' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1").bind(String(id), new Date().toISOString()).first();
  try { return new Set(r ? JSON.parse(r.features_json || "[]") : []); } catch { return new Set(); }
}
export async function adminChats(env) {
  const rows = (await env.DB.prepare("SELECT chat_id FROM bot_admins").all()).results;
  const set = new Set(rows.map((r) => String(r.chat_id)));
  for (const id of adminEnv(env)) set.add(id); // private chat id == user id
  return [...set];
}

export function parse(text) {
  const t = String(text || "").trim();
  const nt = t.replace(/\ufe0f/g, "");
  const bk = Object.keys(BUTTONS).find((key) => key === t || key.replace(/\ufe0f/g, "") === nt);
  if (bk) return [BUTTONS[bk][0], BUTTONS[bk][1] || []];
  const parts = t.split(/\s+/);
  let head = parts[0] || "";
  if (head.startsWith("/")) return [head.slice(1).split("@")[0].toLowerCase(), parts.slice(1)];
  const fa = FA_ALIASES[head] || FA_ALIASES[head.replace(/\u200c/g, "")];
  return fa ? [fa, parts.slice(1)] : ["", parts];
}

// ------------------------------------------------------------------ renderers
export function visualMeter(value, total, width = 10) {
  const n = Math.max(0, Math.min(Number(total) || 0, Number(value) || 0));
  const size = Math.max(1, Math.min(20, Math.trunc(Number(width) || 10)));
  const filled = total > 0 ? Math.round((n / total) * size) : 0;
  return `${"▰".repeat(filled)}${"▱".repeat(size - filled)}`;
}

async function statusText(env) {
  const db = env.DB, snap = await store.snapshot(db), s = snap.settings;
  const mtf = await mtfMode(db);
  if (mtf.active) {
    const universe = await store.kvGet(db, "universe:active", null);
    const hb = await store.kvGet(db, "heartbeat:cron", null);
    const last = hb?.mtf || null;
    return [mtfStatusText(mtf), "", `یونیورس آخرین دریافت: ${universe?.symbols?.length || 0} قرارداد`, `آخرین دور: ${last ? `${last.scanned || 0} بررسی، ${last.waiting || 0} انتظار، ${(last.issued || []).length} سیگنال` : "هنوز ثبت نشده"}`, `زمان تقریبی یک دور کامل: ${last?.estimated_cycle_minutes || "در انتظار اولین اسکن"} دقیقه`, "برای بازگشت دقیق فیلترها از دکمه «↩️ بازگشت به حالت قبل» استفاده کنید."].join("\n");
  }
  const hb = await db.prepare("SELECT value,updated_at FROM af_kv WHERE key='heartbeat:cron'").first();
  const age = hb ? Math.round((Date.now() - JSON.parse(hb.value).at) / 1000) : null;
  const st = (await db.prepare("SELECT * FROM af_pair_state").all()).results;
  const universe = await store.kvGet(db, "universe:active", null);
  const symbols = Array.isArray(universe?.symbols) && universe.symbols.length ? universe.symbols : s.symbols;
  const pf = await portfolio(db);
  const enabled = Object.values(snap.filters).filter((f) => f.enabled).length;
  const pattern = await patternMode(db);
  const errs = await db.prepare("SELECT COUNT(*) AS n FROM af_logs WHERE level='ERROR' AND created_at > ?").bind(new Date(Date.now() - 3600000).toISOString()).first();
  if (pattern.active) {
    const livePatternStatus = await patternStatusText(db);
    const scannerAge = age === null ? "ثبت نشده" : age < 150 ? "🟢 " + age + " ثانیه پیش" : "🔴 " + age + " ثانیه پیش";
    return [
      "📡 وضعیت رصد | استراتژی الگو",
      "━━━━━━━━━━━━━━",
      "🧭 آخرین ضربان زمان‌بندی: " + scannerAge,
      "📊 آمار زیر فقط از تاریخچه و ارزیابی‌های واقعی موتور الگوی زنده استخراج شده است؛ وضعیت قدیمی 1H/4H در این صفحه نمایش داده نمی‌شود.",
      livePatternStatus,
      "━━━━━━━━━━━━━━",
      "📈 عملکرد کلی سبد سیگنال‌ها (همه موتورهای فعال): امروز " + fixed(pf.today_r, 2) + "R | افت از اوج کل " + fixed(pf.drawdown_r, 2) + "R",
      "⚠️ خطاهای ثبت‌شده کل سیستم در ساعت اخیر: " + errs.n + " (این عدد با خطای نمادهای اسکن‌شده یکسان نیست.)",
      "ℹ️ تایم‌فریم بک‌تست مستقل است و در آمار رصد زنده محاسبه نمی‌شود. فقط سیگنال پژوهشی؛ سفارش واقعی غیرفعال است."
    ].join("\n");
  }
  const icon = (p) => (!p ? "⏳" : p.last_error ? "⚠️" : p.last_decision === "LONG" ? "🟢" : p.last_decision === "SHORT" ? "🔴" : "⚪");
  const totalPairs = symbols.length * s.timeframes.length;
  const pairStates = symbols.flatMap((sym) => s.timeframes.map((tf) => st.find((p) => p.symbol === sym && p.timeframe === tf) || null));
  const counts = {
    long: pairStates.filter((p) => p && !p.last_error && p.last_decision === "LONG").length,
    short: pairStates.filter((p) => p && !p.last_error && p.last_decision === "SHORT").length,
    noTrade: pairStates.filter((p) => p && !p.last_error && p.last_decision === "NO_TRADE").length,
    errors: pairStates.filter((p) => p && p.last_error).length,
  };
  // Coverage counts completed decisions only. Data errors are reported separately,
  // never counted as successful evaluations.
  const evaluated = counts.long + counts.short + counts.noTrade;
  const waiting = Math.max(0, totalPairs - evaluated - counts.errors);
  const pct = totalPairs ? Math.round((evaluated / totalPairs) * 100) : 0;
  const activePct = s.max_concurrent ? Math.round((Math.min(pf.active, s.max_concurrent) / s.max_concurrent) * 100) : 0;
  const lines = [
    "📡 وضعیت رصد | نمای تصویری سیستم",
    "━━━━━━━━━━━━━━",
    `🧭 اسکنر: ${s.paused ? "⏸ متوقف" : "▶️ فعال"} | آخرین اجرا: ${age === null ? "ثبت نشده" : age < 150 ? `🟢 ${age} ثانیه پیش` : `🔴 ${age} ثانیه پیش`}`,
    `📊 پوشش ارزیابی: [${visualMeter(evaluated, totalPairs)}] ${evaluated}/${totalPairs}  ·  ${pct}%`,
    `🟢 LONG ${counts.long}  🔴 SHORT ${counts.short}  ⚪ بدون ورود ${counts.noTrade}`,
    `⚠️ خطادار ${counts.errors}  ⏳ در انتظار ${waiting}`,
    `🎯 ظرفیت سیگنال: [${visualMeter(pf.active, s.max_concurrent)}] ${pf.active}/${s.max_concurrent}`,
    "━━━━━━━━━━━━━━",
    `🏦 KuCoin USDT-M | ${symbols.length} ارز × ${s.timeframes.length} تایم‌فریم | ${universe?.source === "kucoin-active-contracts" ? "جهان پویای بازار" : "فهرست پشتیبان تنظیمات"} | فیلترهای مستقل ${enabled}/${Object.keys(REGISTRY).length}${pattern.active ? " (در حالت الگو غیرفعال)" : ""}`,
    `🧠 استراتژی: ${pattern.active ? "خطوط + کپی الگو فعال" : "فیلترهای عادی"}`,
    `📈 نتیجه امروز: ${fixed(pf.today_r, 2)}R | افت از اوج کل: ${fixed(pf.drawdown_r, 2)}R | خطای ساعت اخیر: ${errs.n}`,
    "━━━━━━━━━━━━━━",
    "آخرین تصمیم روی کندل بسته‌شده:",
  ];
  for (const sym of symbols) {
    const cells = s.timeframes.map((tf) => { const p = st.find((x) => x.symbol === sym && x.timeframe === tf); return `${tf.toUpperCase()} ${icon(p)}${p && !p.last_error && p.last_decision && p.last_decision !== "NO_TRADE" ? " " + p.last_decision : ""}`; });
    lines.push(`• ${displaySymbol(sym)}:  ${cells.join("  |  ")}`);
  }
  lines.push("", "🟢 LONG  🔴 SHORT  ⚪ NO TRADE  ⚠️ خطای داده (تلاش مجدد خودکار)  ⏳ در صف ارزیابی");
  return lines.join("\n");
}

async function watchlistText(env) {
  const db = env.DB, mtf = await mtfMode(db);
  if (mtf.active) {
    const preset = MTF_PRESETS[mtf.profile] || MTF_PRESETS.scalp;
    const rows = (await db.prepare("SELECT symbol,decision,score,details,bar_time FROM af_scan_log WHERE timeframe=? ORDER BY id DESC LIMIT 500").bind(preset.entryTf).all()).results;
    const seen = new Set(), lines = ["🎯 فهرست پایش MTF | " + preset.trendTf.toUpperCase() + " → " + preset.entryTf.toUpperCase(), "━━━━━━━━━━━━━━"];
    for (const r of rows) {
      if (seen.has(r.symbol)) continue;
      let d = {}; try { d = JSON.parse(r.details || "{}"); } catch {}
      if (d.source !== "mtf") continue;
      seen.add(r.symbol);
      const dir = d.decision === "LONG" ? "🟢 LONG" : d.decision === "SHORT" ? "🔴 SHORT" : "⏳ WAIT";
      const suffix = r.decision === "NO_TRADE" && (d.decision === "LONG" || d.decision === "SHORT") ? " | رد در گیت صدور: " + String(d.issue || "-").slice(0, 70) : d.reason ? " | " + String(d.reason).slice(0, 90) : "";
      lines.push(`• ${displaySymbol(r.symbol)}: ${dir}${suffix}`);
      if (seen.size >= 20) break;
    }
    lines.push("━━━━━━━━━━━━━━", `نمایش ${seen.size} نماد از آخرین ارزیابی‌های ثبت‌شده؛ یونیورس فعال به‌صورت پویا دریافت می‌شود.`);
    return lines.join("\n");
  }
  const s = (await store.snapshot(db)).settings, lines = ["🎯 فهرست پایش | Watchlist", "━━━━━━━━━━━━━━"];
  for (const [sym, tf] of pairs(s)) {
    const r = await db.prepare("SELECT decision,score,details,bar_time FROM af_scan_log WHERE symbol=? AND timeframe=? ORDER BY id DESC LIMIT 1").bind(sym, tf).first();
    if (!r) { lines.push(`⏳ ${displaySymbol(sym)} ${tf.toUpperCase()}: هنوز ارزیابی نشده`); continue; }
    const d = JSON.parse(r.details);
    const why = r.decision === "NO_TRADE" ? (d.rejections || [])[0] : null;
    lines.push(`${DECISION_FA[r.decision] || r.decision} | ${displaySymbol(sym)} ${tf.toUpperCase()} | امتیاز ${fixed(r.score || 0, 1)} | موافق ${d.agree ?? "-"} / مخالف ${d.oppose ?? "-"}${why ? `\n   ↳ ${faReason(why).slice(0, 110)}` : ""}`);
  }
  lines.push("━━━━━━━━━━━━━━", "NO TRADE یعنی شرایط کافی نیست؛ این خود یک خروجی معتبر است.");
  return lines.join("\n");
}

function briefList(title, rows, footer = "") {
  const shown = rows.slice(0, 8);
  const html = `<b>${title}</b> (${shown.length}${rows.length > shown.length ? " از " + rows.length : ""})\n━━━━━━━━━━━━━━\n` + shown.map(signalBrief).join("\n\n") + (footer ? `\n━━━━━━━━━━━━━━\n${footer}` : "");
  return { html, markup: { inline_keyboard: shown.map((x) => (isOpen(x) ? [detailButton(x), liveButton(x)] : [detailButton(x)])) } };
}
async function signalsText(env, onlyActive = false, limit = 8, uid = null) {
  const rows = onlyActive
    ? await activeSignals(env.DB)
    : (await env.DB.prepare("SELECT s.* FROM af_signals s WHERE NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id) ORDER BY s.created_at DESC LIMIT ?").bind(limit).all()).results.map(rowOut);
  if (!rows.length) return onlyActive ? "📌 در حال حاضر سیگنال فعالی وجود ندارد.\nموتور فقط وقتی همه شرط‌ها برقرار باشد سیگنال می‌دهد؛ NO TRADE هم یک خروجی معتبر است." : "📊 هنوز سیگنالی صادر نشده.\nموتور فقط وقتی همه شرط‌ها برقرار باشد سیگنال می‌دهد.";
  const out = briefList(onlyActive ? "📌 سیگنال‌های فعال | Active signals" : "📊 آخرین سیگنال‌ها | Recent signals", rows, onlyActive ? "🔎 جزئیات = کارت کامل سیگنال | 📡 رصد لحظه‌ای = قیمت و سود/زیان همین لحظه" : "برای دیدن کارت کامل، دکمه «جزئیات» را بزنید.");
  if (!onlyActive && uid && await isAdmin(env, uid)) {
    out.markup.inline_keyboard.push([{ text: "🧹 آرشیو سیگنال‌های بسته‌شده", callback_data: "af:clear" }]);
  }
  return out;
}
async function performanceText(env) {
  const db = env.DB;
  const fw = (await db.prepare("SELECT direction,result_r FROM af_signals WHERE result_r IS NOT NULL ORDER BY closed_at").all()).results;
  const m = metrics(fw);
  const lines = ["📈 عملکرد / Performance", "", `فوروارد تست واقعی (سیگنال‌های بسته‌شده): ${m.total_trades} معامله`];
  if (m.total_trades) lines.push(`  Win rate ${fixed(m.win_rate * 100, 1)}% | Net ${fixed(m.net_r, 2)}R | Expectancy ${m.expectancy_r === null ? "-" : fixed(m.expectancy_r, 3)}R | PF ${m.profit_factor ?? "-"} | MaxDD ${fixed(m.max_drawdown_r, 2)}R`);
  if (m.total_trades < 30) lines.push(`  ⚠️ نمونه کمتر از ۳۰ معامله؛ از نظر آماری معنادار نیست.`);
  const runs = (await db.prepare("SELECT kind,symbol,timeframe,metrics,extra,created_at,start_ms,end_ms FROM af_backtest_runs ORDER BY id DESC LIMIT 8").all()).results;
  lines.push("", "آخرین بک‌تست‌ها (تاریخی، نه عملکرد واقعی):");
  if (!runs.length) lines.push("  هنوز بک‌تستی ثبت نشده (از داشبورد بخش Backtesting اجرا کنید).");
  for (const r of runs) {
    const x = JSON.parse(r.metrics), e = JSON.parse(r.extra || "{}");
    lines.push(`  ${r.kind === "walkforward" ? "WF-OOS" : "BT"} ${displaySymbol(r.symbol)} ${r.timeframe}: ${x.total_trades} trades, net ${fixed(x.net_r, 2)}R, PF ${x.profit_factor ?? "-"}${(e.flags || []).length ? " ⚠️ " + e.flags.map((f) => f.split(":")[0]).join(",") : ""}`);
  }
  lines.push("", "هیچ نتیجه گذشته‌ای تضمین نتیجه آینده نیست. No past result guarantees future returns.");
  return lines.join("\n");
}
async function historyText(env) {
  const rows = (await env.DB.prepare("SELECT s.* FROM af_signals s WHERE s.result_r IS NOT NULL AND NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id) ORDER BY s.closed_at DESC LIMIT 8").all()).results;
  if (!rows.length) return "🕘 هنوز سیگنال بسته‌شده‌ای وجود ندارد.";
  const net = rows.reduce((t, x) => t + (x.result_r || 0), 0);
  return briefList("🕘 تاریخچه سیگنال‌های بسته‌شده | History", rows, `جمع نتیجه همین فهرست: ${net >= 0 ? "+" : ""}${fixed(net, 2)}R (فوروارد تست واقعی، نه بک‌تست)`);
}
function filtersMarkup(filters) {
  const rows = [], ids = Object.keys(REGISTRY);
  for (let i = 0; i < ids.length; i += 2) rows.push(ids.slice(i, i + 2).map((id) => ({ text: `${filters[id].enabled ? "✅" : "⛔"} ${REGISTRY[id].nameFa}`, callback_data: `af:t:${id}` })));
  return { inline_keyboard: rows };
}
async function filtersText(env) {
  const f = (await store.snapshot(env.DB)).filters;
  const last = await env.DB.prepare("SELECT details FROM af_scan_log ORDER BY id DESC LIMIT 1").first();
  const lr = last ? Object.fromEntries(JSON.parse(last.details).results.map((r) => [r.id, r])) : {};
  const lines = ["🧩 فیلترها / Filters (دکمه = روشن/خاموش)", ""];
  for (const [id, spec] of Object.entries(REGISTRY)) {
    const x = f[id], r = lr[id];
    lines.push(`${x.enabled ? "✅" : "⛔"} ${id} – ${spec.nameFa} | w=${x.params.weight}${x.params.required ? " | الزامی" : ""}${r ? ` | ${r.st}${r.st === "OK" && spec.directional ? (r.v > 0 ? " ⬆️" : r.v < 0 ? " ⬇️" : " ➖") : ""}` : ""}`);
  }
  lines.push("", "جزئیات: /filter ID");
  return [lines.join("\n"), filtersMarkup(f)];
}
async function filterText(env, id) {
  const spec = REGISTRY[id];
  if (!spec) return `فیلتر ناشناخته: ${id}\nفهرست: ${Object.keys(REGISTRY).join(", ")}`;
  const x = (await store.snapshot(env.DB)).filters[id];
  const last = await env.DB.prepare("SELECT symbol,timeframe,bar_time,details FROM af_scan_log ORDER BY id DESC LIMIT 1").first();
  const lines = [`🧩 ${spec.name} / ${spec.nameFa} (${id})`, `وضعیت: ${x.enabled ? "✅ فعال" : "⛔ غیرفعال"} | نسخه ${x.version} | آخرین تغییر: ${x.updated_at || "-"} توسط ${x.updated_by || "-"}`, `دسته: ${spec.category}${spec.directional ? "" : " (غیرجهت‌دار: فقط مسدودکننده)"}`, "", "پارامترها:"];
  const sch = { weight: { type: "float", min: 0, max: 5 }, required: { type: "bool" }, ...spec.schema };
  for (const [k, s] of Object.entries(sch)) lines.push(`• ${k} = ${JSON.stringify(x.params[k])} (${s.type}${s.min !== undefined ? ` ${s.min}..${s.max}` : ""}${s.choices ? " " + s.choices.join("/") : ""})${s.help ? " – " + s.help : ""}`);
  if (last) {
    const r = JSON.parse(last.details).results.find((q) => q.id === id);
    if (r) lines.push("", `آخرین ارزیابی (${displaySymbol(last.symbol)} ${last.timeframe} ${tsUtc(last.bar_time)}):`, `${r.st} | رأی ${r.v} | قدرت ${r.s} | سهم ${r.c} | ${r.r}${r.b && r.b.length ? " | مسدود: " + r.b.join(",") : ""}`);
  }
  lines.push("", `تغییر: /set ${id} param value | /enable ${id} | /disable ${id} | /reset ${id}`);
  return lines.join("\n");
}
async function settingsText(env) {
  const s = (await store.snapshot(env.DB)).settings, lines = ["⚙️ تنظیمات / Settings"];
  let g = "";
  for (const [k, sch] of Object.entries(GLOBAL_SCHEMA)) { if (sch.group !== g) { g = sch.group; lines.push("", `[${g}]`); } lines.push(`${k} = ${JSON.stringify(s[k])}${sch.help ? " – " + sch.help : ""}`); }
  lines.push("", "تغییر: /set key value  (مثال: /set min_score 40)", "سقف ریسک هر معامله ۱٪ سرمایه فرضی است و قابل افزایش نیست.");
  return lines.join("\n");
}
const STATUS_TXT = (x) => String(STATUS_FA[x] || x).replace(/[<>&]/g, "") + ` (${String(x).replace(/[<>&]/g, "")})`;
async function signalDetail(env, args) {
  const db = env.DB;
  if (!args[0]) return "استفاده: /signal ID";
  const s = await getSignal(db, args[0]);
  if (!s) return "سیگنال پیدا نشد.";
  const ev = (await db.prepare("SELECT event,created_at,details,price,reason FROM af_signal_events WHERE signal_id=? ORDER BY id").bind(s.id).all()).results;
  const closed = (s.result_r !== null && s.result_r !== undefined) || !["ACTIVE", "TP1_OPEN"].includes(s.status) || !!s.admin_state;
  const st = closed
    ? signalClosureReport(s, ev)
    : "\n\nوضعیت | Status: <b>" + STATUS_TXT(s.status) + "</b>\nرویدادهای ثبت‌شده: " + (ev.map((e) => esc(e.event) + " " + e.created_at.slice(5, 16).replace("T", " ")).join(" → ") || "-");
  return { html: signalCard(s) + "\n\n" + st, markup: signalMarkup(s) };
}

// ------------------------------------------------------------------ engines (shadow competition) — read + shadow on/off only
const pct = (x) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(1)}٪`);
const num = (x, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : x.toFixed(d));
export async function enginesText(env) {
  const s = (await store.snapshot(env.DB)).settings, on = new Set(s.shadow_engines || []);
  const lines = ["🧠 موتورها و هوش مصنوعی", "",
    "موتور زنده (صدور سیگنال واقعی): موتور پایه، ثابت و غیرقابل تغییر از ربات.",
    "هوش مصنوعی (LightGBM / Random Forest / Logistic): ⛔ غیرفعال در اجرای زنده. در آزمون خارج از نمونه روی داده واقعی برتری اثبات‌شده نداشت؛ فعال‌سازی فقط پس از اثبات مزیت آماری و تأیید مالک ممکن است.",
    "", "Shadow = فقط سیگنال فرضی برای مقایسه؛ هیچ سیگنالی ارسال و هیچ سفارشی ثبت نمی‌شود.", ""];
  let st = null;
  try { st = await liveStats(env.DB, 90); } catch (e) { lines.push(`⚠️ آمار Shadow در دسترس نیست (${String(e.message).slice(0, 80)}). احتمالاً Migration 0007 اجرا نشده است.`, ""); }
  for (const [id, m] of Object.entries(ENGINES)) {
    const x = st && st.engines[id];
    lines.push(`${on.has(id) ? "✅" : "⛔"} ${m.fa}`);
    if (x) lines.push(`   ارزیابی ${x.evaluations} | سیگنال فرضی ${x.signals} | باز ${x.open} | بسته ${x.trades}${x.trades ? ` | برد ${pct(x.win_rate)} | PF ${num(x.profit_factor)} | میانگین ${num(x.expectancy_r)}R` : ""}${x.trades < 30 ? " | نمونه ناکافی (<۳۰)" : ""}`);
  }
  try {
    const r = (await env.DB.prepare("SELECT status, COUNT(*) n FROM af_engine_reports GROUP BY status").all()).results;
    if (r.length) lines.push("", "آخرین گزارش‌های OOS: " + r.map((q) => `${q.status}: ${q.n}`).join(" | "));
  } catch { /* table missing before 0007 */ }
  lines.push("", "امتیاز یا Win rate بالا به‌تنهایی به معنی سودآوری نیست. دکمه‌ها فقط Shadow را روشن/خاموش می‌کنند (ثبت در تاریخچه با دلیل).");
  const ids = Object.keys(ENGINES).filter((id) => id !== "baseline"), rows = [];
  for (let i = 0; i < ids.length; i += 2) rows.push(ids.slice(i, i + 2).map((id) => ({ text: `${on.has(id) ? "✅" : "⛔"} ${ENGINES[id].fa.split(":")[0].slice(0, 22)}`, callback_data: `af:e:${id}` })));
  rows.push([{ text: "🔄 به‌روزرسانی", callback_data: "af:e:refresh" }]);
  return [lines.join("\n"), { inline_keyboard: rows }];
}

// ------------------------------------------------------------------ admin actions
async function doAdmin(env, cmd, args, actor) {
  const db = env.DB;
  switch (cmd) {
    case "engines": return enginesText(env);
    case "ai": {
      // Opening the AI menu is read-only. State changes require the explicit
      // inline "on" or "off" button; repeated menu taps are safe.
      const current = await councilState(db);
      const scopeNote = "\n\nℹ️ دامنه فعلی: شورای پژوهشی، پایش و داوری. واگذاری کامل عملیات روزمره ربات هنوز فعال نشده است؛ سفارش واقعی، تغییر اهرم و برداشت در اختیار AI نیست.";
      return { html: formatCouncilReport(current) + scopeNote, markup: { inline_keyboard: [[{ text: current.enabled ? "⏹ خاموش‌کردن مدیریت AI" : "▶️ روشن‌کردن مدیریت AI", callback_data: current.enabled ? "af:ai:off" : "af:ai:on" }]] } };
    }
    case "mtf": {
      if (args[0] === "filters") {
        const f = normalizeMtfFilters(await store.kvGet(db, "mtf:filters", DEFAULT_MTF_FILTERS));
        return { html: "🎚 <b>تنظیمات فیلترهای MTF</b>\n" + Object.entries(f).map(([k, v]) => "• <code>" + k + "</code> = <b>" + v + "</b>").join("\n") +
          "\n\nبرای تغییر: <code>/mtf set نام_پارامتر مقدار</code>\nهر تغییر ابتدا نسخه پشتیبان می‌سازد." };
      }
      if (args[0] === "set") {
        if (args.length !== 3) return { html: "استفاده: <code>/mtf set ema_fast 21</code>" };
        const current = normalizeMtfFilters(await store.kvGet(db, "mtf:filters", DEFAULT_MTF_FILTERS));
        const candidate = validateMtfFilters({ ...current, [args[1]]: Number(args[2]) });
        const backup = await versions.save(db, { label: "before MTF filter update", source: "auto-before-mtf-update", actor, note: "Telegram MTF filter change" });
        await store.kvSet(db, "mtf:filters", candidate);
        await db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor,reason) VALUES ('mtf_filter',?,?,?,?,?)")
          .bind(args[1], JSON.stringify(current[args[1]]), JSON.stringify(candidate[args[1]]), String(actor), "Telegram change; rollback version " + backup).run();
        return { html: "✅ فیلتر MTF به‌روزرسانی شد.\n<code>" + args[1] + "</code>: " + candidate[args[1]] + "\nنسخه بازگشت خودکار: #" + backup + "\nاین تغییر فقط موتور پژوهشی MTF را تنظیم می‌کند." };
      }
      if (args[0] === "shadow") {
        if (args[1] === "start") {
          const mode = await mtfMode(db);
          if (!mode.active) return { html: "ابتدا موتور MTF را فعال کنید؛ شروع Shadow تنظیمات زنده را تغییر نمی‌دهد." };
          const existing = await versions.mtfShadowVersion(db);
          if (existing) return { html: "Shadow مستقل MTF از قبل روی نسخه #" + existing.id + " فعال است." };
          const baseline = await versions.save(db, { label: "MTF baseline shadow", source: "manual", actor, note: "Snapshot of the current MTF configuration for isolated research only." });
          await versions.setMtfShadowVersion(db, baseline, actor);
          return { html: "🧪 Shadow مستقل MTF آغاز شد. نسخه #" + baseline + " از تنظیمات فعلی ذخیره شد؛ هیچ تنظیم زنده یا سیگنال ارسالی تغییر نکرد." };
        }
        if (args[1] === "set") {
          const versionId = Number(args[2]);
          if (!Number.isInteger(versionId) || versionId < 1) return { html: "استفاده: <code>/mtf shadow set 12</code>" };
          const candidate = await versions.get(db, versionId);
          if (!candidate.snapshot || !Object.hasOwn(candidate.snapshot, "mtf_filters")) return { html: "این نسخه تنظیمات MTF ندارد؛ ابتدا یک نسخه جدید از تنظیمات ذخیره کنید." };
          await versions.setMtfShadowVersion(db, versionId, actor);
          return "✅ نسخه #" + versionId + " به‌عنوان Shadow مستقل MTF انتخاب شد. هیچ تنظیم زنده‌ای تغییر نکرد و هیچ سیگنالی از Shadow ارسال نمی‌شود.";
        }
        if (args[1] === "off") { await versions.setMtfShadowVersion(db, null, actor); return "⏹ ارزیابی Shadow متوقف شد؛ موتور زنده و تنظیمات آن تغییر نکردند."; }
        const shadow = await versions.mtfShadowVersion(db);
        if (!shadow || !Object.hasOwn(shadow.snap, "mtf_filters")) return { html: "هنوز نسخه Shadow دارای تنظیمات MTF انتخاب نشده است. برای انتخاب: <code>/mtf shadow set شناسه_نسخه</code>" };
        const r = await versions.mtfShadowReport(db, shadow.id);
        return { html: "🧪 <b>گزارش Shadow مستقل MTF</b>\nنسخه: #" + shadow.id + "\nارزیابی: " + r.evaluations + " | تصمیم جهت‌دار: " + r.decisions + "\nمعاملات بسته: " + r.closed_trades + " | باز: " + r.open_trades + " | حل‌نشده: " + r.unresolved + "\nPF: " + (r.profit_factor == null ? "ناموجود" : r.profit_factor.toFixed(2)) + " | امیدریاضی: " + (r.expectancy_r == null ? "ناموجود" : r.expectancy_r.toFixed(3) + "R") + "\nارتقا: ممنوع تا تأیید OOS و نمونه کافی." };
      }
      const mode = await mtfMode(db);
      const buttons = mode.active
        ? [[{ text: "↩️ خاموش‌کردن MTF و بازگردانی فیلترها", callback_data: "af:mtf:off:confirm" }]]
        : [[{ text: "⚡ اسکالپ 4H → 15m", callback_data: "af:mtf:on:scalp" }], [{ text: "⚡ اسکالپ سریع 4H → 5m", callback_data: "af:mtf:on:scalp5" }], [{ text: "📅 روزانه 1D → 1H", callback_data: "af:mtf:on:day" }], [{ text: "🌊 سوئینگ 1W → 1D", callback_data: "af:mtf:on:swing" }]];
      return { html: mtfStatusText(mode) + (mode.active ? "" : "\n\nبا انتخاب سبک، فیلترهای فعلی ابتدا ذخیره و سپس خاموش می‌شوند. تأیید نهایی در همین دکمه انجام می‌شود."), markup: { inline_keyboard: buttons } };
    }
    case "mtf_restore": return { html: "⚠️ موتور MTF خاموش و تمام وضعیت قبلی فیلترها و پارامترها بازیابی شود؟", markup: { inline_keyboard: [[{ text: "↩️ تأیید بازگردانی", callback_data: "af:mtf:off:confirm" }, { text: "انصراف", callback_data: "af:mtf:cancel" }]] } };
    case "pattern": {
      if (args[0] === "backtest" && args[1] === "start") {
        const requestedTimeframe = args[2] || null;
        if (requestedTimeframe && !["1m", "5m"].includes(requestedTimeframe)) {
          return "⚠️ تایم‌فریم نامعتبر است. فقط 1m یا 5m مجاز است.";
        }
        const job = await import("./pattern_backtest_job.js");
        const baseSettings = (await store.snapshot(db)).settings;
        const universe = await effectiveScanSettings(db, new KuCoin(), baseSettings);
        const symbols = universe.symbols;
        const started = await job.startPatternBacktest(db, symbols, actor, requestedTimeframe ? { timeframe: requestedTimeframe } : {});
        return `🧪 بک‌تست آغاز شد. هر اجرای زمان‌بندی‌شده یک ارز را بررسی می‌کند.\nتایم‌فریم: ${started.timeframe} | ارزها: ${started.symbols.length} | کندل: ${started.bars} | فولد: ${started.folds}\nبرای گزارش: /pattern backtest status`;
      }
      if (args[0] === "backtest" && args[1] === "status") {
        const job = await import("./pattern_backtest_job.js");
        const universe = await store.kvGet(db, "universe:active", null);
        if (universe?.symbols?.length) await job.extendPatternBacktestUniverse(db, universe.symbols);
        return { html: job.formatPatternBacktest(await job.patternBacktestStatus(db)) };
      }
      if (args[0] === "backtest" && args[1] === "history") {
        const job = await import("./pattern_backtest_job.js");
        return { html: job.formatPatternBacktestHistory(await job.patternBacktestHistory(db)) };
      }
      if (args[0] === "set" && args.length >= 3) {
        const cfg = await updatePatternConfig(db, args[1], args.slice(2).join(" "), actor);
        return { html: await patternStatusText(db), markup: { inline_keyboard: [[{ text: "🎯 فعال‌سازی استراتژی", callback_data: "af:pattern:on:confirm" }], [{ text: "↩️ بازگشت به فیلترها", callback_data: "af:pattern:off:confirm" }]] } };
      }
      const mode = await patternMode(db);
      return { html: await patternStatusText(db), markup: { inline_keyboard: mode.active
        ? [[{ text: "↩️ بازگشت به حالت قبل", callback_data: "af:pattern:off:confirm" }]]
        : [[{ text: "✅ تأیید و فعال‌سازی", callback_data: "af:pattern:on:confirm" }]] } };
    }
    case "pattern_restore": {
      const mtf = await mtfMode(db);
      if (mtf.active) return { html: "⚠️ <b>بازگشت به حالت قبل</b>\nموتور MTF خاموش و وضعیت قبلی همه فیلترها و پارامترها دقیقاً بازیابی می‌شود.\n\nتأیید می‌کنید؟",
        markup: { inline_keyboard: [[{ text: "↩️ تأیید بازگردانی MTF", callback_data: "af:mtf:off:confirm" }, { text: "انصراف", callback_data: "af:mtf:cancel" }]] } };
      return { html: "⚠️ <b>بازگشت به حالت قبل</b>\nوضعیت تک‌تک فیلترها و پارامترهای ذخیره‌شده دقیقاً بازیابی می‌شود.\n\nتأیید می‌کنید؟",
        markup: { inline_keyboard: [[{ text: "↩️ تأیید بازگشت", callback_data: "af:pattern:off:confirm" }, { text: "انصراف", callback_data: "af:pattern:cancel" }]] } };
    }
    case "settings": if (args[0] === "set" && args.length >= 3) return `✅ ${args[1]} = ${JSON.stringify(await store.setSetting(db, args[1], args.slice(2).join(" "), actor))}`; return settingsText(env);
    case "filters": return filtersText(env);
    case "filter": return filterText(env, args[0]);
    case "enable": case "disable": {
      if (!REGISTRY[args[0]]) return `فیلتر ناشناخته. فهرست: ${Object.keys(REGISTRY).join(", ")}`;
      await store.setFilter(db, args[0], { enabled: cmd === "enable" }, actor);
      return `${cmd === "enable" ? "✅" : "⛔"} ${args[0]} ${cmd === "enable" ? "فعال شد" : "غیرفعال شد"} (ثبت در audit).`;
    }
    case "set": {
      if (args.length >= 3 && REGISTRY[args[0]]) { const r = await store.setFilter(db, args[0], { params: { [args[1]]: args.slice(2).join(" ") } }, actor); return `✅ ${args[0]}.${args[1]} = ${JSON.stringify(r.params[args[1]])}`; }
      if (args.length >= 2 && GLOBAL_SCHEMA[args[0]]) return `✅ ${args[0]} = ${JSON.stringify(await store.setSetting(db, args[0], args.slice(1).join(" "), actor))}`;
      return "استفاده: /set FILTER param value  یا  /set key value";
    }
    case "reset": {
      if (args[0] === "all") { await store.resetAll(db, actor); return "♻️ همه فیلترها و تنظیمات به پیش‌فرض برگشتند."; }
      if (!REGISTRY[args[0]]) return "استفاده: /reset FILTER_ID | all";
      await store.resetFilter(db, args[0], actor); return `♻️ ${args[0]} به پیش‌فرض برگشت.`;
    }
    case "symbols": case "timeframes": {
      const show = (v) => (cmd === "symbols" ? v.map(displaySymbol) : v.map((t) => t.toUpperCase())).join("، ");
      const label = cmd === "symbols" ? "ارزها" : "تایم‌فریم‌ها";
      if (args[0] === "set" && args.length > 1) { const v = await store.setSetting(db, cmd, args.slice(1).join(","), actor); return `✅ ${label} (${v.length}): ${show(v)}`; }
      const s = (await store.snapshot(db)).settings;
      if ((args[0] === "add" || args[0] === "remove") && args.length > 1) {
        const norm = (x) => (cmd === "symbols" ? parseSymbolInput(x) : x.toLowerCase());
        const cur = new Set(s[cmd]); for (const x of args.slice(1)) (args[0] === "add" ? cur.add(norm(x)) : cur.delete(norm(x)));
        const v = await store.setSetting(db, cmd, [...cur].join(","), actor); return `✅ ${label} (${v.length}): ${show(v)}`;
      }
      return `${label} (${s[cmd].length}): ${show(s[cmd])}\nتغییر: /${cmd} set ...  |  /${cmd} add X  |  /${cmd} remove X${cmd === "symbols" ? "\nمثال: /symbols add AVAX   یا   /symbols remove DOGE" : ""}`;
    }
    case "pause": case "resume": await store.setSetting(db, "paused", cmd === "pause", actor); return cmd === "pause" ? "⏸ صدور سیگنال جدید متوقف شد (پیگیری سیگنال‌های فعال ادامه دارد)." : "▶️ اسکن و صدور سیگنال ادامه یافت.";
    case "errors": {
      const r = (await db.prepare("SELECT level,source,message,created_at FROM af_logs WHERE level IN ('ERROR','WARN') ORDER BY id DESC LIMIT 15").all()).results;
      return r.length ? "🧯 آخرین خطاها\n" + r.map((x) => `${x.created_at.slice(5, 16)} ${x.level} ${x.source}: ${x.message}`).join("\n") : "خطایی ثبت نشده. ✅";
    }
    case "audit": {
      const r = await store.audit(db, 15);
      return r.length ? "🧾 تغییرات اخیر\n" + r.map((x) => `${x.created_at.slice(5, 16)} ${x.actor} ${x.kind}:${x.target} → ${String(x.new_value).slice(0, 80)}`).join("\n") : "تغییری ثبت نشده.";
    }
    case "adduser": {
      if (!/^\d{3,15}$/.test(args[0] || "")) return "استفاده: /adduser TELEGRAM_ID admin";
      if ((args[1] || "admin") !== "admin") return "دسترسی کاربران عادی از طریق طرح‌های اشتراک (💎 تعرفه‌ها / 🛂 درخواست‌ها) مدیریت می‌شود.";
      await db.prepare("INSERT OR IGNORE INTO bot_admins (telegram_user_id,chat_id,claimed_at) VALUES (?,?,?)").bind(args[0], args[0], new Date().toISOString()).run();
      await db.prepare("INSERT INTO af_settings_audit(kind,target,new_value,actor) VALUES ('admin',?, 'added', ?)").bind(args[0], actor).run();
      return `✅ ${args[0]} مدیر شد.`;
    }
    case "removeuser": {
      if (adminEnv(env).has(args[0])) return "این مدیر در تنظیمات Cloudflare (ADMIN_TELEGRAM_IDS) تعریف شده و از ربات قابل حذف نیست.";
      if (String(args[0]) === String(actor)) return "نمی‌توانید خودتان را حذف کنید.";
      const r = await db.prepare("DELETE FROM bot_admins WHERE telegram_user_id=?").bind(String(args[0] || "")).run();
      await db.prepare("INSERT INTO af_settings_audit(kind,target,new_value,actor) VALUES ('admin',?, 'removed', ?)").bind(String(args[0] || ""), actor).run();
      return r.meta.changes ? `✅ ${args[0]} از مدیران حذف شد.` : "چنین مدیری پیدا نشد.";
    }
    case "cleanup": {
      // Telegram cleanup is limited to soft actions (archive). Permanent deletion is only available in the web panel.
      const acts = ["archive_expired", "archive_cancelled", "archive_invalidated", "archive_closed"];
      const pv = await cleanup.preview(db, acts, {}, actor);
      if (!pv.total) return "🧹 چیزی برای پاک‌سازی وجود ندارد. سیگنال‌های فعال هرگز آرشیو نمی‌شوند.";
      await store.kvSet(db, `tgcleanup:${actor}`, { run: pv.run_id, token: pv.token });
      return { html: `🧹 <b>پیش‌نمایش پاک‌سازی</b> (اجرای #${pv.run_id})\n` + pv.items.map((i) => `• ${i.label}: <b>${i.count}</b>`).join("\n") +
        "\n\nسیگنال‌ها حذف نمی‌شوند؛ فقط از فهرست‌ها پنهان می‌شوند و در آمار عملکرد باقی می‌مانند.",
        markup: { inline_keyboard: [[{ text: "✅ اجرای پاک‌سازی", callback_data: `af:cl:${pv.run_id}` }, { text: "انصراف", callback_data: "af:cl:no" }]] } };
    }
    case "groups": {
      const byId = await groups.loadAll(db);
      if (!byId.size) return "هنوز گروهی ساخته نشده است. گروه‌ها را از پنل وب (بخش گروه‌ها) بسازید.";
      const kids = (pid) => [...byId.values()].filter((g) => g.parent_id === pid);
      const lines = [];
      const walk = (pid, depth) => { for (const g of kids(pid)) { lines.push(`${"  ".repeat(depth)}${depth ? "└ " : "• "}${g.name} (#${g.id}) – ${g.members} عضو${g.enabled ? "" : " – غیرفعال"}`); walk(g.id, depth + 1); } };
      walk(null, 0);
      return `👥 گروه‌ها و زیرگروه‌ها:\n${lines.join("\n")}`;
    }
    case "cancel": case "invalidate": {
      const [id, ...why] = args;
      if (!id || why.length === 0) return `استفاده: /${cmd} <شناسه سیگنال> <دلیل>`;
      const r = await lifecycle.adminTransition(db, id, cmd === "cancel" ? "CANCELLED" : "INVALIDATED", why.join(" "), actor);
      return `✅ سیگنال ${r.id} → ${r.state}\nدلیل: ${r.reason}\nنتیجه واقعی آن همچنان برای آمار عملکرد اندازه‌گیری می‌شود.`;
    }
    case "dashboard": {
      const link = await createLoginLink(env, actor);
      return [`🔐 لینک ورود یک‌بار مصرف به داشبورد (۱۰ دقیقه اعتبار، آن را با کسی به اشتراک نگذارید):\n${link}`, null];
    }
    case "backtest": {
      const txt = await performanceText(env);
      const link = await createLoginLink(env, actor, "#backtest");
      return `${txt}\n\n🧪 بک‌تست یک‌ساله و واک‌فوروارد روی داده واقعی KuCoin در بخش Backtesting داشبورد اجرا می‌شود (پلن رایگان Cloudflare اجازه پردازش طولانی در سرور را نمی‌دهد):\n${link}`;
    }
  }
  return null;
}

/** Handles a Telegram update. Returns true if handled, false to let the existing UI handle it. */
export async function handleUpdate(update, env, ctx) {
  const db = env.DB;
  if (update.callback_query) {
    const q = update.callback_query, data = String(q.data || "");
    if (!data.startsWith("af:")) return false;
    const uid = String(q.from.id);
    if (data.startsWith("af:ai:")) {
      if (!(await isAdmin(env, uid))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "فقط مدیر مجاز است.", show_alert: true }); return true; }
      if (!(await store.rateLimit(db, `ai-council:${uid}`, 3, 60000))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "درخواست تکراری است؛ کمی صبر کنید.", show_alert: true }); return true; }
      try {
        const action = data.slice("af:ai:".length);
        if (action !== "on" && action !== "off") throw new Error("فرمان نامعتبر است.");
        const next = await setCouncilEnabled(db, action === "on", uid);
        const markup = { inline_keyboard: [[{ text: next.enabled ? "⏹ خاموش‌کردن مدیریت AI" : "▶️ روشن‌کردن مدیریت AI", callback_data: next.enabled ? "af:ai:off" : "af:ai:on" }]] };
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: next.enabled ? "شورای محلی روشن شد." : "شورا خاموش شد." });
        await tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: formatCouncilReport(next) + "\n\nℹ️ دامنه فعلی: شورای پژوهشی، پایش و داوری. واگذاری کامل عملیات روزمره ربات هنوز فعال نشده است؛ سفارش واقعی، تغییر اهرم و برداشت در اختیار AI نیست.", parse_mode: "HTML", reply_markup: markup });
      } catch (e) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: String(e.message).slice(0, 180), show_alert: true }); }
      return true;
    }
    if (data.startsWith("af:pattern:")) {
      if (!(await isAdmin(env, uid))) {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "فقط مدیر مجاز است.", show_alert: true });
        return true;
      }
      if (!(await store.rateLimit(db, `pattern-mode:${uid}`, 3, 60000))) {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "درخواست تکراری است؛ کمی صبر کنید.", show_alert: true });
        return true;
      }
      const chatId = String(q.message.chat.id);
      if (data === "af:pattern:cancel") {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "لغو شد." });
        return true;
      }
      try {
        if (data === "af:pattern:on:confirm") await activatePatternMode(db, uid);
        else if (data === "af:pattern:off:confirm") await restorePreviousFilters(db, uid);
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "تنظیمات ذخیره شد." });
        const mode = await patternMode(db);
        const markup = { inline_keyboard: mode.active
          ? [[{ text: "↩️ بازگشت به حالت قبل", callback_data: "af:pattern:off:confirm" }]]
          : [[{ text: "🎯 فعال‌سازی استراتژی", callback_data: "af:pattern:on:confirm" }]] };
        await tg(env, "editMessageText", { chat_id: chatId, message_id: q.message.message_id, text: await patternStatusText(db), reply_markup: markup });
      } catch (e) {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: e.message.slice(0, 180), show_alert: true });
      }
      return true;
    }
    if (data.startsWith("af:mtf:")) {
      if (!(await isAdmin(env, uid))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "فقط مدیر مجاز است.", show_alert: true }); return true; }
      if (!(await store.rateLimit(db, `mtf-mode:${uid}`, 3, 60000))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "درخواست تکراری است؛ کمی صبر کنید.", show_alert: true }); return true; }
      const chatId = String(q.message.chat.id);
      if (data === "af:mtf:cancel") { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "لغو شد." }); return true; }
      try {
        if (data.startsWith("af:mtf:on:")) {
          const profile = data.slice("af:mtf:on:".length);
          await activateMtfMode(db, uid, profile);
        } else if (data === "af:mtf:off:confirm") await restoreMtfFilters(db, uid);
        const mode = await mtfMode(db);
        const buttons = mode.active
          ? [[{ text: "↩️ خاموش‌کردن MTF و بازگردانی فیلترها", callback_data: "af:mtf:off:confirm" }]]
          : [[{ text: "⚡ اسکالپ 4H → 15m", callback_data: "af:mtf:on:scalp" }], [{ text: "⚡ اسکالپ سریع 4H → 5m", callback_data: "af:mtf:on:scalp5" }], [{ text: "📅 روزانه 1D → 1H", callback_data: "af:mtf:on:day" }], [{ text: "🌊 سوئینگ 1W → 1D", callback_data: "af:mtf:on:swing" }]];
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "تنظیمات MTF ذخیره شد." });
        await tg(env, "editMessageText", { chat_id: chatId, message_id: q.message.message_id, text: mtfStatusText(mode), reply_markup: { inline_keyboard: buttons } });
      } catch (e) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: String(e.message).slice(0, 180), show_alert: true }); }
      return true;
    }
    if (data.startsWith("af:cl:")) {
      if (!(await isAdmin(env, uid))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "فقط مدیر مجاز است.", show_alert: true }); return true; }
      const chatId = String(q.message.chat.id), saved = await store.kvGet(db, `tgcleanup:${uid}`);
      await db.prepare("DELETE FROM af_kv WHERE key=?").bind(`tgcleanup:${uid}`).run();
      if (data === "af:cl:no" || !saved || String(saved.run) !== data.slice(6)) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "لغو شد / منقضی شد." }); return true; }
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "در حال اجرا…" });
      try {
        const r = await cleanup.execute(db, saved.run, saved.token, uid);
        await send(env, chatId, `🧹 گزارش پاک‌سازی #${r.run_id}: ${r.status}\n` + Object.entries(r.actions).map(([k, v]) => `• ${(cleanup.ACTIONS[k] || {}).fa || k}: ${v.affected}`).join("\n"));
      } catch (e) { await send(env, chatId, `❌ ${e.message}`); }
      return true;
    }
    if (data === "af:clear") {
      if (!(await isAdmin(env, uid))) {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "فقط مدیر می‌تواند فهرست سیگنال‌ها را پاک‌سازی کند.", show_alert: true });
        return true;
      }
      const row = await db.prepare("SELECT COUNT(*) AS n FROM af_signals s WHERE s.status NOT IN ('ACTIVE','TP1_OPEN') AND NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id)").first();
      const count = Number(row && row.n || 0);
      if (!count) {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "سیگنال بسته‌شده‌ای برای آرشیو وجود ندارد؛ سیگنال‌های فعال بدون تغییر باقی می‌مانند." });
        return true;
      }
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "برای تأیید، دکمه پاک‌سازی را بزنید." });
      await send(env, String(q.message.chat.id), "⚠️ پاک‌سازی " + count + " سیگنال\n\nاین کار فقط سیگنال‌های بسته‌شده را از فهرست تلگرام و تاریخچه نمایش خارج می‌کند. سیگنال‌های فعال در فهرست فعال باقی می‌مانند و Monitor آن‌ها را ادامه می‌دهد. سوابق اصلی و آمار عملکرد حفظ می‌شوند.", {
        inline_keyboard: [[
          { text: "🧹 تأیید پاک‌سازی", callback_data: "af:clear:confirm" },
          { text: "انصراف", callback_data: "af:clear:cancel" }
        ]]
      });
      return true;
    }
    if (data === "af:clear:confirm" || data === "af:clear:cancel") {
      if (!(await isAdmin(env, uid))) {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "فقط مدیر مجاز است.", show_alert: true });
        return true;
      }
      const chatId = String(q.message.chat.id);
      if (data === "af:clear:cancel") {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "لغو شد." });
        await tg(env, "editMessageText", { chat_id: chatId, message_id: q.message.message_id, text: "پاک‌سازی لغو شد؛ هیچ سیگنالی تغییر نکرد." }).catch(() => {});
        return true;
      }
      if (!(await store.rateLimit(db, "clear:" + uid, 1, 60000))) {
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "درخواست تکراری است؛ یک دقیقه صبر کنید.", show_alert: true });
        return true;
      }
      const count = await store.archiveAllSignals(db, uid);
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: count ? "فهرست پاک‌سازی شد." : "فهرست از قبل خالی بود." });
      await tg(env, "editMessageText", { chat_id: chatId, message_id: q.message.message_id, text: "🧹 آرشیو انجام شد. " + count + " سیگنال بسته‌شده آرشیو شد. سیگنال‌های فعال و Monitor بدون تغییر باقی ماندند؛ سوابق و آمار عملکرد حفظ شده‌اند." }).catch(() => {});
      return true;
    }
    if (data.startsWith("af:l:") || data.startsWith("af:r:")) {
      const ok = (await isAdmin(env, uid)) || (await userFeatures(env, uid)).has("signals");
      if (!ok) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "این قابلیت در طرح شما فعال نیست." }); return true; }
      if (!(await store.rateLimit(db, `live:${uid}`, 20, 60000))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "چند ثانیه صبر کنید و دوباره بزنید." }); return true; }
      const id = data.slice(5), chatId = String(q.message.chat.id);
      let html, mk;
      try {
        const v = await liveView(db, id);
        if (!v) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "سیگنال پیدا نشد." }); return true; }
        const adminView = await isAdmin(env, uid);
        html = liveCard(v, { admin: adminView });
        if (v.closed && adminView) {
          const events = (await db.prepare("SELECT event,created_at,details,price,reason FROM af_signal_events WHERE signal_id=? ORDER BY id").bind(id).all()).results;
          html += "\n\n" + signalClosureReport(v.signal, events);
        }
        mk = liveMarkup(v.signal, v.closed);
      } catch (e) {
        await store.log(db, "WARN", "live", `${id}: ${e.message}`);
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "KuCoin موقتاً پاسخ نداد؛ چند ثانیه بعد دوباره بزنید.", show_alert: false }).catch(() => {});
        return true;
      }
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "✅ به‌روز شد" }).catch(() => {});
      if (data.startsWith("af:r:")) {
        try { await tg(env, "editMessageText", { chat_id: chatId, message_id: q.message.message_id, text: html, parse_mode: "HTML", reply_markup: mk, disable_web_page_preview: true }); }
        catch (e) { if (!/not modified/.test(e.message)) await send(env, chatId, html, mk, { parse_mode: "HTML" }); }
      } else await send(env, chatId, html, mk, { parse_mode: "HTML" });
      return true;
    }
    if (data.startsWith("af:c:") || data.startsWith("af:ah:") || data === "af:al" || data.startsWith("af:ad:") || data.startsWith("af:z")) {
      const adm = await isAdmin(env, uid);
      if (!adm && !(await userFeatures(env, uid)).size) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "این قابلیت برای مشترکین فعال است." }); return true; }
      if (!(await store.rateLimit(db, `tool:${uid}`, 20, 60000))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "چند ثانیه صبر کنید و دوباره بزنید." }); return true; }
      const chatId = String(q.message.chat.id);
      let out, edit = false;
      try {
        if (data.startsWith("af:c:")) { out = await coinView(env, data.slice(5)); edit = String(q.message.text || "").startsWith("🔬 تحلیل"); }
        else if (data.startsWith("af:ah:")) {
          const sym = data.slice(6); let px = "";
          try { const c = (await contracts(env, [sym])).m[sym]; if (c) px = `\nقیمت فعلی ${displaySymbol(sym)}: <code>${fmtPrice(c[0])}</code>`; } catch { /* optional */ }
          out = { html: `🔔 برای ثبت هشدار ${displaySymbol(sym)} بنویسید:\n<code>/alert ${coinName(sym)} قیمت</code>${px}` };
        } else if (data === "af:al") out = await listAlerts(env, uid);
        else if (data.startsWith("af:z:")) {
          const id = data.slice(5);
          out = { html: "🧮 <b>حجم پوزیشن</b>\nموجودی حساب فیوچرز خود را انتخاب کنید (یا بنویسید <code>/size مبلغ</code>):", markup: { inline_keyboard: [[100, 500, 1000], [2500, 5000, 10000]].map((r) => r.map((a) => ({ text: `${a.toLocaleString("en-US")} $`, callback_data: `af:zz:${a}:${id}` }))) } };
        } else if (data.startsWith("af:zz:")) { const [, , amt, ...rest] = data.split(":"); out = await sizeView(env, amt, rest.join(":")); }
        else { const ok = await deleteAlert(env, uid, data.slice(6)); out = await listAlerts(env, uid); edit = true; await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: ok ? "🗑 حذف شد" : "قبلاً حذف شده بود" }).catch(() => {}); }
      } catch (e) {
        await store.log(db, "WARN", "tools", `${data}: ${e.message}`);
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "KuCoin موقتاً پاسخ نداد؛ چند ثانیه بعد دوباره بزنید." }).catch(() => {});
        return true;
      }
      if (!data.startsWith("af:ad:")) await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "" }).catch(() => {});
      if (edit) {
        try { await tg(env, "editMessageText", { chat_id: chatId, message_id: q.message.message_id, text: out.html, parse_mode: "HTML", reply_markup: out.markup, disable_web_page_preview: true }); }
        catch (e) { if (!/not modified/.test(e.message)) await send(env, chatId, out.html, out.markup, { parse_mode: "HTML" }); }
      } else await send(env, chatId, out.html, out.markup, { parse_mode: "HTML" });
      return true;
    }
    if (data.startsWith("af:s:")) {
      const ok = (await isAdmin(env, uid)) || (await userFeatures(env, uid)).has("signals");
      if (!ok) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "این قابلیت در طرح شما فعال نیست." }); return true; }
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "" }).catch(() => {});
      const d = await signalDetail(env, [data.slice(5)]);
      if (d && d.html) await send(env, String(q.message.chat.id), d.html, d.markup, { parse_mode: "HTML" }); else await send(env, String(q.message.chat.id), String(d));
      return true;
    }
    if (!(await isAdmin(env, uid))) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "فقط مدیر" }); return true; }
    const [, op, fid] = data.split(":");
    if (op === "e" && (fid === "refresh" || (ENGINES[fid] && fid !== "baseline"))) {
      let note = "به‌روز شد";
      if (fid !== "refresh") {
        const cur = new Set((await store.snapshot(db)).settings.shadow_engines || []);
        if (cur.has(fid)) cur.delete(fid); else cur.add(fid);
        cur.add("baseline"); // baseline shadow is the reference for every comparison
        await store.setSetting(db, "shadow_engines", [...cur], uid, "telegram: shadow toggle");
        note = `${fid}: ${cur.has(fid) ? "Shadow روشن" : "Shadow خاموش"}`;
      }
      const [txt, mk] = await enginesText(env);
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: note });
      try { await tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: txt, reply_markup: mk }); } catch { /* unchanged */ }
      return true;
    }
    if (op === "t" && REGISTRY[fid]) {
      const cur = (await store.snapshot(db)).filters[fid];
      await store.setFilter(db, fid, { enabled: !cur.enabled }, uid, cur.version);
      const [txt, mk] = await filtersText(env);
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: `${fid}: ${!cur.enabled ? "ON" : "OFF"}` });
      try { await tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: txt, reply_markup: mk }); } catch { /* unchanged */ }
    }
    return true;
  }
  const m = update.message;
  if (!m || !m.from || !m.chat || typeof m.text !== "string") return false;
  const uid = String(m.from.id), chat = String(m.chat.id);
  // a pending multi-step dialog of the existing UI (e.g. broadcast) owns the next message
  if (await db.prepare("SELECT 1 AS x FROM telegram_ui_state WHERE telegram_user_id=?").bind(uid).first()) return false;
  let [cmd, args] = parse(m.text);
  if (cmd === "pattern5m") { cmd = "pattern"; args = ["backtest", "start", "5m"]; }
  if (cmd === "patternstatus") { cmd = "pattern"; args = ["backtest", "status"]; }
  if (!OWN_CMDS.has(cmd)) return false;
  if (!(await db.prepare("SELECT 1 AS x FROM bot_users WHERE telegram_user_id=?").bind(uid).first())) return false; // let the existing UI register new users
  if (cmd === "signals") return false; // preserve the legacy graphical signal-status dashboard and its reset controls
  const admin = await isAdmin(env, uid);
  if (cmd === "panel") {
    // web panel for every role (group managers, analysts, viewers); permissions are enforced server-side per request
    const pr = await groups.principal(db, uid, adminEnv(env));
    if (!pr) { await send(env, chat, "⛔ برای شما نقشی در پنل تعریف نشده است."); return true; }
    if (!(await store.rateLimit(db, `panel:${uid}`, 5, 600000))) { await send(env, chat, "درخواست‌های زیاد؛ چند دقیقه بعد دوباره تلاش کنید."); return true; }
    await send(env, chat, `🔐 لینک ورود یک‌بار مصرف به پنل (نقش: ${pr.role}، ۱۰ دقیقه اعتبار):\n${await createLoginLink(env, uid)}`);
    return true;
  }
  const kb = admin ? adminKeyboard() : userKeyboard(await userFeatures(env, uid));
  if (!(await store.rateLimit(db, `tg:${uid}`, admin ? 60 : 20, 60000))) { await send(env, chat, "درخواست‌های زیاد؛ یک دقیقه صبر کنید."); return true; }
  if (ADMIN_CMDS.has(cmd) && !admin) { await send(env, chat, "⛔ این دستور فقط برای مدیر است. / Admin only."); return true; }
  if (!admin && FEATURE[cmd]) {
    const f = await userFeatures(env, uid);
    if (!f.size) return false; // existing UI shows the membership prompt
    if (FEATURE[cmd] !== "*" && !f.has(FEATURE[cmd])) { await send(env, chat, "این قابلیت در طرح فعلی شما فعال نیست."); return true; }
  }
  try {
    let out;
    switch (cmd) {
      case "help": { const st = (await store.snapshot(db)).settings; out = { html: admin ? adminHelp(st) : userHelp(st, (await userFeatures(env, uid)).size > 0) }; break; }
      case "status": out = await statusText(env); break;
      case "watchlist": out = await watchlistText(env); break;
      case "signals": out = await signalsText(env, false, 8, uid); break;
      case "active": out = await signalsText(env, true); break;
      case "history": out = await historyText(env); break;
      case "performance": out = await performanceText(env); break;
      case "signal": out = await signalDetail(env, args); break;
      case "market": out = await marketView(env); break;
      case "coin": out = args[0] ? await coinView(env, args[0]) : { html: "🔬 <b>تحلیل ارز هوشمند</b>\nنماد را از یونیورس فعال ۵۰تایی انتخاب کنید. صفحهٔ تحلیل، وضعیت استراتژی فعال و آخرین ارزیابی معتبر را نشان می‌دهد:", markup: coinPicker(await marketSymbols(env), "af:c:") }; break;
      case "alert": out = args.length >= 2 ? await addAlert(env, uid, chat, args[0], args[1]) : args[0] && /^(del|حذف)$/i.test(args[0]) ? await listAlerts(env, uid) : { html: alertUsage() }; break;
      case "alerts": out = await listAlerts(env, uid); break;
      case "size": out = await sizeView(env, args[0], args[1] || null); break;
      case "report": out = { html: await dailyReport(env) }; break;
      case "scan": {
        if (!(await store.rateLimit(db, `scan:${uid}`, admin ? 6 : 2, 600000))) { out = "اسکن دستی محدود است؛ چند دقیقه بعد دوباره تلاش کنید."; break; }
        await send(env, chat, "🔎 اسکن همه ارزها روی آخرین کندل بسته‌شده شروع شد...", kb);
        ctx.waitUntil((async () => {
          try {
            const res = await scanAll(env, { notify: (k, s) => deliver(env, k, s), source: `manual:${uid}` });
            const lines = scanSummary(res);
            await send(env, chat, lines.join("\n"));
          } catch (e) { await store.log(db, "ERROR", "scan", e.message); await send(env, chat, "اسکن به دلیل خطای موقت کامل نشد؛ دوباره تلاش کنید.").catch(() => {}); }
        })());
        return true;
      }
      default: out = await doAdmin(env, cmd, args, uid);
    }
    if (out === null || out === undefined) return false;
    if (Array.isArray(out)) await send(env, chat, out[0], out[1] || kb);
    else if (out && out.html) await send(env, chat, out.html, out.markup || kb, { parse_mode: "HTML" });
    else await send(env, chat, out, kb);
  } catch (e) {
    await send(env, chat, `❌ ${e.message}`).catch(() => {});
    if (!(e instanceof store.ConflictError) && !/invalid|unknown|must be|at least|at most|allowed/.test(e.message)) await store.log(db, "ERROR", "telegram", `${cmd}: ${e.message}`);
  }
  return true;
}

export function scanSummary(res) {
  const lines = ["🔎 نتیجه اسکن | Scan result", "━━━━━━━━━━━━━━"];
  const by = new Map();
  for (const r of res) { if (!by.has(r.symbol)) by.set(r.symbol, []); by.get(r.symbol).push(r); }
  let pend = 0;
  for (const [sym, rs] of by) {
    const cells = rs.map((r) => {
      if (r.mtf) { const m = r.mtf; return `MTF ${String(m.profile || "").toUpperCase()} | ${m.scanned || 0}/${m.symbols || 0} بررسی | ${m.waiting || 0} انتظار | ${(m.issued || []).length} سیگنال | ${(m.errors || []).length} خطا`; }
      if (r.pattern) {
        const p = r.pattern;
        if (p.pending || p.locked) return "1M 🎯 استراتژی الگو فعال | اسکن زمان‌بندی‌شده در حال اجراست؛ درخواست جدید اجرا نشد";
        return `1M 🎯 ${p.active ? "استراتژی فعال" : "غیرفعال"} | ${p.scanned || 0}/${p.symbols || 0} ارز | کاندیدا ${p.candidates || 0} | ${p.issued ? "ارسال شد " + p.issued : "بدون سیگنال"}`;
      }
      const tf = String(r.timeframe).toUpperCase();
      if (r.error) return `${tf} ⚠️`;
      if (r.pending) { pend++; return `${tf} ⏳`; }
      if (r.signal) return `${tf} ${r.signal.direction === "LONG" ? "🟢 LONG" : "🔴 SHORT"} ✅`;
      return `${tf} ⚪ ${fixed(r.decision.setup_score || 0, 0)}`;
    });
    lines.push(`• ${displaySymbol(sym)}:  ${cells.join("  |  ")}`);
  }
  const sigs = res.filter((r) => r.signal);
  const patternPending = res.some((r) => r.pattern?.pending || r.pattern?.locked);
  lines.push("━━━━━━━━━━━━━━", patternPending
    ? "⏳ اسکن استراتژی الگو هم‌اکنون توسط اجرای زمان‌بندی‌شده در حال انجام است؛ نتیجه NO TRADE نیست و هیچ مسیر 1H/4H جایگزین نشده است."
    : sigs.length ? `✅ سیگنال روی آخرین کندل: ${sigs.map((r) => `${displaySymbol(r.symbol)} ${r.timeframe.toUpperCase()}`).join("، ")} (کارت کامل در «📌 سیگنال‌های فعال»)` : "در آخرین کندل بسته‌شده هیچ ارزی شرایط ورود را نداشت (NO TRADE).");
  lines.push("عدد کنار ⚪ امتیاز ستاپ است (۰ تا ۱۰۰).");
  if (pend) lines.push(`⏳ ${pend} جفت در صف ارزیابی خودکار است (هر دقیقه ۴ جفت) و نتیجه‌اش چند دقیقه دیگر آماده می‌شود.`);
  const pattern = res.find((r) => r.pattern)?.pattern;
  if (pattern?.bootstrapping) lines.push(`📥 دریافت تاریخچه ۳۰۰۰ کندلی در حال تکمیل است؛ ${pattern.bootstrapping} ارز هنوز به تاریخچه کامل نیاز دارند.`);
  if (res.some((r) => r.error)) lines.push("⚠️ خطای داده: KuCoin موقتاً پاسخ نداد؛ دقیقه بعد خودکار دوباره تلاش می‌شود.");
  return lines;
}

let SUBS = null;
export const setSubscriberNotifier = (f) => { SUBS = f; };
/** Deliver a new signal / status change to admins and (optionally) subscribers with the 'signals' feature. */
export async function deliver(env, kind, s, notifySubscribers = null) {
  if (kind === "pattern_backtest") {
    for (const chat of await adminChats(env)) {
      try { await send(env, chat, s.text, undefined, { parse_mode: "HTML" }); }
      catch (e) { await store.log(env.DB, "WARN", "deliver", `pattern backtest ${chat}: ${e.message}`); }
    }
    return;
  }
  const isPattern = kind === "pattern_signal";
  const isPatternInvalid = kind === "pattern_invalid";
  const signal = isPattern || isPatternInvalid ? s.signal : s;
  let text = isPattern || kind === "signal" ? signalCard(signal) : isPatternInvalid
    ? `⚠️ <b>الگو باطل شد</b>\n${displaySymbol(signal.symbol)} | ${signal.direction}\nهمبستگی مسیر واقعی با سناریو پس از ${s.checked_bars} کندل: <b>${Number(s.correlation).toFixed(3)}</b> (کمتر از ${Number(s.threshold ?? 0.3).toFixed(2)})\nاین هشدار به معنی تغییر خودکار SL/TP نیست؛ سطوح ثبت‌شده ثابت می‌مانند.`
    : signalUpdateCard(signal);
  if (isPattern) {
    const p = s.pattern || {};
    text += `\n\n🎯 <b>استراتژی خطوط + کپی الگو</b>\nستاپ: ${p.setup || "-"} | شباهت: ${Number(p.similarity || 0).toFixed(3)}\nغلبه سناریو: ${(Number(p.dominance || 0) * 100).toFixed(1)}% | برخورد خطوط: ${p.line_touches || 0}\nامتیاز: ${signal.setup_score}/100 | RR خالص: ${Number(p.net_rr || 0).toFixed(2)}\nحالت: Paper`;
  }
  const opts = { parse_mode: "HTML", ...(isOpen(signal) ? { reply_markup: signalMarkup(signal) } : {}) };
  const sendOne = async (chat, body) => {
    if (isPattern && s.chartUrl) {
      try {
        await tg(env, "sendPhoto", { chat_id: chat, photo: s.chartUrl, caption: body.slice(0, 1000), parse_mode: "HTML", ...(isOpen(signal) ? { reply_markup: signalMarkup(signal) } : {}) });
        return;
      } catch (e) {
        // Chart provider/Telegram photo failures must not suppress the actual signal.
        await store.log(env.DB, "WARN", "deliver", `pattern chart fallback ${chat}: ${e.message}`);
      }
    }
    await send(env, chat, body, undefined, opts);
  };
  for (const chat of await adminChats(env)) {
    try { await sendOne(chat, text); }
    catch (e) { await store.log(env.DB, "WARN", "deliver", `admin ${chat}: ${e.message}`); }
  }
  const st = (await store.snapshot(env.DB)).settings;
  if (!st.notify_subscribers) return;
  if (notifySubscribers && !isPattern && !isPatternInvalid) {
    try { await notifySubscribers(env, text, opts); }
    catch (e) { await store.log(env.DB, "WARN", "deliver", `subscribers: ${e.message}`); }
    return;
  }
  if (signal && signal.admin_state) return;
  try {
    if (isPattern) {
      await deliverToSubscribers(env, "signal", signal, text, opts, { sendFn: async (_env, chat, body) => sendOne(chat, body) });
    } else if (isPatternInvalid) {
      await deliverToSubscribers(env, "update", signal, text, opts, { sendFn: async (_env, chat, body) => send(env, chat, body, undefined, opts) });
    } else {
      await deliverToSubscribers(env, kind, signal, text, opts);
    }
  } catch (e) { await store.log(env.DB, "WARN", "deliver", `subscribers: ${e.message}`); }
}

const ALERT_OF = (status) => (status === "SL" ? "sl" : /^TP1_(OPEN|TP2|BE)$/.test(status) ? "tp" : /EXPIRED/.test(status) ? "expiry" : null);
/**
 * Subscriber delivery with per-group rules (groups.js) and an idempotent per-recipient log (af_delivery_log):
 * the same signal/update is never sent twice to the same user, and every filtered recipient is recorded with a reason.
 * Users outside any group keep the original behaviour (active plan with the "signals" feature receives everything).
 */
export async function deliverToSubscribers(env, kind, s, text, opts, { sendFn = send, nowMs = Date.now() } = {}) {
  const db = env.DB;
  const subs = (await db.prepare("SELECT DISTINCT u.telegram_user_id, u.chat_id FROM bot_users u JOIN user_subscriptions x ON x.telegram_user_id=u.telegram_user_id JOIN subscription_plans p ON p.id=x.plan_id WHERE u.status='ACTIVE' AND x.status='ACTIVE' AND x.expires_at>? AND p.features_json LIKE '%signals%'").bind(new Date(nowMs).toISOString()).all()).results;
  if (!subs.length) return { sent: 0, filtered: 0, skipped: 0 };
  const logKind = kind === "signal" ? "signal" : `update:${s.status}`;
  let plan;
  if (kind === "signal") plan = await groups.planDelivery(db, s, subs, { nowMs });
  else {
    // updates go only to recipients that actually received the signal, and only if their group wants this alert
    const got = new Set((await db.prepare("SELECT telegram_user_id FROM af_delivery_log WHERE signal_id=? AND kind='signal' AND status='SENT'").bind(s.id).all()).results.map((r) => String(r.telegram_user_id)));
    const byId = await groups.loadAll(db);
    const mem = new Map((await db.prepare("SELECT telegram_user_id, group_id FROM af_group_members").all()).results.map((r) => [String(r.telegram_user_id), Number(r.group_id)]));
    const alert = ALERT_OF(s.status);
    plan = { deliver: [], filtered: [] };
    for (const rc of subs) {
      const uid = String(rc.telegram_user_id), gid = mem.get(uid);
      if (gid === undefined) { plan.deliver.push({ ...rc, group_id: null }); continue; }
      if (!got.has(uid)) { plan.filtered.push({ ...rc, group_id: gid, reason: "did not receive the signal" }); continue; }
      const res = byId.has(gid) ? groups.resolve(byId, gid) : null;
      if (!res || !res.enabled) { plan.filtered.push({ ...rc, group_id: gid, reason: "group disabled" }); continue; }
      if (alert && !res.settings.alerts.includes(alert)) { plan.filtered.push({ ...rc, group_id: gid, reason: `alert ${alert} disabled for group` }); continue; }
      plan.deliver.push({ ...rc, group_id: gid });
    }
  }
  let sent = 0, skipped = 0;
  for (const rc of plan.filtered) await db.prepare("INSERT OR IGNORE INTO af_delivery_log(signal_id,kind,telegram_user_id,group_id,status,detail) VALUES (?,?,?,?,'FILTERED',?)").bind(s.id, logKind, String(rc.telegram_user_id), rc.group_id, rc.reason).run();
  for (const rc of plan.deliver) {
    // claim first (idempotency): a retried cron or a double notify cannot send twice
    const claim = await db.prepare("INSERT OR IGNORE INTO af_delivery_log(signal_id,kind,telegram_user_id,group_id,status) VALUES (?,?,?,?,'SENT')").bind(s.id, logKind, String(rc.telegram_user_id), rc.group_id).run();
    if (!Number(claim.meta?.changes || 0)) { skipped++; continue; }
    // groups with show_analysis=false receive the compact card (levels + risk only, no filter reasoning)
    const body = kind === "signal" && rc.show_analysis === false ? signalBrief(s) : text;
    try { await sendFn(env, rc.chat_id, body, undefined, opts); sent++; }
    catch (e) { await db.prepare("UPDATE af_delivery_log SET status='FAILED',detail=? WHERE signal_id=? AND kind=? AND telegram_user_id=?").bind(String(e.message).slice(0, 300), s.id, logKind, String(rc.telegram_user_id)).run(); }
    if (sent && sent % 20 === 0) await new Promise((r) => setTimeout(r, 1000));
  }
  return { sent, filtered: plan.filtered.length, skipped };
}


export const USER_BOT_COMMANDS = [
  ["start", "شروع و معرفی ربات"], ["help", "راهنمای استفاده"],
  ["status", "وضعیت سیستم و رصد بازار"], ["scan", "درخواست اسکن بازار"],
  ["active", "سیگنال‌های فعال"], ["signals", "آخرین سیگنال‌ها"],
  ["watchlist", "فهرست پایش نمادها"], ["history", "تاریخچه سیگنال‌ها"],
  ["performance", "گزارش عملکرد ثبت‌شده"], ["market", "نمای کلی بازار"],
  ["coin", "تحلیل یک ارز"], ["alerts", "فهرست هشدارهای قیمت"],
  ["alert", "ثبت هشدار قیمت"], ["size", "محاسبه حجم پوزیشن"],
  ["plans", "طرح‌های اشتراک"], ["mysub", "وضعیت اشتراک من"],
  ["report", "گزارش روزانه"]
].map(([command, description]) => ({ command, description }));

export const ADMIN_BOT_COMMANDS = [
  ...USER_BOT_COMMANDS,
  ...[
  ["dashboard", "ورود امن به داشبورد وب"], ["filters", "وضعیت فیلترها"],
  ["filter", "جزئیات یک فیلتر"], ["enable", "فعال‌سازی فیلتر با شناسه"],
  ["disable", "غیرفعال‌سازی فیلتر با شناسه"], ["settings", "تنظیمات موتور و ریسک"],
  ["set", "تغییر پارامتر مجاز"], ["reset", "بازنشانی تنظیمات فیلتر"],
  ["symbols", "مدیریت نمادهای تحت پایش"], ["timeframes", "مدیریت تایم‌فریم‌ها"],
  ["pattern", "استراتژی خطوط و کپی الگو"],
  ["pattern5m", "شروع بک‌تست مستقل ۵ دقیقه‌ای"], ["patternstatus", "وضعیت و پیشرفت بک‌تست الگو"],
  ["backtest", "گزارش بک‌تست و واک‌فوروارد"],
  ["engines", "وضعیت موتورهای تحلیلی و AI"],
  ["mtf", "مدیریت موتور چندتایم‌فریمی"],
  ["pause", "توقف صدور سیگنال جدید"], ["resume", "ادامه رصد و صدور سیگنال"],
  ["errors", "آخرین خطاهای سیستم"], ["audit", "تاریخچه تغییر تنظیمات"],
  ["cleanup", "مدیریت پاک‌سازی سیگنال‌ها"], ["groups", "مدیریت گروه‌های تلگرام"],
  ["adduser", "افزودن مدیر مجاز"], ["removeuser", "حذف مدیر مجاز"],
  ["cancel", "لغو عملیات در انتظار"], ["invalidate", "ابطال سیگنال"]
].map(([command, description]) => ({ command, description }))
];

/** Keep Telegram's slash-command menu synchronized for members and private admin chats. */
export async function syncBotCommands(env) {
  if (!telegramConfigured(env)) return { skipped: true };
  const db = env.DB;
  const key = "ui:bot_commands_version";
  const version = "3";
  const current = await db.prepare("SELECT value FROM af_kv WHERE key=?").bind(key).first();
  if (current?.value === version) return { skipped: true };
  await tg(env, "setMyCommands", { commands: USER_BOT_COMMANDS });
  let adminsUpdated = 0;
  for (const chat of await adminChats(env)) {
    await tg(env, "setMyCommands", {
      commands: ADMIN_BOT_COMMANDS,
      scope: { type: "chat", chat_id: Number(chat) }
    });
    adminsUpdated++;
  }
  await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .bind(key, version, new Date().toISOString()).run();
  return { users: USER_BOT_COMMANDS.length, adminCommands: ADMIN_BOT_COMMANDS.length, adminsUpdated };
}

export const KB_VERSION = "15";
/** One-time push after a UI upgrade: sends admins the new persistent keyboard + a preview of the signal card. */
export async function announceUiUpgrade(env) {
  const db = env.DB;
  if (!telegramConfigured(env)) return false;
  const chats = await adminChats(env);
  if (!chats.length) return false;
  let delivered = 0;
  for (const chat of chats) {
    // Track delivery per admin chat. A failed Telegram request must remain retryable
    // on the next cron tick instead of consuming a single global version marker.
    const key = `ui:kb_version:${chat}`;
    const cur = await db.prepare("SELECT value FROM af_kv WHERE key=?").bind(key).first();
    if (cur && cur.value === KB_VERSION) continue;
    try {
      await send(env, chat, "🚀 <b>منوی مدیر بازآرایی شد</b>\n\nکیبورد اصلی جمع‌وجورتر شده و داشبورد گرافیکی بررسی سیگنال‌ها، وضعیت‌ها و بازنشانی سیگنال‌ها حفظ شده است. ابزارهای تخصصی MTF، Shadow و بک‌تست نیز از مسیرهای مدیریتی قبلی در دسترس‌اند.\n\nسامانه فقط سیگنال پژوهشی ارائه می‌کند و سفارش واقعی ارسال نمی‌کند.", adminKeyboard(), { parse_mode: "HTML" });
      await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, KB_VERSION, new Date().toISOString()).run();
      delivered++;
    } catch (e) {
      await store.log(db, "WARN", "telegram", `ui announce ${chat}: ${e.message}`);
    }
  }
  return delivered > 0;
}
