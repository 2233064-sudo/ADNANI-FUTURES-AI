// Signal & data cleanup with preview -> confirm -> execute -> report.
// Safety model:
//  * Signals and their events are NEVER deleted (D1 triggers forbid it). "Cleanup" of signals = soft archive
//    (hidden from regular lists, still counted by performance) or an administrative INVALIDATED state.
//  * Open signals are never archived. Closed results are never changed.
//  * Only ephemeral data (expired sessions, rate-limit windows, caches, logs past the retention policy) can be
//    deleted permanently, and only with a second confirmation ("DELETE") and a fresh preview token.
//  * Every run is recorded in af_cleanup_runs and audited in af_settings_audit. Long runs are chunked and cancellable.
import { TIMEFRAMES } from "./kucoin.js";
const TF_CASE = `CASE s.timeframe ${Object.entries(TIMEFRAMES).map(([k, m]) => `WHEN '${k}' THEN ${m * 60000}`).join(" ")} ELSE 3600000 END`;

const OPEN = "s.status IN ('ACTIVE','TP1_OPEN')";
const NOT_ARCHIVED = "NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id)";
const CLOSED_OR_ADMIN = "(s.status NOT IN ('ACTIVE','TP1_OPEN') OR s.admin_state IS NOT NULL)";
export const CHUNK = 200;
export const PREVIEW_TTL_MS = 15 * 60 * 1000;
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

/** Allowed values for selective cleanup (strict validation; never interpolated into SQL). */
const SYM = /^[A-Z0-9]{2,26}USDTM$/;
const TF = /^(1m|5m|15m|30m|1h|2h|4h|8h|12h|1d|1w)$/;
const STATUS = ["SL", "TP1_BE", "TP1_TP2", "EXPIRED", "TP1_EXPIRED", "CANCELLED", "INVALIDATED"];

export function validateParams(p = {}) {
  const out = {};
  if (p.symbol) { if (!SYM.test(p.symbol)) throw new Error("invalid symbol"); out.symbol = p.symbol; }
  if (p.timeframe) { if (!TF.test(p.timeframe)) throw new Error("invalid timeframe"); out.timeframe = p.timeframe; }
  if (p.status) { if (!STATUS.includes(p.status)) throw new Error(`status must be one of ${STATUS.join(", ")}`); out.status = p.status; }
  for (const k of ["from", "to"]) if (p[k]) { const t = Date.parse(p[k]); if (!Number.isFinite(t)) throw new Error(`invalid ${k} date`); out[k] = iso(t); }
  if (out.from && out.to && out.from > out.to) throw new Error("from must be before to");
  for (const k of ["log_retention_days", "scan_log_retention_days"]) if (p[k] !== undefined) {
    const n = Number(p[k]); if (!Number.isInteger(n) || n < 7 || n > 3650) throw new Error(`${k} must be an integer 7-3650`); out[k] = n;
  }
  return out;
}

function selectiveWhere(p) {
  const w = [CLOSED_OR_ADMIN, NOT_ARCHIVED], a = [];
  if (p.symbol) { w.push("s.symbol=?"); a.push(p.symbol); }
  if (p.timeframe) { w.push("s.timeframe=?"); a.push(p.timeframe); }
  if (p.status) { if (p.status === "CANCELLED" || p.status === "INVALIDATED") { w.push("s.admin_state=?"); a.push(p.status); } else { w.push("s.status=? AND s.admin_state IS NULL"); a.push(p.status); } }
  if (p.from) { w.push("s.created_at>=?"); a.push(p.from); }
  if (p.to) { w.push("s.created_at<=?"); a.push(p.to); }
  return [w.join(" AND "), a];
}

/**
 * Action registry. kind:
 *  archive    -> INSERT OR IGNORE into af_signal_archive (reversible display change, data kept)
 *  invalidate -> admin_state='INVALIDATED' on open signals (tracking continues)
 *  delete     -> permanent DELETE of ephemeral rows (requires second confirmation)
 */
