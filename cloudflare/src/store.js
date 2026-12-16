// D1 persistence: settings, filters (with audit + optimistic concurrency), logs, small KV.
import { REGISTRY, validateParams, defaults as filterDefaults } from "./filters.js";
import { GLOBAL_SCHEMA, validateSetting, defaultSettings } from "./settings.js";

export class ConflictError extends Error {}
let initialized = false;

export async function initDefaults(db, force = false) {
  if (initialized && !force) return;
  const st = [];
  for (const [k, s] of Object.entries(GLOBAL_SCHEMA)) st.push(db.prepare("INSERT OR IGNORE INTO af_settings(key,value,updated_by) VALUES (?,?, 'system')").bind(k, JSON.stringify(s.default)));
  for (const [fid, spec] of Object.entries(REGISTRY)) st.push(db.prepare("INSERT OR IGNORE INTO af_filter_settings(filter_id,enabled,params,updated_by) VALUES (?,?,?, 'system')").bind(fid, spec.defaultEnabled ? 1 : 0, JSON.stringify(filterDefaults(spec))));
  await db.batch(st);
  initialized = true;
}

function settingsFromRows(rows) {
  const m = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
  const out = defaultSettings();
  for (const k of Object.keys(out)) if (k in m) out[k] = m[k];
  out.risk_pct = Math.min(out.risk_pct, 1.0); // hard cap, even if the DB was edited by hand
  return out;
}
export async function allSettings(db) {
  const rows = (await db.prepare("SELECT key,value FROM af_settings").all()).results;
  return settingsFromRows(rows);
}

function filtersFromRows(rows) {
  const m = Object.fromEntries(rows.map((r) => [r.filter_id, r]));
  const out = {};
  for (const [fid, spec] of Object.entries(REGISTRY)) {
    const r = m[fid];
    let params = filterDefaults(spec);
    if (r) { try { params = validateParams(spec, { ...params, ...pruneUnknown(spec, JSON.parse(r.params)) }, false); } catch { /* invalid stored params -> defaults */ } }
    out[fid] = { enabled: r ? !!r.enabled : spec.defaultEnabled, params, version: r ? r.version : 0, updated_at: r?.updated_at || null, updated_by: r?.updated_by || null };
  }
  return out;
}
export async function filtersState(db) {
  const rows = (await db.prepare("SELECT filter_id,enabled,params,version,updated_at,updated_by FROM af_filter_settings").all()).results;
  return filtersFromRows(rows);
}
function pruneUnknown(spec, p) { const keys = new Set(["weight", "required", ...Object.keys(spec.schema)]); return Object.fromEntries(Object.entries(p || {}).filter(([k]) => keys.has(k))); }

export async function snapshot(db) {
  await initDefaults(db);
  // D1 batch executes these reads sequentially in one transaction, so a scan
  // cannot combine settings from before an admin edit with filters from after it.
  const [settingsResult, filtersResult] = await db.batch([
    db.prepare("SELECT key,value FROM af_settings"),
    db.prepare("SELECT filter_id,enabled,params,version,updated_at,updated_by FROM af_filter_settings"),
  ]);
  return {
    settings: settingsFromRows(settingsResult.results || []),
    filters: filtersFromRows(filtersResult.results || []),
  };
}

/** Attach the admin's reason to an audit row (column added by 0007). Best effort: a database without 0007 keeps working. */
async function auditReason(db, res, reason) {
  const why = reason === undefined || reason === null ? "" : String(reason).trim().slice(0, 500);
  const id = res && res.meta ? res.meta.last_row_id : null;
  if (!why || !id) return;
  try { await db.prepare("UPDATE af_settings_audit SET reason=? WHERE id=?").bind(why, id).run(); } catch { /* pre-0007 schema */ }
}

export async function setSetting(db, key, value, actor, reason = null) {
  const cur = await allSettings(db);
  const v = validateSetting(key, value, cur);
  if (key === "symbols") await verifySymbols(v.filter((x) => !(cur.symbols || []).includes(x)));
  const old = await db.prepare("SELECT value FROM af_settings WHERE key=?").bind(key).first();
  const sr = await db.batch([
    db.prepare("INSERT INTO af_settings(key,value,updated_at,updated_by) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by").bind(key, JSON.stringify(v), actor),
    db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('setting',?,?,?,?)").bind(key, old ? old.value : null, JSON.stringify(v), actor),
  ]);
  await auditReason(db, sr[1], reason);
  return v;
}

