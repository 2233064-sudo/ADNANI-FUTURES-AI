// Dashboard JSON API (admin session + CSRF required). Read-mostly; never trades.
import { REGISTRY, fullSchema, OK } from "./filters.js";
import { GLOBAL_SCHEMA } from "./settings.js";
import * as store from "./store.js";
import { session, safeEqual } from "./auth.js";
import { isAdmin, adminEnv, tg, send } from "./telegram.js";
import { activeSignals, getSignal, portfolio, pairs, rowOut, scanAll } from "./service.js";
import { metrics } from "./metrics.js";
import { KuCoin, TIMEFRAMES, tfMs, BASE_URL } from "./kucoin.js";
import { deliver } from "./telegram.js";
import { principal, has } from "./groups.js";
import { handleExt, legacyPermission } from "./api_ext.js";

const J = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const bad = (msg, status = 400) => J({ ok: false, error: msg }, status);
const SYM = /^[A-Z0-9]{2,26}USDTM$/;
const LEGACY_TABLES = ["admin_audit_log", "admin_broadcasts", "bot_admins", "bot_users", "broadcast_deliveries", "latest_watchlist", "membership_requests", "scan_cursor", "scan_items", "scan_locks", "scan_runs", "signal_events", "signal_shadow_observations", "signal_shadow_outcomes", "subscription_plans", "telegram_ui_state", "user_subscriptions"];
const AF_TABLES = ["af_settings", "af_filter_settings", "af_settings_audit", "af_signals", "af_signal_archive", "af_signal_events", "af_scan_log", "af_pair_state", "af_oi_snapshots", "af_backtest_runs", "af_alerts", "af_logs", "af_kv", "af_sessions", "af_groups", "af_group_settings_history", "af_group_members", "af_user_roles", "af_delivery_log", "af_cleanup_runs", "af_config_versions", "af_shadow_log", "af_rate", "af_engine_shadow", "af_engine_reports"];

/** Regular dashboard lists hide soft-archived closed signals; performance queries intentionally do not. */
export function archivedAwareSignalsSql(status = "all") {
  const where = status === "closed" ? "s.result_r IS NOT NULL AND " : "";
  const order = status === "closed" ? "s.closed_at DESC" : "s.created_at DESC";
  return `SELECT s.* FROM af_signals s WHERE ${where}NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id) ORDER BY ${order}`;
}

async function body(request) {
  const t = await request.text();
  if (t.length > 2_000_000) throw new Error("payload too large");
  try { return JSON.parse(t || "{}"); } catch { throw new Error("invalid JSON"); }
}

