// Groups, subgroups, members, roles and per-group signal-delivery settings.
// Inheritance: subgroup override -> parent group -> ... -> system default. A key absent from a group's settings
// object inherits; a present key overrides. Every change is versioned in af_group_settings_history and audited.
import { REGISTRY } from "./filters.js";
import { TIMEFRAMES } from "./kucoin.js";

const SYM = /^[A-Z0-9]{2,26}USDTM$/;
export const QUALITY_RANK = { A: 3, B: 2, C: 1 };
export const ALERT_KINDS = ["tp", "sl", "expiry", "health", "performance", "cleanup"];

/** System defaults = behaviour before groups existed (deliver every issued signal). */
export const GROUP_SCHEMA = {
  receive_signals: { type: "bool", default: true, fa: "دریافت سیگنال" },
  symbols: { type: "symbols", default: [], fa: "نمادهای قابل مشاهده (خالی = همه)" },
  timeframes: { type: "timeframes", default: [], fa: "تایم‌فریم‌های فعال (خالی = همه)" },
  directions: { type: "directions", default: ["LONG", "SHORT"], fa: "نوع سیگنال LONG / SHORT" },
  min_score: { type: "float", min: 0, max: 100, default: 0, fa: "حداقل امتیاز سیگنال" },
  min_net_rr: { type: "float", min: 0, max: 20, default: 0, fa: "حداقل نسبت سود به زیان خالص" },
  min_quality: { type: "quality", default: "C", fa: "حداقل کیفیت (A/B/C)" },
  max_signals_per_day: { type: "int", min: 0, max: 200, default: 0, fa: "سقف سیگنال روزانه (0 = بدون سقف)" },
  hours_utc: { type: "hours", default: "", fa: "ساعات دریافت UTC، مثل 06-22 (خالی = همیشه)" },
  required_filters: { type: "filters", default: [], fa: "فیلترهایی که باید تأیید کرده باشند" },
  excluded_filters: { type: "filters", default: [], fa: "اگر این فیلترها مخالف باشند ارسال نشود" },
  max_signal_age_min: { type: "int", min: 0, max: 1440, default: 0, fa: "حداکثر تأخیر ارسال پس از بسته شدن کندل (0 = بدون محدودیت)" },
  show_analysis: { type: "bool", default: true, fa: "نمایش جزئیات تحلیل" },
  history_access: { type: "bool", default: true, fa: "دسترسی به تاریخچه" },
  performance_access: { type: "bool", default: true, fa: "دسترسی به گزارش عملکرد" },
  alerts: { type: "alerts", default: ["tp", "sl", "expiry"], fa: "هشدارهای دریافتی" },
};

export class GroupError extends Error {}

function vList(v, ok, what) {
  if (!Array.isArray(v)) throw new GroupError(`${what} must be a list`);
  const out = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
  for (const x of out) if (!ok(x)) throw new GroupError(`invalid ${what}: ${x}`);
  return out;
}
export function validateGroupSettings(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) throw new GroupError("settings must be an object");
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const sp = GROUP_SCHEMA[k];
    if (!sp) throw new GroupError(`unknown setting ${k}`);
    if (v === null) continue; // null = remove override (inherit)
    switch (sp.type) {
      case "bool": if (typeof v !== "boolean") throw new GroupError(`${k} must be true/false`); out[k] = v; break;
      case "int": case "float": {
        const n = Number(v);
        if (!Number.isFinite(n) || (sp.type === "int" && !Number.isInteger(n)) || n < sp.min || n > sp.max) throw new GroupError(`${k} must be ${sp.type} in [${sp.min}, ${sp.max}]`);
        out[k] = n; break;
      }
      case "symbols": out[k] = vList(v, (x) => SYM.test(x), "symbol"); break;
      case "timeframes": out[k] = vList(v, (x) => x in TIMEFRAMES, "timeframe"); break;
      case "directions": out[k] = vList(v, (x) => x === "LONG" || x === "SHORT", "direction"); break;
      case "filters": out[k] = vList(v, (x) => x in REGISTRY, "filter"); break;
      case "alerts": out[k] = vList(v, (x) => ALERT_KINDS.includes(x), "alert kind"); break;
      case "quality": if (!(v in QUALITY_RANK)) throw new GroupError(`${k} must be A, B or C`); out[k] = v; break;
      case "hours": {
        const s = String(v).trim();
        if (s && !/^([01]\d|2[0-3])-([01]\d|2[0-4])$/.test(s)) throw new GroupError(`${k} must look like 06-22`);
        out[k] = s; break;
      }
      default: throw new GroupError(`unsupported type for ${k}`);
    }
  }
  return out;
}

