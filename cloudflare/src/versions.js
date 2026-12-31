// Configuration versions (global settings + all filter settings) with compare, atomic restore and Shadow mode.
// A SHADOW version is evaluated by the cron on the same closed candles as the live configuration and its decisions are
// written to af_shadow_log only: it never issues, stores or delivers a signal.
import { snapshot, kvGet } from "./store.js";
import { DEFAULT_MTF_FILTERS, normalizeMtfFilters, validateMtfFilters } from "./mtf_strategy.js";
import { REGISTRY, validateParams, defaults as filterDefaults } from "./filters.js";
import { GLOBAL_SCHEMA, validateSetting } from "./settings.js";

export class VersionError extends Error {}
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Canonical, comparable form of a live snapshot (drops bookkeeping such as filter version / updated_by). */
export function canonical(snap, mtfFilters = snap.mtf_filters || DEFAULT_MTF_FILTERS) {
  const filters = {};
  for (const fid of Object.keys(REGISTRY).sort()) { const f = snap.filters[fid] || {}; filters[fid] = { enabled: !!f.enabled, params: f.params || {} }; }
  const settings = {};
  for (const k of Object.keys(GLOBAL_SCHEMA).sort()) settings[k] = snap.settings[k];
  return { settings, filters, mtf_filters: normalizeMtfFilters(mtfFilters) };
}

export async function currentSnapshot(db) {
  const snap = await snapshot(db);
  const mtfFilters = await kvGet(db, "mtf:filters", DEFAULT_MTF_FILTERS);
  return canonical(snap, normalizeMtfFilters(mtfFilters || DEFAULT_MTF_FILTERS));
}

export function defaultsSnapshot() {
  const settings = {}, filters = {};
  for (const [k, s] of Object.entries(GLOBAL_SCHEMA)) settings[k] = s.default;
  for (const [fid, sp] of Object.entries(REGISTRY)) filters[fid] = { enabled: sp.defaultEnabled, params: filterDefaults(sp) };
  return canonical({ settings, filters }, DEFAULT_MTF_FILTERS);
}

/** Flat list of differences {path, a, b}. */
export function diff(a, b) {
  const out = [];
  const walk = (x, y, p) => {
    const ox = x !== null && typeof x === "object" && !Array.isArray(x), oy = y !== null && typeof y === "object" && !Array.isArray(y);
    if (ox && oy) { for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) walk(x[k], y[k], p ? `${p}.${k}` : k); return; }
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push({ path: p, a: x === undefined ? null : x, b: y === undefined ? null : y });
  };
  walk(a, b, "");
  return out;
}

/** Validate a stored snapshot against the current schema before it may be restored or shadow-tested. */
export function validateSnapshot(snap) {
  if (!snap || typeof snap !== "object" || !snap.settings || !snap.filters) throw new VersionError("malformed snapshot");
  const settings = {};
  for (const [k, s] of Object.entries(GLOBAL_SCHEMA)) settings[k] = k in snap.settings ? validateSetting(k, snap.settings[k], { ...snap.settings }) : s.default;
  const filters = {};
  for (const [fid, sp] of Object.entries(REGISTRY)) {
    const f = snap.filters[fid] || { enabled: sp.defaultEnabled, params: filterDefaults(sp) };
    filters[fid] = { enabled: !!f.enabled, params: validateParams(sp, { ...filterDefaults(sp), ...(f.params || {}) }, false) };
  }
  const out = { settings, filters };
  if (Object.hasOwn(snap, "mtf_filters")) out.mtf_filters = validateMtfFilters(snap.mtf_filters);
  return out;
}

export async function save(db, { label, note = "", source = "manual", actor, snap = null }) {
  const l = String(label || "").trim();
  if (l.length < 1 || l.length > 80) throw new VersionError("label must be 1-80 characters");
  const body = snap ? validateSnapshot(snap) : await currentSnapshot(db);
  const r = await db.batch([
    db.prepare("INSERT INTO af_config_versions(label,snapshot,source,note,actor) VALUES (?,?,?,?,?)").bind(l, JSON.stringify(body), source, String(note).slice(0, 500), String(actor)),
    db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('config_version','save',NULL,?,?)").bind(JSON.stringify({ label: l, source }), String(actor)),
  ]);
  return r[0].meta.last_row_id;
}

export async function list(db) {
  return (await db.prepare("SELECT id,label,source,status,note,actor,created_at FROM af_config_versions ORDER BY id DESC LIMIT 100").all()).results;
}
export async function get(db, id) {
  const r = await db.prepare("SELECT * FROM af_config_versions WHERE id=?").bind(Number(id)).first();
  if (!r) throw new VersionError("version not found");
  return { ...r, snapshot: parse(r.snapshot) };
}

