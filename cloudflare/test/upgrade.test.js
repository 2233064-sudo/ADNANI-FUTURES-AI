// Integration tests of the research upgrade on a real SQLite engine with all migrations applied (D1 emulation).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import * as lifecycle from "../src/lifecycle.js";
import * as cleanup from "../src/cleanup.js";
import * as groups from "../src/groups.js";
import * as versions from "../src/versions.js";
import { activeSignals } from "../src/service.js";
import { deliverToSubscribers } from "../src/telegram.js";
import { legacyPermission } from "../src/api_ext.js";

const skip = !sqliteAvailable && "node:sqlite unavailable (needs Node >= 22.5)";
const NOW = Date.parse("2026-12-17T12:00:00Z");
const SUPER = { uid: "1000", role: "SUPER_ADMIN", scopes: [] };

let seq = 0;
function sig(db, o = {}) {
  const id = o.id || `S${++seq}`;
  const s = { symbol: "XBTUSDTM", timeframe: "1h", direction: "LONG", entry: 100, stop_loss: 95, tp1: 105, tp2: 110, rr: 2, setup_score: 70, quality: "A", bar_time: NOW - 3600000 * (100 + seq), status: "ACTIVE", ...o };
  db.raw.prepare("INSERT INTO af_signals(id,symbol,timeframe,direction,entry,stop_loss,tp1,tp2,rr,setup_score,quality,bar_time,status,filters,risk,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, s.symbol, s.timeframe, s.direction, s.entry, s.stop_loss, s.tp1, s.tp2, s.rr, s.setup_score, s.quality, s.bar_time, s.status, JSON.stringify(s.filters || []), JSON.stringify(s.risk || { net_rr_blended: 1.5 }), s.created_at || new Date(NOW - 86400000).toISOString());
  return id;
}

test("migrations: all apply on SQLite and 0005 is idempotent", { skip }, () => {
  const db = makeD1();
  const n = db.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
  assert.ok(n >= 40, `tables: ${n}`);
  const sql = readFileSync(new URL("../migrations/0005_legacy_telegram_tables.sql", import.meta.url), "utf8");
  db.raw.exec(sql); db.raw.exec(sql); // re-running is a no-op
  for (const t of ["bot_admins", "bot_users", "af_groups", "af_cleanup_runs", "af_config_versions", "af_shadow_log", "af_delivery_log"])
    assert.ok(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t), t);
});

test("lifecycle: closed signals never reopen; admin_state write-once; events append-only", { skip }, async () => {
  const db = makeD1();
  const a = sig(db, { status: "SL" });
  assert.throws(() => db.raw.prepare("UPDATE af_signals SET status='ACTIVE' WHERE id=?").run(a), /reopen|closed/i);
  const b = sig(db);
  const r = await lifecycle.adminTransition(db, b, "CANCELLED", "manual review", "web:1");
  assert.equal(r.state, "CANCELLED");
  await assert.rejects(lifecycle.adminTransition(db, b, "INVALIDATED", "again please", "web:1"), /already CANCELLED/);
  assert.throws(() => db.raw.prepare("UPDATE af_signals SET admin_state='INVALIDATED' WHERE id=?").run(b));
  await assert.rejects(lifecycle.adminTransition(db, a, "CANCELLED", "closed one", "web:1"), /closed/);
  await assert.rejects(lifecycle.adminTransition(db, sig(db), "CANCELLED", "x", "web:1"), /reason/);
  const ev = await lifecycle.events(db, b);
  assert.equal(ev.length, 1); assert.equal(ev[0].event_uid, `${b}:CANCELLED`); assert.equal(ev[0].reason, "manual review");
  assert.throws(() => db.raw.prepare("UPDATE af_signal_events SET reason='x' WHERE signal_id=?").run(b));
  assert.throws(() => db.raw.prepare("DELETE FROM af_signal_events WHERE signal_id=?").run(b));
  // cancelled: excluded from active lists/risk gates but still tracked for unbiased statistics
  const act = (await activeSignals(db, null, null)).map((x) => x.id);
  const trk = (await activeSignals(db, null, null, { tracking: true })).map((x) => x.id);
  assert.ok(!act.includes(b)); assert.ok(trk.includes(b));
  assert.equal(lifecycle.lifecycleOf({ status: "TP1_TP2" }), "TP2_HIT");
});