/** Update a filter. `expectedVersion` (optional) gives optimistic concurrency: a stale edit raises ConflictError. */
export async function setFilter(db, fid, { enabled, params } = {}, actor, expectedVersion = null, reason = null) {
  const spec = REGISTRY[fid];
  if (!spec) throw new Error(`unknown filter '${fid}'`);
  const cur = (await filtersState(db))[fid];
  if (expectedVersion !== null && expectedVersion !== undefined && Number(expectedVersion) !== cur.version) throw new ConflictError(`filter '${fid}' was changed by someone else (version ${cur.version}); reload and retry`);
  const newParams = params ? validateParams(spec, { ...cur.params, ...validateParams(spec, params, true) }, false) : cur.params;
  const newEnabled = enabled === undefined || enabled === null ? cur.enabled : !!enabled;
  const res = await db.batch([
    db.prepare("UPDATE af_filter_settings SET enabled=?,params=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by=? WHERE filter_id=? AND version=?").bind(newEnabled ? 1 : 0, JSON.stringify(newParams), actor, fid, cur.version),
    db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) SELECT 'filter',?,?,?,? WHERE changes() > 0").bind(fid, JSON.stringify({ enabled: cur.enabled, params: cur.params }), JSON.stringify({ enabled: newEnabled, params: newParams }), actor),
  ]);
  if (!res[0].meta.changes) throw new ConflictError(`filter '${fid}' was changed concurrently; reload and retry`);
  await auditReason(db, res[1], reason);
  return { enabled: newEnabled, params: newParams, version: cur.version + 1 };
}

export async function resetFilter(db, fid, actor) {
  const spec = REGISTRY[fid];
  if (!spec) throw new Error(`unknown filter '${fid}'`);
  return setFilter(db, fid, { enabled: spec.defaultEnabled, params: filterDefaults(spec) }, actor);
}
export async function resetAll(db, actor) {
  for (const fid of Object.keys(REGISTRY)) await resetFilter(db, fid, actor);
  const cur = await allSettings(db);
  for (const [k, s] of Object.entries(GLOBAL_SCHEMA)) if (JSON.stringify(cur[k]) !== JSON.stringify(s.default)) await setSetting(db, k, s.default, actor);
}

/**
 * Archive closed signals from Telegram lists without deleting immutable records.
 * Active signals are deliberately excluded so the forward monitor keeps tracking them.
 */
export async function archiveAllSignals(db, actor) {
  // Archive + audit are one D1 transaction: never leave an unaudited archive if the second write fails.
  const results = await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO af_signal_archive(signal_id,archived_by) " +
      "SELECT s.id,? FROM af_signals s WHERE s.status NOT IN ('ACTIVE','TP1_OPEN') AND NOT EXISTS " +
      "(SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id)"
    ).bind(String(actor)),
    db.prepare(
      "INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) " +
      "SELECT 'signal_archive','all',NULL,json_object('archived_count',changes()),? WHERE changes()>0"
    ).bind(String(actor)),
  ]);
  return Number(results[0]?.meta?.changes || 0);
}

export async function audit(db, limit = 50) {
  return (await db.prepare("SELECT * FROM af_settings_audit ORDER BY id DESC LIMIT ?").bind(limit).all()).results;
}

export async function log(db, level, source, message) {
  try { await db.prepare("INSERT INTO af_logs(level,source,message) VALUES (?,?,?)").bind(level, source, String(message).slice(0, 2000)).run(); }
  catch (e) { console.error("log failed", e.message); }
}
export async function kvGet(db, key, dflt = null) { const r = await db.prepare("SELECT value FROM af_kv WHERE key=?").bind(key).first(); return r ? JSON.parse(r.value) : dflt; }
export async function kvSet(db, key, value) { await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key, JSON.stringify(value)).run(); }

export async function prune(db) {
  await db.batch([
    db.prepare("DELETE FROM af_scan_log WHERE id < (SELECT MAX(id) - 5000 FROM af_scan_log)"),
    db.prepare("DELETE FROM af_logs WHERE id < (SELECT MAX(id) - 3000 FROM af_logs)"),
    db.prepare("DELETE FROM af_oi_snapshots WHERE ts < ?").bind(Date.now() - 8 * 86400000),
    db.prepare("DELETE FROM af_sessions WHERE expires_at < ?").bind(Date.now()),
    db.prepare("DELETE FROM af_rate WHERE window_start < ?").bind(Date.now() - 86400000),
  ]);
}

/** Fixed-window rate limiter backed by D1. Returns true if allowed. */
export async function rateLimit(db, key, limit, windowMs) {
  const now = Date.now(), ws = Math.floor(now / windowMs) * windowMs;
  const r = await db.prepare("INSERT INTO af_rate(key,window_start,count) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN af_rate.window_start=excluded.window_start THEN af_rate.count+1 ELSE 1 END, window_start=excluded.window_start RETURNING count").bind(key, ws).first();
  return (r?.count || 1) <= limit;
}

let SYMBOL_CHECK = async (list) => {
  if (!list.length) return;
  const { KuCoin } = await import("./kucoin.js");
  const act = new Set(((await new KuCoin().activeContracts()) || []).filter((c) => c.status === "Open").map((c) => c.symbol));
  const bad = list.filter((x) => !act.has(x));
  if (bad.length) throw new Error(`این ارز در KuCoin Futures (USDT-M) وجود ندارد یا فعال نیست: ${bad.map((x) => x.replace(/USDTM$/, "").replace(/^XBT$/, "BTC")).join(", ")}`);
};
export const setSymbolVerifier = (f) => { SYMBOL_CHECK = f; };
async function verifySymbols(list) { return SYMBOL_CHECK(list); }