/** Compare two versions, or a version with the live configuration (b = "live"). */
export async function compare(db, a, b = "live") {
  const A = a === "live" ? await currentSnapshot(db) : (a === "defaults" ? defaultsSnapshot() : (await get(db, a)).snapshot);
  const B = b === "live" ? await currentSnapshot(db) : (b === "defaults" ? defaultsSnapshot() : (await get(db, b)).snapshot);
  return diff(A, B);
}

/**
 * Restore a version atomically: the current configuration is first saved as an 'auto-before-restore' version (rollback
 * point), then every setting and filter is written in ONE D1 batch, so a scan never sees a half-restored configuration.
 */
export async function restore(db, id, actor, { target = null } = {}) {
  const body = target ? validateSnapshot(target) : validateSnapshot((await get(db, id)).snapshot);
  const live = await currentSnapshot(db);
  if (!Object.hasOwn(body, "mtf_filters")) body.mtf_filters = live.mtf_filters;
  const changes = diff(live, body);
  if (!changes.length) return { changed: 0, rollback_version: null };
  const rollback = await save(db, { label: `before restore of ${id === "defaults" ? "defaults" : "v" + id}`, source: "auto-before-restore", actor, snap: live });
  const stmts = [];
  for (const [k, v] of Object.entries(body.settings))
    stmts.push(db.prepare("INSERT INTO af_settings(key,value,updated_at,updated_by) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by").bind(k, JSON.stringify(v), String(actor)));
  for (const [fid, f] of Object.entries(body.filters))
    stmts.push(db.prepare("UPDATE af_filter_settings SET enabled=?,params=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by=? WHERE filter_id=?").bind(f.enabled ? 1 : 0, JSON.stringify(f.params), String(actor), fid));
  if (Object.hasOwn(body, "mtf_filters")) stmts.push(db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES ('mtf:filters',?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(JSON.stringify(validateMtfFilters(body.mtf_filters))));
  stmts.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('config_version','restore',?,?,?)").bind(JSON.stringify({ rollback_version: rollback }), JSON.stringify({ restored: id, changes }), String(actor)));
  await db.batch(stmts);
  return { changed: changes.length, rollback_version: rollback, changes };
}

/** Mark one version as SHADOW (at most one at a time) or clear shadow mode (id = null). */
export async function setShadow(db, id, actor) {
  if (id !== null) { const v = await get(db, id); validateSnapshot(v.snapshot); }
  await db.batch([
    db.prepare("UPDATE af_config_versions SET status='SAVED' WHERE status='SHADOW'"),
    ...(id !== null ? [db.prepare("UPDATE af_config_versions SET status='SHADOW' WHERE id=?").bind(Number(id))] : []),
    db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('config_version','shadow',NULL,?,?)").bind(JSON.stringify({ shadow: id }), String(actor)),
  ]);
  return id;
}
/** MTF Shadow selection is deliberately separate from the generic engine Shadow pointer. */
/** MTF Shadow selection is deliberately separate from the generic engine Shadow pointer. */
export async function setMtfShadowVersion(db, id, actor) {
  let next = null;
  if (id !== null && id !== undefined) {
    const version = await get(db, Number(id));
    const snap = validateSnapshot(version.snapshot);
    if (!Object.hasOwn(snap, "mtf_filters")) throw new VersionError("version has no MTF filter pack");
    next = Number(id);
  }
  const old = await kvGet(db, "mtf:shadow:version", null);
  const now = new Date().toISOString();
  const stmts = next === null
    ? [db.prepare("DELETE FROM af_kv WHERE key=?").bind("mtf:shadow:version"),
       db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind("mtf:shadow:disabled", "true", now),
       db.prepare("DELETE FROM af_kv WHERE key=?").bind("mtf:shadow:auto_retry_at"),
       db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES (?,?,?,?,?)").bind("mtf_shadow", "version", JSON.stringify(old), null, String(actor))]
    : [db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind("mtf:shadow:version", JSON.stringify(next), now),
       db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind("mtf:shadow:disabled", "false", now),
       db.prepare("DELETE FROM af_kv WHERE key=?").bind("mtf:shadow:auto_retry_at"),
       db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES (?,?,?,?,?)").bind("mtf_shadow", "version", JSON.stringify(old), JSON.stringify(next), String(actor))];
  await db.batch(stmts);
  return next;
}

export async function mtfShadowVersion(db) {
  if (await kvGet(db, "mtf:shadow:disabled", false)) return null;
  const raw = await kvGet(db, "mtf:shadow:version", null), id = Number(raw);
  if (!Number.isInteger(id) || id < 1) return null;
  try {
    const version = await get(db, id), snap = validateSnapshot(version.snapshot);
    return Object.hasOwn(snap, "mtf_filters") ? { id, snap } : null;
  } catch { return null; }
}

/** Create one baseline snapshot only when MTF is active and the owner has not explicitly disabled Shadow. */
export async function ensureMtfShadowBaseline(db, actor = "system:mtf-shadow") {
  if (await kvGet(db, "mtf:shadow:disabled", false)) return null;
  const existing = await mtfShadowVersion(db);
  if (existing) return existing;
  const retryAt = await kvGet(db, "mtf:shadow:auto_retry_at", null);
  if (retryAt && Date.now() < Date.parse(retryAt)) return null;
  try {
    const id = await save(db, { label: "MTF baseline shadow", source: "manual", actor, note: "Snapshot of the current MTF configuration for isolated research only." });
    await setMtfShadowVersion(db, id, actor);
    return await mtfShadowVersion(db);
  } catch (e) {
    const retry = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind("mtf:shadow:auto_retry_at", JSON.stringify(retry), new Date().toISOString()).run().catch(() => {});
    throw e;
  }
}
export async function shadowVersion(db) {
  const r = await db.prepare("SELECT id, snapshot FROM af_config_versions WHERE status='SHADOW' ORDER BY id DESC LIMIT 1").first();
  if (!r) return null;
  try { return { id: r.id, snap: validateSnapshot(parse(r.snapshot)) }; } catch { return null; }
}

/** Live vs shadow agreement on the same bars (only bars both evaluated). */
export async function shadowReport(db, versionId) {
  const rows = (await db.prepare("SELECT decision, live_decision, COUNT(*) AS n FROM af_shadow_log WHERE version_id=? GROUP BY decision, live_decision").bind(Number(versionId)).all()).results;
  const tot = rows.reduce((a, r) => a + r.n, 0);
  const agree = rows.filter((r) => r.decision === r.live_decision).reduce((a, r) => a + r.n, 0);
  const sh = rows.filter((r) => r.decision !== "NO_TRADE").reduce((a, r) => a + r.n, 0);
  const lv = rows.filter((r) => r.live_decision && r.live_decision !== "NO_TRADE").reduce((a, r) => a + r.n, 0);
  const mtf = await mtfShadowReport(db, versionId).catch(() => null);
  return { evaluations: tot, agreement: tot ? agree / tot : null, shadow_trades: sh, live_trades: lv, matrix: rows, mtf,
    note: "Shadow decisions are hypothetical. Their outcomes must be judged with the walk-forward / OOS research tools before any approval." };
}

/** Independent MTF strategy Shadow outcomes. These rows never enter the live signal table. */
export async function mtfShadowReport(db, versionId) {
  const rows = (await db.prepare("SELECT decision,status,result_r FROM af_mtf_shadow WHERE version_id=?").bind(Number(versionId)).all()).results;
  const closed = rows.filter((r) => r.result_r !== null && r.result_r !== undefined).map((r) => Number(r.result_r)).filter(Number.isFinite);
  const wins = closed.filter((r) => r > 0), losses = closed.filter((r) => r <= 0);
  const grossWin = wins.reduce((a, b) => a + b, 0), grossLoss = -losses.reduce((a, b) => a + b, 0);
  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
  const candidateRecords = rows.filter((r) => r.decision !== "NO_TRADE").length;
  return { evaluations: rows.length, candidate_records: candidateRecords, decisions: candidateRecords,
    no_trade_rows_persisted: false,
    closed_trades: closed.length, open_trades: (counts.OPEN || 0) + (counts.TP1_OPEN || 0),
    unresolved: counts.UNRESOLVED || 0, win_rate: closed.length ? wins.length / closed.length : null,
    profit_factor: grossLoss > 0 ? grossWin / grossLoss : null,
    expectancy_r: closed.length ? closed.reduce((a, b) => a + b, 0) / closed.length : null,
    net_r: closed.reduce((a, b) => a + b, 0), status_counts: counts,
    promotion_allowed: false, note: "برای کاهش مصرف D1 فقط کاندیداهای LONG/SHORT در جدول Shadow ثبت می‌شوند؛ NO_TRADE و WAIT در af_scan_log باقی می‌مانند. Shadow فرضی است و تا تکمیل OOS و نمونه کافی هیچ ارتقایی مجاز نیست." };
}