export const ACTIONS = {
  archive_expired: { kind: "archive", fa: "پاک‌سازی سیگنال‌های منقضی از فهرست‌ها (آرشیو)", where: () => [`s.status IN ('EXPIRED','TP1_EXPIRED') AND s.admin_state IS NULL AND ${NOT_ARCHIVED}`, []] },
  archive_cancelled: { kind: "archive", fa: "پاک‌سازی سیگنال‌های لغوشده (آرشیو)", where: () => [`s.admin_state='CANCELLED' AND ${NOT_ARCHIVED}`, []] },
  archive_invalidated: { kind: "archive", fa: "پاک‌سازی سیگنال‌های نامعتبر (آرشیو)", where: () => [`s.admin_state='INVALIDATED' AND ${NOT_ARCHIVED}`, []] },
  invalidate_duplicates: {
    kind: "invalidate", fa: "علامت‌گذاری سیگنال‌های تکراری (نامعتبر)", reason: (r) => `duplicate of ${r.dup_of}: same symbol/timeframe/direction still open`,
    // keep the earliest open signal of a symbol/timeframe/direction; later open ones are duplicates
    where: () => [`${OPEN} AND s.admin_state IS NULL AND EXISTS (SELECT 1 FROM af_signals o WHERE o.symbol=s.symbol AND o.timeframe=s.timeframe AND o.direction=s.direction AND o.status IN ('ACTIVE','TP1_OPEN') AND o.admin_state IS NULL AND (o.bar_time<s.bar_time OR (o.bar_time=s.bar_time AND o.id<s.id)))`, []],
    extra: "(SELECT o.id FROM af_signals o WHERE o.symbol=s.symbol AND o.timeframe=s.timeframe AND o.direction=s.direction AND o.status IN ('ACTIVE','TP1_OPEN') AND o.admin_state IS NULL ORDER BY o.bar_time, o.id LIMIT 1) AS dup_of",
  },
  invalidate_stale: {
    kind: "invalidate", fa: "غیرفعال: سیگنال باز تا TP یا SL فعال می‌ماند", reason: () => "automatic stale invalidation disabled: open signals remain active until TP or SL; data gaps postpone tracking",
    // Time alone must never invalidate an entered trade. Missing market data is logged and tracking is retried.
    whereNow: () => ["0=1", []],
  },
  archive_closed: { kind: "archive", fa: "آرشیو گروهی سیگنال‌های بسته‌شده", where: () => [`s.status NOT IN ('ACTIVE','TP1_OPEN') AND ${NOT_ARCHIVED}`, []] },
  archive_selective: { kind: "archive", fa: "آرشیو انتخابی (نماد / تایم‌فریم / وضعیت / بازه زمانی)", where: (p) => selectiveWhere(p) },
  purge_cache: {
    kind: "delete", fa: "پاک‌سازی داده‌های موقت و Cache (حذف دائمی)",
    targets: (p, now) => [
      ["af_sessions", "expires_at < ?", [now]],
      ["af_rate", "window_start < ?", [now - DAY]],
      ["af_kv", "key LIKE 'cache:%'", []],
      ["af_oi_snapshots", "ts < ?", [now - 8 * DAY]],
    ],
  },
  purge_logs: {
    kind: "delete", fa: "پاک‌سازی لاگ‌های قدیمی طبق سیاست نگهداری (حذف دائمی)",
    targets: (p, now) => [
      ["af_logs", "created_at < ?", [iso(now - (p.log_retention_days || 30) * DAY)]],
      ["af_scan_log", "id IN (SELECT id FROM af_scan_log WHERE id NOT IN (SELECT id FROM af_scan_log ORDER BY id DESC LIMIT 500)) AND bar_time < ?", [now - (p.scan_log_retention_days || 60) * DAY]],
      ["af_shadow_log", "created_at < ?", [iso(now - (p.scan_log_retention_days || 60) * DAY)]],
    ],
  },
};
export const ACTION_IDS = Object.keys(ACTIONS);
const needsHardConfirm = (actions) => actions.some((a) => ACTIONS[a].kind === "delete");

async function signalIds(db, act, p, now, limit = 100000) {
  const [w, a] = act.whereNow ? act.whereNow(now) : act.where(p);
  const cols = act.extra ? `s.id, ${act.extra}` : "s.id";
  return (await db.prepare(`SELECT ${cols} FROM af_signals s WHERE ${w} ORDER BY s.created_at LIMIT ?`).bind(...a, limit).all()).results;
}