const parse = (s) => { try { return JSON.parse(s || "{}"); } catch { return {}; } };

/** Ancestors chain [self, parent, ..., root]; guards against cycles. */
export function chain(byId, id) {
  const out = [], seen = new Set();
  for (let g = byId.get(Number(id)); g; g = g.parent_id ? byId.get(Number(g.parent_id)) : null) {
    if (seen.has(g.id)) throw new GroupError("cycle in group hierarchy");
    seen.add(g.id); out.push(g);
  }
  return out;
}

/** Effective settings of a group with provenance of every key. Disabled/deleted ancestor disables delivery. */
export function resolve(byId, id) {
  const ch = chain(byId, id);
  if (!ch.length) throw new GroupError("group not found");
  const eff = {}, source = {};
  for (const [k, sp] of Object.entries(GROUP_SCHEMA)) { eff[k] = sp.default; source[k] = "system"; }
  for (const g of ch.slice().reverse()) { // root first, own group last (wins)
    const st = typeof g.settings === "string" ? parse(g.settings) : (g.settings || {});
    for (const [k, v] of Object.entries(st)) if (k in GROUP_SCHEMA) { eff[k] = v; source[k] = `group:${g.id}`; }
  }
  const off = ch.find((g) => !g.enabled || g.deleted_at);
  return { group_id: Number(id), path: ch.map((g) => g.name).reverse(), enabled: !off, disabled_by: off ? off.id : null, settings: eff, source };
}

/** Does a group's effective configuration accept this signal for delivery now? Pure; returns [ok, reason]. */
export function accepts(res, sig, { sentToday = 0, nowMs = Date.now() } = {}) {
  const s = res.settings;
  if (!res.enabled) return [false, `group disabled (group ${res.disabled_by})`];
  if (!s.receive_signals) return [false, "signals disabled for this group"];
  if (s.symbols.length && !s.symbols.includes(sig.symbol)) return [false, `symbol ${sig.symbol} not enabled for group`];
  if (s.timeframes.length && !s.timeframes.includes(sig.timeframe)) return [false, `timeframe ${sig.timeframe} not enabled`];
  if (!s.directions.includes(sig.direction)) return [false, `${sig.direction} not enabled`];
  if (Number(sig.setup_score) < s.min_score) return [false, `score ${sig.setup_score} < ${s.min_score}`];
  const nrr = Number(sig.risk && sig.risk.net_rr_blended);
  if (s.min_net_rr > 0 && !(nrr >= s.min_net_rr)) return [false, `net RR ${Number.isFinite(nrr) ? nrr : "n/a"} < ${s.min_net_rr}`];
  if ((QUALITY_RANK[sig.quality] || 0) < QUALITY_RANK[s.min_quality]) return [false, `quality ${sig.quality} < ${s.min_quality}`];
  if (s.max_signals_per_day > 0 && sentToday >= s.max_signals_per_day) return [false, `daily cap ${s.max_signals_per_day} reached`];
  if (s.hours_utc) {
    const [a, b] = s.hours_utc.split("-").map(Number), h = new Date(nowMs).getUTCHours();
    const inside = a <= b ? h >= a && h < b : h >= a || h < b;
    if (!inside) return [false, `outside delivery hours ${s.hours_utc} UTC`];
  }
  const dv = sig.direction === "LONG" ? 1 : -1;
  const fl = Array.isArray(sig.filters) ? sig.filters : [];
  for (const f of s.required_filters) { const r = fl.find((x) => x.filter_id === f); if (!r || r.status !== "OK" || r.vote !== dv) return [false, `required filter ${f} did not confirm`]; }
  for (const f of s.excluded_filters) { const r = fl.find((x) => x.filter_id === f); if (r && r.status === "OK" && r.vote === -dv) return [false, `filter ${f} opposes`]; }
  if (s.max_signal_age_min > 0 && sig.bar_time && sig.timeframe in TIMEFRAMES) {
    const closeMs = Number(sig.bar_time) + TIMEFRAMES[sig.timeframe] * 60000;
    if ((nowMs - closeMs) / 60000 > s.max_signal_age_min) return [false, `signal older than ${s.max_signal_age_min} min`];
  }
  return [true, "ok"];
}