test("cleanup: preview -> token -> execute; DELETE confirmation; ownership; double execute; never deletes signals", { skip }, async () => {
  const db = makeD1();
  const exp = sig(db, { status: "EXPIRED" }), sl = sig(db, { status: "SL" }), open = sig(db);
  const cn = sig(db); await lifecycle.adminTransition(db, cn, "CANCELLED", "test cancel", "web:1");
  const pv = await cleanup.preview(db, ["archive_expired", "archive_cancelled", "archive_closed"], {}, "web:1", { now: NOW });
  assert.equal(pv.requires_delete_confirmation, false);
  assert.deepEqual(pv.items.map((i) => i.count), [1, 1, 2]);
  await assert.rejects(cleanup.execute(db, pv.run_id, "wrong", "web:1", { now: NOW }), /token/);
  await assert.rejects(cleanup.execute(db, pv.run_id, pv.token, "web:2", { now: NOW }), /only the admin/);
  await assert.rejects(cleanup.execute(db, pv.run_id, pv.token, "web:1", { now: NOW + 16 * 60000 }), /expired/);
  const pv2 = await cleanup.preview(db, ["archive_expired", "archive_cancelled", "archive_closed"], {}, "web:1", { now: NOW });
  const r = await cleanup.execute(db, pv2.run_id, pv2.token, "web:1", { now: NOW });
  assert.equal(r.status, "DONE");
  await assert.rejects(cleanup.execute(db, pv2.run_id, pv2.token, "web:1", { now: NOW }), /run is DONE/);
  const archived = new Set(db.raw.prepare("SELECT signal_id FROM af_signal_archive").all().map((x) => x.signal_id));
  assert.ok(archived.has(exp) && archived.has(sl) && archived.has(cn)); assert.ok(!archived.has(open), "open signal must never be archived");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM af_signals").get().n, 4, "signals are never deleted");
  // hard delete needs DELETE
  for (let i = 0; i < 3; i++) db.raw.prepare("INSERT INTO af_logs(level,source,message,created_at) VALUES ('INFO','t','old',?)").run(new Date(NOW - 90 * 86400000).toISOString());
  const pd = await cleanup.preview(db, ["purge_logs"], { log_retention_days: 30 }, "web:1", { now: NOW });
  assert.equal(pd.requires_delete_confirmation, true);
  await assert.rejects(cleanup.execute(db, pd.run_id, pd.token, "web:1", { now: NOW }), /DELETE/);
  const pdr = await cleanup.execute(db, pd.run_id, pd.token, "web:1", { now: NOW, confirmText: "DELETE" });
  assert.ok(pdr.actions.purge_logs.affected >= 3);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM af_signals").get().n, 4);
  // audit exists
  assert.ok(db.raw.prepare("SELECT COUNT(*) AS n FROM af_settings_audit WHERE kind='cleanup'").get().n >= 2);
});

test("cleanup: duplicates invalidated (earliest kept) and cancel stops a run", { skip }, async () => {
  const db = makeD1();
  const first = sig(db, { bar_time: NOW - 7200000 }), dup = sig(db, { bar_time: NOW - 3600000 });
  const pv = await cleanup.preview(db, ["invalidate_duplicates"], {}, "web:1", { now: NOW });
  assert.equal(pv.items[0].count, 1);
  await cleanup.execute(db, pv.run_id, pv.token, "web:1", { now: NOW });
  const st = Object.fromEntries(db.raw.prepare("SELECT id, admin_state FROM af_signals").all().map((x) => [x.id, x.admin_state]));
  assert.equal(st[first], null); assert.equal(st[dup], "INVALIDATED");
  sig(db, { status: "SL" });
  const pc = await cleanup.preview(db, ["archive_closed"], {}, "web:1", { now: NOW });
  await cleanup.requestCancel(db, pc.run_id);
  const rc = await cleanup.execute(db, pc.run_id, pc.token, "web:1", { now: NOW });
  assert.equal(rc.status, "CANCELLED");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM af_signal_archive").get().n, 0);
});