async function count(db, id, p, now) {
  const act = ACTIONS[id];
  if (act.kind === "delete") {
    const parts = [];
    for (const [t, w, a] of act.targets(p, now)) parts.push({ table: t, rows: Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${w}`).bind(...a).first())?.n || 0) });
    return { id, kind: act.kind, label: act.fa, count: parts.reduce((x, y) => x + y.rows, 0), tables: parts, permanent: true };
  }
  const rows = await signalIds(db, act, p, now);
  return { id, kind: act.kind, label: act.fa, count: rows.length, sample: rows.slice(0, 10).map((r) => r.id), permanent: false };
}

async function sha256(s) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""); }

function parseActions(actions) {
  const list = [...new Set((Array.isArray(actions) ? actions : [actions]).map(String))];
  if (!list.length) throw new Error("select at least one action");
  for (const a of list) if (!ACTIONS[a]) throw new Error(`unknown action ${a}`);
  return list;
}

/** Step 1: dry-run counts. Nothing is modified. Returns a one-time confirmation token bound to this preview. */
export async function preview(db, actions, params, actor, { now = Date.now() } = {}) {
  const list = parseActions(actions), p = validateParams(params);
  const items = [];
  for (const a of list) items.push(await count(db, a, p, now));
  const nonce = crypto.randomUUID();
  const token = await sha256(`${nonce}|${JSON.stringify(list)}|${JSON.stringify(p)}|${String(actor)}`);
  const r = await db.prepare("INSERT INTO af_cleanup_runs(actions,params,preview,status,confirm_hash,hard_delete,actor) VALUES (?,?,?,'PREVIEW',?,?,?)")
    .bind(JSON.stringify(list), JSON.stringify(p), JSON.stringify({ at: now, items }), await sha256(token), needsHardConfirm(list) ? 1 : 0, String(actor)).run();
  return { run_id: r.meta.last_row_id, token, items, total: items.reduce((x, y) => x + y.count, 0), requires_delete_confirmation: needsHardConfirm(list), expires_in_s: PREVIEW_TTL_MS / 1000 };
}

const cancelKey = (id) => `cleanup:cancel:${id}`;
export async function requestCancel(db, runId) {
  await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?, 'true', strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value='true'").bind(cancelKey(Number(runId))).run();
  return true;
}
async function cancelled(db, runId) { return !!(await db.prepare("SELECT 1 AS x FROM af_kv WHERE key=? AND value='true'").bind(cancelKey(runId)).first()); }

/** Step 2: execute a previewed run. Requires the preview token, and "DELETE" when anything is permanently deleted. */
export async function execute(db, runId, token, actor, { confirmText = "", now = Date.now(), auto = false } = {}) {
  const run = await db.prepare("SELECT * FROM af_cleanup_runs WHERE id=?").bind(Number(runId)).first();
  if (!run) throw new Error("cleanup run not found");
  if (run.status !== "PREVIEW") throw new Error(`run is ${run.status}; create a new preview`);
  if (!auto && String(run.actor) !== String(actor)) throw new Error("only the admin who created the preview can execute it");
  if (!auto && (await sha256(String(token || ""))) !== run.confirm_hash) throw new Error("invalid confirmation token");
  const pv = JSON.parse(run.preview || "{}");
  if (!auto && now - Number(pv.at || 0) > PREVIEW_TTL_MS) { await db.prepare("UPDATE af_cleanup_runs SET status='EXPIRED',finished_at=? WHERE id=?").bind(iso(now), run.id).run(); throw new Error("preview expired; create a new preview"); }
  if (run.hard_delete && !auto && confirmText !== "DELETE") throw new Error("permanent deletion requires the second confirmation text DELETE");
  // claim the run atomically: a double click cannot execute twice
  const claim = await db.prepare("UPDATE af_cleanup_runs SET status='RUNNING' WHERE id=? AND status='PREVIEW'").bind(run.id).run();
  if (!Number(claim.meta?.changes || 0)) throw new Error("run already started");
  const list = JSON.parse(run.actions), p = JSON.parse(run.params);
  const result = { started_at: iso(now), actions: {}, cancelled: false };
  try {
    for (const id of list) {
      const act = ACTIONS[id]; let done = 0;
      if (act.kind === "delete") {
        const tables = {};
        for (const [t, w, a] of act.targets(p, now)) { const r = await db.prepare(`DELETE FROM ${t} WHERE ${w}`).bind(...a).run(); tables[t] = Number(r.meta?.changes || 0); done += tables[t]; }
        result.actions[id] = { affected: done, tables, permanent: true };
      } else {
        const rows = await signalIds(db, act, p, now);
        for (let i = 0; i < rows.length; i += CHUNK) {
          if (await cancelled(db, run.id)) { result.cancelled = true; break; }
          const chunk = rows.slice(i, i + CHUNK);
          const stmts = chunk.map((r) => act.kind === "archive"
            ? db.prepare("INSERT OR IGNORE INTO af_signal_archive(signal_id,archived_by) SELECT id,? FROM af_signals WHERE id=? AND (status NOT IN ('ACTIVE','TP1_OPEN') OR admin_state IS NOT NULL)").bind(`cleanup:${run.id}:${actor}`, r.id)
            : db.prepare("UPDATE af_signals SET admin_state='INVALIDATED',admin_reason=?,admin_at=?,admin_by=? WHERE id=? AND admin_state IS NULL AND status IN ('ACTIVE','TP1_OPEN')").bind(act.reason(r), iso(now), `cleanup:${run.id}:${actor}`, r.id));
          if (act.kind === "invalidate") for (const r of chunk) stmts.push(db.prepare("INSERT OR IGNORE INTO af_signal_events(signal_id,event,details,event_uid,price,reason,actor) VALUES (?,'INVALIDATED',?,?,NULL,?,?)").bind(r.id, JSON.stringify({ cleanup_run: run.id }), `${r.id}:INVALIDATED`, act.reason(r), `cleanup:${run.id}:${actor}`));
          const res = await db.batch(stmts);
          done += res.slice(0, chunk.length).reduce((x, y) => x + Number(y.meta?.changes || 0), 0);
        }
        result.actions[id] = { affected: done, permanent: false };
      }
      if (result.cancelled) break;
    }
    result.finished_at = iso(Date.now());
    const status = result.cancelled ? "CANCELLED" : "DONE";
    await db.batch([
      db.prepare("UPDATE af_cleanup_runs SET status=?,result=?,finished_at=? WHERE id=?").bind(status, JSON.stringify(result), result.finished_at, run.id),
      db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('cleanup',?,?,?,?)").bind(`run:${run.id}`, run.actions, JSON.stringify(result), String(actor)),
      db.prepare("DELETE FROM af_kv WHERE key=?").bind(cancelKey(run.id)),
    ]);
    return { run_id: run.id, status, ...result };
  } catch (e) {
    await db.prepare("UPDATE af_cleanup_runs SET status='FAILED',result=?,finished_at=? WHERE id=?").bind(JSON.stringify({ ...result, error: e.message }), iso(Date.now()), run.id).run();
    throw e;
  }
}

export async function runs(db, limit = 30) {
  return (await db.prepare("SELECT id,actions,params,preview,result,status,hard_delete,actor,created_at,finished_at FROM af_cleanup_runs ORDER BY id DESC LIMIT ?").bind(limit).all()).results
    .map((r) => ({ ...r, actions: JSON.parse(r.actions), params: JSON.parse(r.params), preview: r.preview ? JSON.parse(r.preview) : null, result: r.result ? JSON.parse(r.result) : null }));
}

/** Scheduled cleanup (opt-in via settings.auto_cleanup). Runs at most once per UTC day, at 03:xx. */
export async function maybeAutoCleanup(db, settings, { now = Date.now() } = {}) {
  if (!settings.auto_cleanup) return null;
  if (new Date(now).getUTCHours() !== 3) return null;
  const day = iso(now).slice(0, 10);
  const last = await db.prepare("SELECT value FROM af_kv WHERE key='cleanup:auto:last'").first();
  if (last && last.value === JSON.stringify(day)) return null;
  await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES ('cleanup:auto:last',?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(JSON.stringify(day)).run();
  const acts = (settings.auto_cleanup_actions || []).filter((a) => ACTIONS[a] && a !== "archive_selective");
  if (!acts.length) return null;
  const pv = await preview(db, acts, { log_retention_days: settings.log_retention_days, scan_log_retention_days: settings.scan_log_retention_days }, "auto-cleanup", { now });
  return execute(db, pv.run_id, null, "auto-cleanup", { now, auto: true });
}