// ---------------------------------------------------------------- roles & permissions
export const ROLES = ["SUPER_ADMIN", "ADMIN", "GROUP_MANAGER", "SUBGROUP_MANAGER", "ANALYST", "VIEWER"];
const RANK = { SUPER_ADMIN: 6, ADMIN: 5, GROUP_MANAGER: 4, SUBGROUP_MANAGER: 3, ANALYST: 2, VIEWER: 1 };
/**
 * Permission matrix (server-side). Scoped roles only act inside their group subtree:
 *   GROUP_MANAGER    -> its group and all descendants: edit settings, members, create/delete subgroups.
 *   SUBGROUP_MANAGER -> exactly its own group: edit settings and members only.
 */
export const PERMS = {
  SUPER_ADMIN: ["*"],
  ADMIN: ["read", "read.sensitive", "signals.manage", "cleanup", "filters.write", "settings.write", "groups.*", "roles.grant.scoped", "telegram", "backtest"],
  GROUP_MANAGER: ["read.groups", "groups.read", "groups.settings", "groups.members", "groups.create_child", "groups.delete_child"],
  SUBGROUP_MANAGER: ["read.groups", "groups.read", "groups.settings", "groups.members"],
  ANALYST: ["read", "backtest"],
  VIEWER: ["read.basic"],
};
export function has(role, perm) {
  const p = PERMS[role] || [];
  if (p.includes("*") || p.includes(perm)) return true;
  if (p.includes("groups.*") && perm.startsWith("groups.")) return true;
  if (perm === "read.basic" && (p.includes("read") || p.includes("read.groups"))) return true;
  return false;
}

/** Resolve the strongest role of a user plus the groups a scoped role manages. */
export async function principal(db, uid, envAdmins) {
  const id = String(uid);
  if (envAdmins.has(id)) return { uid: id, role: "SUPER_ADMIN", scopes: [] };
  const legacy = await db.prepare("SELECT 1 AS x FROM bot_admins WHERE telegram_user_id=?").bind(id).first().catch(() => null);
  const rows = (await db.prepare("SELECT role, group_id FROM af_user_roles WHERE telegram_user_id=?").bind(id).all()).results;
  const roles = rows.map((r) => r.role).concat(legacy ? ["ADMIN"] : []);
  if (!roles.length) return null;
  const role = roles.sort((a, b) => RANK[b] - RANK[a])[0];
  return { uid: id, role, scopes: rows.filter((r) => r.role === role && r.group_id).map((r) => Number(r.group_id)) };
}

/** Is `groupId` inside the principal's scope? Global roles: always. GROUP_MANAGER: subtree. SUBGROUP_MANAGER: exact. */
export function inScope(pr, byId, groupId) {
  if (["SUPER_ADMIN", "ADMIN"].includes(pr.role)) return true;
  if (!pr.scopes.length || groupId === null || groupId === undefined) return false;
  if (pr.role === "SUBGROUP_MANAGER") return pr.scopes.includes(Number(groupId));
  if (pr.role === "GROUP_MANAGER") return chain(byId, groupId).some((g) => pr.scopes.includes(g.id));
  return false;
}
export function authorize(pr, perm, byId = null, groupId = null) {
  if (!pr || !has(pr.role, perm)) throw new GroupError(`forbidden: ${pr ? pr.role : "anonymous"} lacks ${perm}`);
  if (byId && groupId !== null && !inScope(pr, byId, groupId)) throw new GroupError("forbidden: group outside your scope");
}

