// ADNANI FUTURES AI – Cloudflare Worker entry (Free plan). Research signals only: no orders, no withdrawals, no trading keys.
import { handleTelegramUpdate, notifySignalSubscribers } from "./legacy/telegram-ui.mjs";
import { handleUpdate, setSubscriberNotifier, deliver, tg, send, announceUiUpgrade, syncBotCommands, adminEnv, adminChats } from "./telegram.js";
import { runCouncilCycle, councilNoticeDue, formatCouncilReport } from "./ai_council.js";
import { applyBranding } from "./brand.js";
import { principal } from "./groups.js";
import { maybeAutoCleanup } from "./cleanup.js";
import { checkAlerts, maybeDailyReport } from "./market.js";
import { handleApi } from "./api.js";
import { consumeLogin, logout, session, baseUrl, safeEqual } from "./auth.js";
import { isAdmin } from "./telegram.js";
import { tick, scanAll } from "./service.js";
import * as store from "./store.js";
import { DECISION_FA } from "./format.js";
import { fixed } from "./pyfmt.js";
import { ASSETS } from "./assets.gen.js";

setSubscriberNotifier(notifySignalSubscribers);

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-frame-options": "DENY", "permissions-policy": "camera=(), microphone=(), geolocation=()", "strict-transport-security": "max-age=31536000" };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SEC } });
const html = (body, status = 200, extra = {}) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP, ...SEC, ...extra } });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const page = (title, inner) => `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><link rel="stylesheet" href="/assets/dashboard.css"></head><body><main style="max-width:520px;margin:12vh auto;padding:20px"><div class="card">${inner}</div></main></body></html>`;

/** Fallback for the legacy panel's manual-scan hook: runs the new engine scan and reports. */
function manualScan(env, chat, ctx) {
  ctx.waitUntil((async () => {
    try {
      const res = await scanAll(env, { notify: (k, s) => deliver(env, k, s), source: `manual:${chat}` });
      const lines = ["🔎 نتیجه اسکن / Scan result"];
      for (const r of res) {
        if (r.error) { lines.push(`⚠️ ${r.symbol} ${r.timeframe}: خطای داده`); continue; }
        if (r.pattern) {
          const p = r.pattern;
          if (p.pending || p.locked) {
            lines.push("⏳ استراتژی الگو فعال است؛ اجرای زمان‌بندی‌شده هم‌اکنون مشغول اسکن است. این درخواست به اسکنر 1H/4H تغییر مسیر نداد.");
          } else {
            lines.push(`🎯 ${p.active ? "استراتژی الگو فعال" : "غیرفعال"} | اسکن ${p.scanned || 0}/${p.symbols || 0} ارز | کاندیدا ${p.candidates || 0} | ${p.issued ? "سیگنال " + p.issued : "بدون سیگنال واجد شرایط"}`);
          }
          continue;
        }
        lines.push(`${r.signal ? DECISION_FA[r.signal.direction] + " ✅ " + r.signal.id : "⚪ NO TRADE"} | ${r.symbol} ${r.timeframe} | score ${fixed(r.decision?.setup_score || 0, 1)}`);
      }
      await send(env, chat, lines.join("\n"));
    } catch (e) { await store.log(env.DB, "ERROR", "scan", e.message); await send(env, chat, "اسکن به دلیل خطای موقت کامل نشد؛ دوباره تلاش کنید.").catch(() => {}); }
  })());
}