const proxyOut = (r) => { const h = { "content-type": "application/json", "cache-control": "no-store" }; for (const k of ["gw-ratelimit-reset", "gw-ratelimit-remaining", "retry-after"]) { const v = r.headers.get(k); if (v) h["x-" + k] = v; } return new Response(r.body, { status: r.status, headers: h }); };
export async function handleApi(request, env, ctx, url) {
  const db = env.DB, path = url.pathname.slice("/api/".length), method = request.method;
  const sess = await session(env, request);
  if (!sess) return bad("not logged in", 401);
  const pr = await principal(db, sess.uid, adminEnv(env));
  if (!pr) return bad("no role assigned", 403);
  if (method !== "GET") {
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return bad("bad origin", 403);
    if (!safeEqual(request.headers.get("x-csrf-token"), sess.csrf)) return bad("CSRF token missing or invalid", 403);
  }
  const proxy = path.startsWith("market/");
  if (!(await store.rateLimit(db, `api:${sess.hash}:${proxy ? "p" : "a"}`, proxy ? 240 : 180, 60000))) return bad("rate limit exceeded", 429);
  const actor = `web:${sess.uid}`;
  try {
    // ---------------------------------------------------------------- role-scoped extension endpoints
    let cached;
    const ext = await handleExt({ db, env, url, path, method, pr, actor, envAdmins: adminEnv(env), readBody: async () => (cached ??= await body(request)) });
    if (ext) return ext;
    // pre-existing endpoints: server-side permission per path/method
    const perm = legacyPermission(path, method);
    if (!has(pr.role, perm)) return bad(`forbidden: ${pr.role} lacks ${perm}`, 403);
    // ---------------------------------------------------------------- session
    if (path === "session") return J({ ok: true, uid: sess.uid, csrf: sess.csrf, role: pr.role });
    // ---------------------------------------------------------------- overview / health
    if (path === "overview") {
      const snap = await store.snapshot(db);
      const hb = await store.kvGet(db, "heartbeat:cron");
      const pf = await portfolio(db);
      const st = (await db.prepare("SELECT * FROM af_pair_state").all()).results;
      const counts = await db.prepare("SELECT (SELECT COUNT(*) FROM af_signals) AS signals, (SELECT COUNT(*) FROM af_signals WHERE status IN ('ACTIVE','TP1_OPEN')) AS active, (SELECT COUNT(*) FROM af_scan_log) AS scans, (SELECT COUNT(*) FROM af_logs WHERE level='ERROR') AS errors").first();
      const last = (await db.prepare(archivedAwareSignalsSql("all") + " LIMIT 5").all()).results.map(rowOut);
      return J({ ok: true, settings: snap.settings, enabled_filters: Object.values(snap.filters).filter((f) => f.enabled).length, total_filters: Object.keys(REGISTRY).length, heartbeat: hb, portfolio: pf, pairs: pairs(snap.settings).map(([s, t]) => ({ symbol: s, timeframe: t, ...(st.find((x) => x.symbol === s && x.timeframe === t) || {}) })), counts, last_signals: last });
    }
    if (path === "scanner") {
      const s = (await store.snapshot(db)).settings, out = [];
      for (const [sym, tf] of pairs(s)) {
        const r = await db.prepare("SELECT * FROM af_scan_log WHERE symbol=? AND timeframe=? ORDER BY id DESC LIMIT 1").bind(sym, tf).first();
        out.push({ symbol: sym, timeframe: tf, scan: r ? { ...r, details: JSON.parse(r.details) } : null });
      }
      const recent = (await db.prepare("SELECT id,symbol,timeframe,bar_time,decision,score,elapsed_ms,created_at FROM af_scan_log ORDER BY id DESC LIMIT 50").all()).results;
      return J({ ok: true, pairs: out, recent, names: Object.fromEntries(Object.entries(REGISTRY).map(([k, v]) => [k, v.name])) });
    }
    if (path === "scan-now" && method === "POST") {
      ctx.waitUntil(scanAll(env, { notify: (k, s) => deliver(env, k, s), source: actor }).catch((e) => store.log(db, "ERROR", "scan", e.message)));
      return J({ ok: true, message: "scan started" });
    }
    // ---------------------------------------------------------------- signals
    if (path === "signals") {
      const st = url.searchParams.get("status") || "all", lim = Math.min(200, Number(url.searchParams.get("limit")) || 50), off = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const rows = st === "active" ? await activeSignals(db)
        : (await db.prepare(archivedAwareSignalsSql(st === "closed" ? "closed" : "all") + " LIMIT ? OFFSET ?").bind(lim, off).all()).results.map(rowOut);
      return J({ ok: true, signals: rows });
    }
    if (path.startsWith("signal/")) {
      const s = await getSignal(db, decodeURIComponent(path.slice(7)));
      if (!s) return bad("not found", 404);
      const ev = (await db.prepare("SELECT * FROM af_signal_events WHERE signal_id=? ORDER BY id").bind(s.id).all()).results;
      return J({ ok: true, signal: s, events: ev });
    }
    // ---------------------------------------------------------------- filters / settings
    if (path === "filters" && method === "GET") {
      const f = (await store.snapshot(db)).filters;
      const last = await db.prepare("SELECT symbol,timeframe,bar_time,details FROM af_scan_log ORDER BY id DESC LIMIT 1").first();
      const lr = last ? Object.fromEntries(JSON.parse(last.details).results.map((r) => [r.id, r])) : {};
      return J({ ok: true, last_eval: last ? { symbol: last.symbol, timeframe: last.timeframe, bar_time: last.bar_time } : null, filters: Object.entries(REGISTRY).map(([id, sp]) => ({ id, name: sp.name, name_fa: sp.nameFa, category: sp.category, directional: sp.directional, description: sp.description, schema: fullSchema(sp), state: f[id], last: lr[id] || null })) });
    }
    let m;
    if ((m = path.match(/^filters\/([a-z_]+)$/)) && method === "POST") {
      const b = await body(request);
      const r = await store.setFilter(db, m[1], { enabled: b.enabled, params: b.params }, actor, b.version ?? null, b.reason);
      return J({ ok: true, state: r });
    }
    if ((m = path.match(/^filters\/([a-z_]+)\/reset$/)) && method === "POST") return J({ ok: true, state: await store.resetFilter(db, m[1], actor) });
    if (path === "settings" && method === "GET") return J({ ok: true, schema: GLOBAL_SCHEMA, values: (await store.snapshot(db)).settings });
    if (path === "settings" && method === "POST") { const b = await body(request); return J({ ok: true, key: b.key, value: await store.setSetting(db, String(b.key), b.value, actor, b.reason) }); }
    if (path === "reset-all" && method === "POST") { await store.resetAll(db, actor); return J({ ok: true }); }
    if (path === "audit") return J({ ok: true, audit: await store.audit(db, 200) });
    // ---------------------------------------------------------------- performance / backtests
    if (path === "performance") {
      const fw = (await db.prepare("SELECT id,symbol,timeframe,direction,quality,result_r,closed_at,status FROM af_signals WHERE result_r IS NOT NULL ORDER BY closed_at").all()).results;
      const by = {};
      for (const t of fw) (by[`${t.symbol} ${t.timeframe}`] ||= []).push(t);
      const runs = (await db.prepare("SELECT id,kind,symbol,timeframe,start_ms,end_ms,bars,metrics,extra,engine,created_by,created_at FROM af_backtest_runs ORDER BY id DESC LIMIT 50").all()).results.map((r) => ({ ...r, metrics: JSON.parse(r.metrics), extra: JSON.parse(r.extra || "{}") }));
      let eq = 0; const curve = fw.map((t) => [t.closed_at, (eq += t.result_r)]);
      return J({ ok: true, forward: metrics(fw), forward_by_pair: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, metrics(v)])), equity_curve: curve, runs });
    }
    if ((m = path.match(/^backtests\/(\d+)$/))) {
      const r = await db.prepare("SELECT * FROM af_backtest_runs WHERE id=?").bind(Number(m[1])).first();
      return r ? J({ ok: true, run: { ...r, metrics: JSON.parse(r.metrics), trades: JSON.parse(r.trades), extra: JSON.parse(r.extra || "{}"), settings: JSON.parse(r.settings || "{}") } }) : bad("not found", 404);
    }
    if (path === "backtests" && method === "POST") {
      const b = await body(request);
      if (!["backtest", "walkforward"].includes(b.kind) || !SYM.test(b.symbol || "") || !(b.timeframe in TIMEFRAMES)) return bad("invalid run descriptor");
      if (!Array.isArray(b.trades) || b.trades.length > 5000) return bad("invalid trades");
      const trades = b.trades.map((t) => ({ entry_ts: Number(t.entry_ts), exit_ts: Number(t.exit_ts), direction: t.direction === "LONG" ? "LONG" : "SHORT", entry: Number(t.entry), stop_loss: Number(t.stop_loss), tp1: Number(t.tp1), tp2: Number(t.tp2), status: String(t.status).slice(0, 20), result_r: Number(t.result_r), bars: Number(t.bars), score: Number(t.score), quality: String(t.quality).slice(0, 2), oos: !!t.oos, fold: t.fold ?? null }));
      if (trades.some((t) => !Number.isFinite(t.result_r))) return bad("non-finite result");
      const s = (b.settings && typeof b.settings === "object") ? b.settings : {};
      // metrics are recomputed on the server from the trade list so they cannot disagree with it
      const mm = metrics(trades, Number(s.account_equity) || 10000, Math.min(1, Number(s.risk_pct) || 1), (365 * 24 * 3600000) / tfMs(b.timeframe), Number(b.bars) || null);
      const extra = { flags: (b.overfitting?.flags || []).map(String).slice(0, 10), mean_is_expectancy: b.overfitting?.mean_is_expectancy ?? null, mean_oos_expectancy: b.overfitting?.mean_oos_expectancy ?? null, folds: Array.isArray(b.folds) ? b.folds.slice(0, 20) : null, gaps: Number(b.gaps) || 0, candles: Number(b.candles) || null, warning: "Historical simulation - not live performance" };
      const r = await db.prepare("INSERT INTO af_backtest_runs(kind,symbol,timeframe,start_ms,end_ms,bars,settings,metrics,trades,extra,engine,data_sha256,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id")
        .bind(b.kind, b.symbol, b.timeframe, Number(b.start_ms) || null, Number(b.end_ms) || null, Number(b.bars) || null, JSON.stringify(b.settings || {}), JSON.stringify(mm), JSON.stringify(trades), JSON.stringify(extra), "adnani-js-2.0 (admin browser, KuCoin public data)", String(b.data_sha256 || "").slice(0, 64), actor).first();
      await store.log(db, "INFO", "backtest", `${actor} stored ${b.kind} ${b.symbol} ${b.timeframe}: ${mm.total_trades} trades, net ${mm.net_r}R`);
      return J({ ok: true, id: r.id, metrics: mm });
    }
    // ---------------------------------------------------------------- market data proxy (public KuCoin endpoints, read-only)
    if (path === "market/klines") {
      const sym = url.searchParams.get("symbol"), tf = url.searchParams.get("tf"), from = Number(url.searchParams.get("from")), to = Number(url.searchParams.get("to"));
      if (!SYM.test(sym || "") || !(tf in TIMEFRAMES) || !Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 200 * tfMs(tf)) return bad("invalid kline query");
      const r = await fetch(`${BASE_URL}/api/v1/kline/query?symbol=${sym}&granularity=${TIMEFRAMES[tf]}&from=${from}&to=${to}`);
      return proxyOut(r);
    }
    if (path === "market/funding") {
      const sym = url.searchParams.get("symbol"), from = Number(url.searchParams.get("from")), to = Number(url.searchParams.get("to"));
      if (!SYM.test(sym || "") || !Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 31 * 86400000) return bad("invalid funding query");
      const r = await fetch(`${BASE_URL}/api/v1/contract/funding-rates?symbol=${sym}&from=${from}&to=${to}`);
      return proxyOut(r);
    }
    // ---------------------------------------------------------------- telegram / users
    if (path === "telegram") {
      let me = null, wh = null, err = null;
      try { [me, wh] = await Promise.all([tg(env, "getMe", {}), tg(env, "getWebhookInfo", {})]); } catch (e) { err = e.message; }
      const subs = await db.prepare("SELECT COUNT(DISTINCT s.telegram_user_id) AS n FROM user_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.status='ACTIVE' AND s.expires_at>? AND p.features_json LIKE '%signals%'").bind(new Date().toISOString()).first();
      const s = (await store.snapshot(db)).settings;
      return J({ ok: true, bot: me ? { username: me.username, name: me.first_name } : null, webhook: wh ? { configured: String(wh.url || "").endsWith("/telegram"), pending: wh.pending_update_count, last_error: wh.last_error_message || null, last_error_at: wh.last_error_date || null, allowed_updates: wh.allowed_updates } : null, error: err, signal_subscribers: subs.n, notify_subscribers: s.notify_subscribers, admins: (await db.prepare("SELECT telegram_user_id,claimed_at FROM bot_admins").all()).results, env_admins: [...adminEnv(env)] });
    }
    if (path === "telegram/test" && method === "POST") { await send(env, sess.uid, "✅ پیام آزمایشی داشبورد ADNANI FUTURES AI / dashboard test message"); return J({ ok: true }); }
    if (path === "users") {
      const users = (await db.prepare("SELECT u.telegram_user_id,u.username,u.first_name,u.status,u.joined_at,(SELECT p.title FROM user_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.telegram_user_id=u.telegram_user_id AND s.status='ACTIVE' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1) AS plan,(SELECT s.expires_at FROM user_subscriptions s WHERE s.telegram_user_id=u.telegram_user_id AND s.status='ACTIVE' ORDER BY s.expires_at DESC LIMIT 1) AS expires_at,(SELECT 1 FROM bot_admins a WHERE a.telegram_user_id=u.telegram_user_id) AS is_admin FROM bot_users u ORDER BY u.joined_at DESC LIMIT 500").bind(new Date().toISOString()).all()).results;
      const plans = (await db.prepare("SELECT id,title,features_json,is_active FROM subscription_plans ORDER BY id").all()).results;
      const reqs = (await db.prepare("SELECT COUNT(*) AS n FROM membership_requests WHERE status='PENDING'").first().catch(() => ({ n: null })));
      return J({ ok: true, users, plans, pending_requests: reqs?.n ?? null, env_admins: [...adminEnv(env)] });
    }
    if (path === "users/admin" && method === "POST") {
      const b = await body(request), id = String(b.id || "");
      if (!/^\d{3,15}$/.test(id)) return bad("invalid Telegram id");
      if (b.action === "add") await db.prepare("INSERT OR IGNORE INTO bot_admins (telegram_user_id,chat_id,claimed_at) VALUES (?,?,?)").bind(id, id, new Date().toISOString()).run();
      else if (b.action === "remove") { if (adminEnv(env).has(id) || id === sess.uid) return bad("this admin cannot be removed here"); await db.prepare("DELETE FROM bot_admins WHERE telegram_user_id=?").bind(id).run(); }
      else return bad("invalid action");
      await db.prepare("INSERT INTO af_settings_audit(kind,target,new_value,actor) VALUES ('admin',?,?,?)").bind(id, b.action, actor).run();
      return J({ ok: true });
    }
    // ---------------------------------------------------------------- logs / db / api / health
    if (path === "logs") {
      const lv = url.searchParams.get("level");
      const rows = lv ? (await db.prepare("SELECT * FROM af_logs WHERE level=? ORDER BY id DESC LIMIT 300").bind(lv).all()).results : (await db.prepare("SELECT * FROM af_logs ORDER BY id DESC LIMIT 300").all()).results;
      return J({ ok: true, logs: rows });
    }
    if (path === "database") {
      const t0 = Date.now(), counts = {};
      for (const t of [...AF_TABLES, ...LEGACY_TABLES]) { try { counts[t] = (await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n; } catch { counts[t] = null; } }
      return J({ ok: true, engine: "Cloudflare D1 (SQLite)", latency_ms: Date.now() - t0, tables: counts, af_tables: AF_TABLES, legacy_tables: LEGACY_TABLES });
    }
    if (path === "api-status") {
      const kc = new KuCoin(), res = {};
      let t = Date.now();
      try { const st = await kc.serverTime(); res.kucoin = { ok: true, latency_ms: Date.now() - t, clock_skew_ms: Number(st) - Date.now() }; } catch (e) { res.kucoin = { ok: false, error: e.message }; }
      t = Date.now();
      try { await tg(env, "getMe", {}); res.telegram = { ok: true, latency_ms: Date.now() - t }; } catch (e) { res.telegram = { ok: false, error: e.message }; }
      t = Date.now(); await db.prepare("SELECT 1").first(); res.d1 = { ok: true, latency_ms: Date.now() - t };
      res.endpoints = ["GET /api/v1/timestamp", "GET /api/v1/contracts/{symbol}", "GET /api/v1/kline/query", "GET /api/v1/trade/history", "GET /api/v1/funding-rate/{symbol}/current", "GET /api/v1/contract/funding-rates"];
      res.note = "Public KuCoin Futures market-data endpoints only. No API key, no trading or withdrawal permission is used.";
      return J({ ok: true, ...res });
    }
    if (path === "health") {
      const hb = await store.kvGet(db, "heartbeat:cron");
      const errs = (await db.prepare("SELECT COUNT(*) AS n FROM af_logs WHERE level='ERROR' AND created_at>?").bind(new Date(Date.now() - 86400000).toISOString()).first()).n;
      const st = (await db.prepare("SELECT * FROM af_pair_state").all()).results;
      const lastScans = (await db.prepare("SELECT AVG(elapsed_ms) AS avg_ms, MAX(elapsed_ms) AS max_ms, COUNT(*) AS n FROM (SELECT elapsed_ms FROM af_scan_log ORDER BY id DESC LIMIT 100)").first());
      const age = hb ? Date.now() - hb.at : null;
      return J({ ok: true, cron: { last_at: hb?.at || null, age_s: age === null ? null : Math.round(age / 1000), healthy: age !== null && age < 180000, last: hb }, errors_24h: errs, pair_errors: st.filter((x) => x.last_error), engine_cpu_ms: lastScans, plan: "Cloudflare Workers Free (10 ms CPU per invocation, 50 subrequests, cron every minute)" });
    }
  } catch (e) {
    if (e instanceof store.ConflictError) return bad(e.message, 409);
    return bad(e.message, /invalid|unknown|must be|at least|at most|allowed|payload|JSON/.test(e.message) ? 400 : 500);
  }
  return bad("not found", 404);
}
export { OK };