test("groups: inheritance with provenance, accepts, history versioning, cycle prevention", { skip }, async () => {
  const db = makeD1();
  const vip = await groups.create(db, SUPER, { name: "VIP", settings: { min_score: 60, timeframes: ["1h", "4h"] } });
  const sub = await groups.create(db, SUPER, { name: "VIP-Short", parent_id: vip, settings: { directions: ["SHORT"] } });
  const byId = await groups.loadAll(db);
  const eff = groups.resolve(byId, sub);
  assert.equal(eff.settings.min_score, 60); assert.equal(eff.source.min_score, `group:${vip}`);
  assert.deepEqual(eff.settings.directions, ["SHORT"]); assert.equal(eff.source.directions, `group:${sub}`);
  assert.equal(eff.source.min_quality, "system");
  assert.equal(groups.accepts(eff, { symbol: "XBTUSDTM", timeframe: "1h", direction: "LONG", setup_score: 80, quality: "A" })[0], false);
  assert.equal(groups.accepts(eff, { symbol: "XBTUSDTM", timeframe: "1h", direction: "SHORT", setup_score: 80, quality: "A", risk: { net_rr_blended: 2 } })[0], true);
  assert.equal(groups.accepts(eff, { symbol: "XBTUSDTM", timeframe: "15min", direction: "SHORT", setup_score: 80, quality: "A" })[0], false);
  const v = await groups.update(db, SUPER, vip, { settings: { min_score: 70 }, reason: "tighten" });
  assert.equal(v, 2);
  assert.deepEqual((await groups.history(db, vip)).map((h) => h.version), [2, 1]);
  await assert.rejects(groups.update(db, SUPER, vip, { settings: { min_score: 75 }, expected_version: 1 }), /version conflict/);
  await assert.rejects(groups.move(db, SUPER, vip, sub), /itself or its descendant/);
  await groups.update(db, SUPER, vip, { enabled: false });
  assert.equal(groups.resolve(await groups.loadAll(db), sub).enabled, false, "disabled parent disables subgroup");
  await assert.rejects(groups.remove(db, SUPER, vip), /subgroup/);
  await assert.rejects(groups.create(db, SUPER, { name: "VIP" }), /already exists/);
  assert.throws(() => groups.validateGroupSettings({ min_score: 500 }), /min_score/);
  assert.throws(() => groups.validateGroupSettings({ nope: 1 }), /unknown/);
});

test("roles: group manager subtree, subgroup manager exact group, no cross-group access", { skip }, async () => {
  const db = makeD1();
  const A = await groups.create(db, SUPER, { name: "A" }), A1 = await groups.create(db, SUPER, { name: "A1", parent_id: A });
  const B = await groups.create(db, SUPER, { name: "B" });
  await groups.grantRole(db, SUPER, "2001", "GROUP_MANAGER", A);
  await groups.grantRole(db, SUPER, "2002", "SUBGROUP_MANAGER", A1);
  const gm = await groups.principal(db, "2001", new Set(["1000"])), sm = await groups.principal(db, "2002", new Set(["1000"]));
  assert.equal(gm.role, "GROUP_MANAGER"); assert.deepEqual(gm.scopes, [A]);
  assert.equal((await groups.principal(db, "1000", new Set(["1000"]))).role, "SUPER_ADMIN");
  assert.equal(await groups.principal(db, "9999", new Set(["1000"])), null);
  await groups.update(db, gm, A1, { settings: { min_score: 55 } });
  await assert.rejects(groups.update(db, gm, B, { settings: { min_score: 55 } }), /forbidden/);
  await assert.rejects(groups.update(db, sm, A, { settings: { min_score: 55 } }), /forbidden/);
  await groups.update(db, sm, A1, { settings: { min_score: 58 } });
  await assert.rejects(groups.create(db, gm, { name: "root2" }), /forbidden/);
  const A2 = await groups.create(db, gm, { name: "A2", parent_id: A });
  await assert.rejects(groups.create(db, sm, { name: "x", parent_id: A1 }), /forbidden/);
  await assert.rejects(groups.grantRole(db, gm, "2003", "ADMIN"), /forbidden/);
  await assert.rejects(groups.grantRole(db, gm, "2003", "SUBGROUP_MANAGER", B), /forbidden/);
  await groups.grantRole(db, gm, "2003", "SUBGROUP_MANAGER", A2);
  // member moves need control of both groups
  await groups.setMember(db, SUPER, "3001", B);
  await assert.rejects(groups.setMember(db, gm, "3001", A1), /forbidden/);
  await groups.setMember(db, gm, "3002", A1);
  await assert.rejects(groups.setMember(db, sm, "3002", A), /forbidden/);
  assert.equal(groups.inScope(gm, await groups.loadAll(db), B), false);
  assert.ok(db.raw.prepare("SELECT COUNT(*) AS n FROM af_settings_audit WHERE kind LIKE 'group.%'").get().n >= 6);
  // API permission mapping
  assert.equal(groups.has("VIEWER", legacyPermission("overview", "GET")), true);
  assert.equal(groups.has("VIEWER", legacyPermission("settings", "POST")), false);
  assert.equal(groups.has("ANALYST", legacyPermission("users", "GET")), false);
  assert.equal(groups.has("GROUP_MANAGER", legacyPermission("filters", "GET")), false);
  assert.equal(groups.has("ADMIN", legacyPermission("settings", "POST")), true);
});