// ---------------------------------------------------------------- storage
export async function loadAll(db, { includeDeleted = false } = {}) {
  const rows = (await db.prepare(`SELECT g.*, (SELECT COUNT(*) FROM af_group_members m WHERE m.group_id=g.id) AS members FROM af_groups g ${includeDeleted ? "" : "WHERE g.deleted_at IS NULL"} ORDER BY g.parent_id IS NOT NULL, g.parent_id, g.name`).all()).results;
  return new Map(rows.map((r) => [Number(r.id), { ...r, id: Number(r.id), parent_id: r.parent_id === null ? null : Number(r.parent_id), settings: parse(r.settings) }]));
}
const audit = (db, action, target, oldV, newV, actor) => db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES (?,?,?,?,?)").bind(`group.${action}`, String(target), oldV === null ? null : JSON.stringify(oldV), newV === null ? null : JSON.stringify(newV), String(actor));
const cleanName = (n) => { const s = String(n || "").trim().replace(/\s+/g, " "); if (s.length < 1 || s.length > 64) throw new GroupError("name must be 1-64 characters"); return s; };

export async function create(db, pr, { name, parent_id = null, description = "", settings = {}, enabled = true }) {
  const byId = await loadAll(db);
  const parent = parent_id === null || parent_id === undefined || parent_id === "" ? null : Number(parent_id);
  if (parent === null) authorize(pr, "groups.create_root");
  else { if (!byId.has(parent)) throw new GroupError("parent group not found"); authorize(pr, has(pr.role, "groups.create_root") ? "groups.create_root" : "groups.create_child", byId, parent); }
  const st = validateGroupSettings(settings), nm = cleanName(name);
  const r = await db.prepare("INSERT INTO af_groups(parent_id,name,description,enabled,settings,version,created_by,updated_by) VALUES (?,?,?,?,?,1,?,?)")
    .bind(parent, nm, String(description || "").slice(0, 300), enabled ? 1 : 0, JSON.stringify(st), pr.uid, pr.uid).run().catch((e) => { throw new GroupError(/UNIQUE/.test(e.message) ? "a group with this name already exists under the same parent" : e.message); });
  const id = r.meta.last_row_id;
  await db.batch([
    db.prepare("INSERT INTO af_group_settings_history(group_id,version,settings,actor,reason) VALUES (?,1,?,?,'created')").bind(id, JSON.stringify(st), pr.uid),
    audit(db, "create", id, null, { name: nm, parent_id: parent, settings: st }, pr.uid),
  ]);
  return id;
}

/** Update name/description/enabled and/or settings. `expected_version` gives optimistic locking. */
export async function update(db, pr, id, { name, description, enabled, settings, reason = "", expected_version } = {}) {
  const byId = await loadAll(db); const g = byId.get(Number(id));
  if (!g) throw new GroupError("group not found");
  authorize(pr, settings !== undefined ? "groups.settings" : "groups.settings", byId, g.id);
  if (enabled !== undefined && !has(pr.role, "groups.create_root") && pr.scopes.includes(g.id)) throw new GroupError("forbidden: you cannot disable the group you manage");
  if (expected_version !== undefined && Number(expected_version) !== Number(g.version)) throw new GroupError(`version conflict: group is at v${g.version}`);
  const nextSettings = settings === undefined ? g.settings : (() => { const merged = { ...g.settings }; for (const [k, v] of Object.entries(settings)) { if (v === null) delete merged[k]; else merged[k] = v; } return validateGroupSettings(merged); })();
  const nv = Number(g.version) + 1;
  const res = await db.batch([
    db.prepare("UPDATE af_groups SET name=?,description=?,enabled=?,settings=?,version=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by=? WHERE id=? AND version=?")
      .bind(name !== undefined ? cleanName(name) : g.name, description !== undefined ? String(description).slice(0, 300) : g.description, enabled !== undefined ? (enabled ? 1 : 0) : g.enabled, JSON.stringify(nextSettings), nv, pr.uid, g.id, g.version),
    db.prepare("INSERT INTO af_group_settings_history(group_id,version,settings,actor,reason) SELECT ?,?,?,?,? WHERE changes()>0").bind(g.id, nv, JSON.stringify(nextSettings), pr.uid, String(reason).slice(0, 300)),
    audit(db, "update", g.id, { name: g.name, enabled: g.enabled, settings: g.settings, version: g.version }, { name, enabled, settings: nextSettings, version: nv, reason }, pr.uid),
  ]);
  if (!Number(res[0]?.meta?.changes || 0)) throw new GroupError("group changed concurrently; reload");
  return nv;
}