async function ensureWebhook(env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.WEBHOOK_SECRET || !env.PUBLIC_BASE_URL) return;
  const url = `${baseUrl(env)}/telegram`;
  const info = await tg(env, "getWebhookInfo", {});
  if (info.url !== url || !(info.allowed_updates || []).includes("callback_query")) {
    await tg(env, "setWebhook", { url, secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
    await store.log(env.DB, "INFO", "telegram", "webhook (re)registered");
  }
}

function asset(path) {
  const a = ASSETS[path];
  if (!a) return new Response("not found", { status: 404, headers: SEC });
  return new Response(a.body, { headers: { "content-type": a.type, "cache-control": "no-cache", "content-security-policy": CSP, ...SEC } });
}

async function telegramHealth(env) {
  try {
    const [me, wh] = await Promise.all([tg(env, "getMe", {}), tg(env, "getWebhookInfo", {})]);
    const allowed = Array.isArray(wh.allowed_updates) ? wh.allowed_updates : [];
    return json({ ok: true, botUsername: me.username || null, botName: me.first_name || null, webhookConfigured: wh.url === `${baseUrl(env)}/telegram` && allowed.includes("callback_query"), pendingUpdates: Number(wh.pending_update_count || 0), lastWebhookError: Boolean(wh.last_error_message) });
  } catch { return json({ ok: false, telegramApi: "unavailable" }, 503); }
}

async function health(env) {
  // Keep the public health probe cheap: never COUNT(*) across growing signal/scan ledgers.
  // A single indexed lookup reads only the three operational KV keys needed here.
  const row = await env.DB.prepare(`SELECT
    (SELECT value FROM af_kv WHERE key='heartbeat:cron') AS heartbeat_value,
    (SELECT updated_at FROM af_kv WHERE key='heartbeat:cron') AS heartbeat_at,
    (SELECT (CAST(strftime('%s','now') AS INTEGER)-CAST(strftime('%s',updated_at) AS INTEGER))*1000 FROM af_kv WHERE key='heartbeat:cron') AS heartbeat_age_ms,
    (SELECT value FROM af_kv WHERE key='heartbeat:cron:progress') AS progress_value,
    (SELECT updated_at FROM af_kv WHERE key='heartbeat:cron:progress') AS progress_at,
    (SELECT (CAST(strftime('%s','now') AS INTEGER)-CAST(strftime('%s',updated_at) AS INTEGER))*1000 FROM af_kv WHERE key='heartbeat:cron:progress') AS progress_age_ms,
    (SELECT value FROM af_kv WHERE key='lock:tick') AS lock_value
  FROM (SELECT 1) AS probe`).first().catch(() => null);
  const parse = (value) => { try { return value ? JSON.parse(value) : null; } catch { return null; } };
  const progress = parse(row?.progress_value);
  const lock = parse(row?.lock_value);
  const age = row?.heartbeat_age_ms === undefined || row?.heartbeat_age_ms === null ? null : Number(row.heartbeat_age_ms);
  const progressAge = row?.progress_age_ms === undefined || row?.progress_age_ms === null ? null : Number(row.progress_age_ms);
  return json({
    ok: true,
    service: env.SERVICE_NAME || "adnani-kucoin-staging",
    engine: "ADNANI FUTURES AI 2.0 (JS, parity-tested with Python reference)",
    exchange: "kucoin-futures-usdtm",
    mode: "research-signals-only",
    trading: "disabled",
    database: row ? "connected" : "error",
    cron: {
      last_at: row?.heartbeat_at || null,
      age_s: age === null ? null : Math.round(age / 1000),
      healthy: age !== null && age >= 0 && age < 180000,
      progress: progress ? { phase: progress.phase, at: row?.progress_at || null, age_s: progressAge === null ? null : Math.round(progressAge / 1000) } : null,
      lock_active: Number(lock?.until || 0) > Date.now(),
      lock_until: Number(lock?.until || 0) || null,
    },
    signals: { counts_available: false, note: "Full ledger counts are intentionally excluded from the low-cost health probe." },
  });
}

async function login(request, env, url) {
  const next = (url.searchParams.get("next") || "").replace(/[^a-z_\/A-Z0-9.-]/g, "").slice(0, 60);
  if (request.method === "GET") {
    const t = url.searchParams.get("t");
    if (!t) return html(page("ورود", `<h1>ورود به داشبورد</h1><p class="muted">برای ورود، در ربات تلگرام دستور <b>/dashboard</b> را بفرستید تا لینک یک‌بار مصرف (۱۰ دقیقه) دریافت کنید.</p><p class="muted">To sign in, send /dashboard to the Telegram bot.</p>`));
    // the token is consumed only on an explicit POST, so link previews/prefetchers cannot burn it
    return html(page("ورود", `<h1>ورود به داشبورد ADNANI</h1><p class="muted">برای ادامه روی دکمه بزنید. Click to continue.</p><form method="post" action="/dashboard/login"><input type="hidden" name="t" value="${esc(t.slice(0, 100))}"><input type="hidden" name="next" value="${esc(next)}"><button type="submit">ورود / Sign in</button></form>`));
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return html(page("خطا", "<p>bad origin</p>"), 403);
  if (!(await store.rateLimit(env.DB, `login:${request.headers.get("cf-connecting-ip") || "?"}`, 10, 600000))) return html(page("خطا", "<p>تلاش‌های زیاد؛ بعداً امتحان کنید.</p>"), 429);
  const form = await request.formData().catch(() => null);
  const r = form ? await consumeLogin(env, String(form.get("t") || "")) : null;
  if (!r || !(await principal(env.DB, r.uid, adminEnv(env)))) { await store.log(env.DB, "WARN", "auth", "invalid or expired dashboard login token"); return html(page("خطا", `<h1>لینک نامعتبر یا منقضی</h1><p class="muted">دوباره در ربات /dashboard را بفرستید. Link invalid or expired.</p>`), 403); }
  await store.log(env.DB, "INFO", "auth", `dashboard login ${r.uid}`);
  const nx = String(form.get("next") || "").replace(/[^a-z_\/A-Z0-9.-]/g, "").slice(0, 60);
  return new Response(null, { status: 303, headers: { location: `/dashboard${nx ? "#" + nx : ""}`, "set-cookie": r.cookie, "cache-control": "no-store", ...SEC } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), p = url.pathname, m = request.method;
    try {
      if (m === "GET" && (p === "/" || p === "/health")) return await health(env);
      if (m === "GET" && p === "/telegram-health") return await telegramHealth(env);
      if (p === "/telegram") {
        if (m !== "POST") return new Response("method not allowed", { status: 405 });
        if (!env.WEBHOOK_SECRET || !safeEqual(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.WEBHOOK_SECRET)) return new Response("unauthorized", { status: 401 });
        const update = await request.json().catch(() => null);
        if (!update) return new Response("bad request", { status: 400 });
        try {
          const handled = await handleUpdate(update, env, ctx);
          if (!handled) await handleTelegramUpdate(update, env, ctx, manualScan);
        } catch (e) { await store.log(env.DB, "ERROR", "telegram", e.message).catch(() => {}); }
        return new Response("ok"); // always 200 so Telegram does not redeliver forever
      }
      if (p === "/dashboard/login") return await login(request, env, url);
      if (p === "/dashboard/logout" && m === "POST") {
        const s = await session(env, request);
        if (s && request.headers.get("x-csrf-token") === s.csrf) await logout(env, request);
        return new Response(null, { status: 204, headers: { "set-cookie": "af_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0", ...SEC } });
      }
      if (p === "/dashboard" || p === "/dashboard/") {
        const s = await session(env, request);
        if (!s || !(await principal(env.DB, s.uid, adminEnv(env)))) return Response.redirect(`${url.origin}/dashboard/login`, 302);
        return asset("/dashboard.html");
      }
      if (p.startsWith("/api/")) return await handleApi(request, env, ctx, url);
      if (m === "GET" && p.startsWith("/assets/")) return asset(p.slice("/assets".length));
      return new Response("not found", { status: 404, headers: SEC });
    } catch (e) {
      await store.log(env.DB, "ERROR", "http", `${m} ${p}: ${e.message}`).catch(() => {});
      return json({ ok: false, error: "internal error" }, 500);
    }
  },
  async scheduled(event, env) {
    try {
      if (new Date(event.scheduledTime).getUTCMinutes() === 7) await ensureWebhook(env).catch((e) => store.log(env.DB, "WARN", "telegram", `webhook check: ${e.message}`));
      await tick(env, { notify: (k, s) => deliver(env, k, s) });
      const councilRun = await runCouncilCycle(env, Date.now()).catch(async (e) => { await store.log(env.DB, "WARN", "ai_council", e.message); return null; });
      if (councilRun?.report) {
        const noticeState = { ...(councilRun.state || {}), last_admin_notice_by_chat: { ...(councilRun.state?.last_admin_notice_by_chat || {}) } };
        let noticeChanged = false;
        for (const chat of await adminChats(env)) {
          const notice = councilNoticeDue(noticeState, councilRun.report, Date.now(), chat);
          if (!notice.due) continue;
          try {
            await send(env, chat, formatCouncilReport(noticeState, councilRun.report), undefined, { parse_mode: "HTML" });
            noticeState.last_admin_notice_by_chat[String(chat)] = { at: new Date().toISOString(), signature: notice.signature };
            noticeChanged = true;
          } catch (e) {
            await store.log(env.DB, "WARN", "ai_council", "admin briefing " + chat + ": " + e.message);
          }
        }
        if (noticeChanged) await store.kvSet(env.DB, "ai:council:state", noticeState);
      }
      await applyBranding(env, [...adminEnv(env)]).then((r) => r && store.log(env.DB, Object.values(r).every((v) => v === "ok") ? "INFO" : "WARN", "brand", JSON.stringify(r))).catch((e) => store.log(env.DB, "WARN", "brand", e.message));
      await checkAlerts(env, (chat, html, markup) => send(env, chat, html, markup, { parse_mode: "HTML" })).catch((e) => store.log(env.DB, "WARN", "alerts", e.message));
      await maybeDailyReport(env, async (html) => { for (const id of await adminChats(env)) await send(env, id, html, undefined, { parse_mode: "HTML" }).catch((e) => store.log(env.DB, "WARN", "report", e.message)); }).catch((e) => store.log(env.DB, "WARN", "report", e.message));
      await announceUiUpgrade(env).catch((e) => store.log(env.DB, "WARN", "telegram", `ui announce: ${e.message}`));
      await syncBotCommands(env).catch((e) => store.log(env.DB, "WARN", "telegram", `command menu sync: ${e.message}`));
      await store.snapshot(env.DB).then((snap) => maybeAutoCleanup(env.DB, snap.settings, { now: event.scheduledTime }))
        .then((r) => r && store.log(env.DB, "INFO", "cleanup", `auto cleanup #${r.run_id}: ${JSON.stringify(r.actions)}`)).catch((e) => store.log(env.DB, "WARN", "cleanup", `auto cleanup: ${e.message}`));
    } catch (e) {
      await store.log(env.DB, "ERROR", "cron", e.message).catch(() => {});
      throw e;
    }
  },
};