test("delivery: per-group filtering, idempotent, brief card, updates only to recipients", { skip }, async () => {
  const db = makeD1();
  const ts = new Date(NOW).toISOString(), exp = new Date(NOW + 30 * 86400000).toISOString();
  db.raw.exec(`INSERT INTO subscription_plans(id,code,title,duration_days,features_json,created_at,updated_at) VALUES (1,'p','P',30,'["signals"]','${ts}','${ts}')`);
  for (const u of ["501", "502", "503"]) {
    db.raw.prepare("INSERT INTO bot_users(telegram_user_id,chat_id,status,joined_at,updated_at) VALUES (?,?,'ACTIVE',?,?)").run(u, "c" + u, ts, ts);
    db.raw.prepare("INSERT INTO user_subscriptions(telegram_user_id,plan_id,status,starts_at,expires_at,price_minor_at_purchase,currency_at_purchase,approved_by,created_at) VALUES (?,1,'ACTIVE',?,?,0,'USD','1',?)").run(u, ts, exp, ts);
  }
  const shortOnly = await groups.create(db, SUPER, { name: "S", settings: { directions: ["SHORT"] } });
  const brief = await groups.create(db, SUPER, { name: "B", settings: { show_analysis: false, alerts: ["sl"] } });
  await groups.setMember(db, SUPER, "502", shortOnly);
  await groups.setMember(db, SUPER, "503", brief);
  const sent = [];
  const sendFn = async (_env, chat, body) => { sent.push([chat, body]); };
  const env = { DB: db };
  const s = { id: "SIG1", symbol: "XBTUSDTM", timeframe: "1h", direction: "LONG", entry: 100, stop_loss: 95, tp1: 105, tp2: 110, rr: 2, setup_score: 70, quality: "A", bar_time: NOW - 3600000, risk: { net_rr_blended: 1.5 }, filters: [] };
  const r1 = await deliverToSubscribers(env, "signal", s, "FULL", {}, { sendFn, nowMs: NOW });
  assert.deepEqual([r1.sent, r1.filtered], [2, 1]);
  assert.deepEqual(sent.map((x) => x[0]).sort(), ["c501", "c503"]);
  assert.notEqual(sent.find((x) => x[0] === "c503")[1], "FULL", "show_analysis=false receives the brief card");
  const r2 = await deliverToSubscribers(env, "signal", s, "FULL", {}, { sendFn, nowMs: NOW });
  assert.equal(r2.sent, 0); assert.equal(r2.skipped, 2);
  const why = db.raw.prepare("SELECT detail FROM af_delivery_log WHERE telegram_user_id='502'").get().detail;
  assert.match(why, /LONG not enabled/);
  sent.length = 0;
  await deliverToSubscribers(env, "update", { ...s, status: "TP1_OPEN" }, "TP1", {}, { sendFn, nowMs: NOW });
  assert.deepEqual(sent.map((x) => x[0]), ["c501"], "502 never got the signal; 503 has tp alerts disabled");
});