/** Soft delete (history and audit kept). Refuses while active subgroups or members exist unless moved first. */
export async function remove(db, pr, id) {
  const byId = await loadAll(db); const g = byId.get(Number(id));
  if (!g) throw new GroupError("group not found");
  if (g.parent_id === null) authorize(pr, "groups.create_root"); else authorize(pr, has(pr.role, "groups.create_root") ? "groups.create_root" : "groups.delete_child", byId, g.parent_id);
  if (pr.scopes.includes(g.id)) throw new GroupError("forbidden: you cannot delete the group you manage");
  const kids = [...byId.values()].filter((x) => x.parent_id === g.id);
  if (kids.length) throw new GroupError(`group has ${kids.length} subgroup(s); move or delete them first`);
  if (g.members) throw new GroupError(`group has ${g.members} member(s); move or remove them first`);
  await db.batch([
    db.prepare("UPDATE af_groups SET deleted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),enabled=0,updated_by=? WHERE id=? AND deleted_at IS NULL").bind(pr.uid, g.id),
    db.prepare("DELETE FROM af_user_roles WHERE group_id=?").bind(g.id),
    audit(db, "delete", g.id, { name: g.name, parent_id: g.parent_id }, null, pr.uid),
  ]);
  return true;
}

/** Move a group under another parent (null = root). Rejects cycles. */
export async function move(db, pr, id, newParent) {
  const byId = await loadAll(db); const g = byId.get(Number(id));
  if (!g) throw new GroupError("group not found");
  const np = newParent === null || newParent === undefined || newParent === "" ? null : Number(newParent);
  if (np !== null && !byId.has(np)) throw new GroupError("target parent not found");
  if (np !== null && chain(byId, np).some((x) => x.id === g.id)) throw new GroupError("cannot move a group under itself or its descendant");
  if (!has(pr.role, "groups.create_root")) { authorize(pr, "groups.create_child", byId, g.id); if (np === null) throw new GroupError("forbidden: only admins can create root groups"); authorize(pr, "groups.create_child", byId, np); if (pr.scopes.includes(g.id)) throw new GroupError("forbidden: you cannot move the group you manage"); }
  await db.batch([
    db.prepare("UPDATE af_groups SET parent_id=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by=? WHERE id=?").bind(np, pr.uid, g.id),
    audit(db, "move", g.id, { parent_id: g.parent_id }, { parent_id: np }, pr.uid),
  ]);
  return true;
}

export async function setMember(db, pr, uid, groupId) {
  const user = String(uid || "").trim();
  if (!/^\d{3,20}$/.test(user)) throw new GroupError("invalid Telegram user id");
  const byId = await loadAll(db);
  const cur = await db.prepare("SELECT group_id FROM af_group_members WHERE telegram_user_id=?").bind(user).first();
  if (cur) authorize(pr, "groups.members", byId, Number(cur.group_id)); // must also control the group the user leaves
  if (groupId === null || groupId === undefined || groupId === "") {
    if (!cur) return false;
    await db.batch([db.prepare("DELETE FROM af_group_members WHERE telegram_user_id=?").bind(user), audit(db, "member_remove", Number(cur.group_id), { user }, null, pr.uid)]);
    return true;
  }
  const gid = Number(groupId);
  if (!byId.has(gid)) throw new GroupError("group not found");
  authorize(pr, "groups.members", byId, gid);
  await db.batch([
    db.prepare("INSERT INTO af_group_members(telegram_user_id,group_id,added_by) VALUES (?,?,?) ON CONFLICT(telegram_user_id) DO UPDATE SET group_id=excluded.group_id,added_by=excluded.added_by,added_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(user, gid, pr.uid),
    audit(db, "member_set", gid, cur ? { user, from: Number(cur.group_id) } : null, { user, to: gid }, pr.uid),
  ]);
  return true;
}

export async function members(db, groupId) {
  return (await db.prepare("SELECT m.telegram_user_id, m.added_at, m.added_by, u.username, u.first_name, u.status FROM af_group_members m LEFT JOIN bot_users u ON u.telegram_user_id=m.telegram_user_id WHERE m.group_id=? ORDER BY m.added_at").bind(Number(groupId)).all()).results;
}
export async function history(db, groupId) {
  return (await db.prepare("SELECT version, settings, actor, reason, created_at FROM af_group_settings_history WHERE group_id=? ORDER BY version DESC LIMIT 50").bind(Number(groupId)).all()).results.map((r) => ({ ...r, settings: parse(r.settings) }));
}

/** Grant / revoke roles. ADMIN only by SUPER_ADMIN; scoped roles by ADMIN+ or by a GROUP_MANAGER inside its subtree. */
export async function grantRole(db, pr, uid, role, groupId = null, revoke = false) {
  const user = String(uid || "").trim();
  if (!/^\d{3,20}$/.test(user)) throw new GroupError("invalid Telegram user id");
  if (!ROLES.includes(role) || role === "SUPER_ADMIN") throw new GroupError("SUPER_ADMIN comes only from ADMIN_TELEGRAM_IDS");
  const scoped = role === "GROUP_MANAGER" || role === "SUBGROUP_MANAGER";
  const gid = scoped ? Number(groupId) : null;
  const byId = await loadAll(db);
  if (scoped && !byId.has(gid)) throw new GroupError("group not found");
  if (role === "ADMIN") { if (pr.role !== "SUPER_ADMIN") throw new GroupError("forbidden: only SUPER_ADMIN manages ADMIN"); }
  else if (pr.role === "GROUP_MANAGER") { if (role !== "SUBGROUP_MANAGER") throw new GroupError("forbidden: group managers can only appoint subgroup managers"); authorize(pr, "groups.members", byId, gid); if (pr.scopes.includes(gid)) throw new GroupError("forbidden: choose a subgroup"); }
  else authorize(pr, "roles.grant.scoped");
  if (user === pr.uid) throw new GroupError("you cannot change your own role");
  const stmt = revoke
    ? db.prepare("DELETE FROM af_user_roles WHERE telegram_user_id=? AND role=? AND COALESCE(group_id,0)=COALESCE(?,0)").bind(user, role, gid)
    : db.prepare("INSERT OR IGNORE INTO af_user_roles(telegram_user_id,role,group_id,granted_by) VALUES (?,?,?,?)").bind(user, role, gid, pr.uid);
  const res = await db.batch([stmt, audit(db, revoke ? "role_revoke" : "role_grant", gid ?? "global", null, { user, role }, pr.uid)]);
  return Number(res[0]?.meta?.changes || 0) > 0;
}
export async function roles(db) {
  return (await db.prepare("SELECT r.telegram_user_id, r.role, r.group_id, g.name AS group_name, r.granted_by, r.granted_at FROM af_user_roles r LEFT JOIN af_groups g ON g.id=r.group_id ORDER BY r.role, r.telegram_user_id").all()).results;
}

/**
 * Per-user delivery decision for a new signal. Users without a group keep the pre-groups behaviour (system default).
 * Returns { deliver: [{chat_id, uid, group_id}], filtered: [{uid, group_id, reason}] }.
 */
export async function planDelivery(db, sig, recipients, { nowMs = Date.now() } = {}) {
  const byId = await loadAll(db);
  const mem = new Map((await db.prepare("SELECT telegram_user_id, group_id FROM af_group_members").all()).results.map((r) => [String(r.telegram_user_id), Number(r.group_id)]));
  const dayStart = new Date(nowMs).toISOString().slice(0, 10) + "T00:00:00.000Z";
  const out = { deliver: [], filtered: [] }, cache = new Map();
  for (const rc of recipients) {
    const uid = String(rc.telegram_user_id), gid = mem.get(uid);
    if (gid === undefined) { out.deliver.push({ ...rc, group_id: null }); continue; }
    if (!byId.has(gid)) { out.filtered.push({ ...rc, group_id: gid, reason: "group deleted" }); continue; }
    if (!cache.has(gid)) cache.set(gid, resolve(byId, gid));
    const sent = Number((await db.prepare("SELECT COUNT(*) AS n FROM af_delivery_log WHERE telegram_user_id=? AND kind='signal' AND status='SENT' AND created_at>=?").bind(uid, dayStart).first())?.n || 0);
    const [ok, why] = accepts(cache.get(gid), sig, { sentToday: sent, nowMs });
    (ok ? out.deliver : out.filtered).push({ ...rc, group_id: gid, show_analysis: cache.get(gid).settings.show_analysis, ...(ok ? {} : { reason: why }) });
  }
  return out;
}