test("versions: save, diff, atomic restore with rollback point, single shadow, bulk-like target", { skip }, async () => {
  const db = makeD1();
  await db.prepare("INSERT INTO af_kv(key,value) VALUES (?,?)").bind("mtf:filters", JSON.stringify({ ema_fast: 21, ema_slow: 55, tp1_r: 1.2, tp2_r: 2.8 })).run();
  const v1 = await versions.save(db, { label: "baseline", actor: "web:1" });
  assert.equal((await versions.get(db, v1)).snapshot.mtf_filters.ema_fast, 21);
  await db.prepare("UPDATE af_kv SET value=? WHERE key=?").bind(JSON.stringify({ ema_fast: 30, ema_slow: 80, tp1_r: 2, tp2_r: 4 }), "mtf:filters").run();
  db.raw.prepare("UPDATE af_filter_settings SET enabled=0 WHERE filter_id='rsi'").run();
  const d = await versions.compare(db, v1, "live");
  assert.ok(d.some((x) => /rsi/.test(x.path || x.key || JSON.stringify(x))));
  const r = await versions.restore(db, v1, "web:1");
  assert.ok(r.changed >= 1 && r.rollback_version);
  assert.equal(JSON.parse(db.raw.prepare("SELECT value FROM af_kv WHERE key=?").get("mtf:filters").value).ema_fast, 21, "MTF filter pack is restored atomically");
  assert.equal(db.raw.prepare("SELECT enabled FROM af_filter_settings WHERE filter_id='rsi'").get().enabled, 1);
  const rb = await versions.get(db, r.rollback_version);
  assert.equal(rb.snapshot.filters.rsi.enabled, false, "rollback version holds the pre-restore state");
  const v2 = await versions.save(db, { label: "cand", actor: "web:1" });
  await versions.setShadow(db, v1, "web:1"); await versions.setShadow(db, v2, "web:1");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM af_config_versions WHERE status='SHADOW'").get().n, 1);
  assert.equal((await versions.shadowVersion(db)).id, v2);
  assert.throws(() => db.raw.prepare("UPDATE af_config_versions SET snapshot='{}' WHERE id=?").run(v1), /immutable/i);
  await versions.setShadow(db, null, "web:1");
  assert.equal(await versions.shadowVersion(db), null);
  const noop = await versions.restore(db, "defaults", "web:1", { target: versions.defaultsSnapshot() });
  assert.ok(noop.changed >= 0);
});

test("api: server-side permission checks on extension endpoints (no UI-only gating)", { skip }, async () => {
  const { handleExt } = await import("../src/api_ext.js");
  const db = makeD1();
  const A = await groups.create(db, SUPER, { name: "A" }), B = await groups.create(db, SUPER, { name: "B" });
  await groups.grantRole(db, SUPER, "2001", "GROUP_MANAGER", A);
  await groups.grantRole(db, SUPER, "2005", "VIEWER");
  const gm = await groups.principal(db, "2001", new Set(["1000"])), viewer = await groups.principal(db, "2005", new Set(["1000"]));
  const call = (pr, path, method = "GET", body = {}) => handleExt({ db, env: { DB: db }, url: new URL("https://x/api/" + path), path, method, pr, actor: `web:${pr.uid}`, envAdmins: new Set(["1000"]), readBody: async () => body });
  assert.equal((await call(viewer, "cleanup/preview", "POST", { actions: ["archive_closed"] })).status, 403);
  assert.equal((await call(gm, "cleanup")).status, 403);
  assert.equal((await call(viewer, "versions", "POST", { label: "x" })).status, 403);
  assert.equal((await call(gm, `groups/${B}`)).status, 403);
  const list = await (await call(gm, "groups")).json();
  assert.deepEqual(list.groups.map((g) => g.id), [A], "a group manager only sees its own subtree");
  assert.equal((await call(gm, `groups/${B}`, "POST", { settings: { min_score: 10 } })).status, 403);
  assert.equal((await call(SUPER, "cleanup/preview", "POST", { actions: ["nope"] })).status, 400);
  const q = await (await call(viewer, "quality")).json();
  assert.equal(q.ok, true);
});

test("migrations: 0006 rollback restores the 0005 schema and keeps pre-existing signals", { skip }, async () => {
  const { readdirSync } = await import("node:fs");
  const db = makeD1({ migrate: false });
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const f of files.filter((x) => x < "0006")) db.raw.exec(readFileSync(new URL(f, dir), "utf8"));
  const schema = () => db.raw.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map((r) => `${r.type}:${r.name}:${r.sql}`);
  const before = schema();
  sig(db, { id: "KEEP1", status: "SL" });
  db.raw.exec(readFileSync(new URL("0006_lifecycle_groups_cleanup.sql", dir), "utf8"));
  db.raw.exec(readFileSync(new URL("rollback/0006_down.sql", dir), "utf8"));
  assert.deepEqual(schema(), before);
  assert.equal(db.raw.prepare("SELECT status FROM af_signals WHERE id='KEEP1'").get().status, "SL");
});
