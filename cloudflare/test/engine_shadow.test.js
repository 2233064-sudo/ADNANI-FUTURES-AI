// Live shadow competition (migration 0007 + engines.shadowStatements) on a real SQLite engine and real KuCoin candles.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import { MarketContext } from "../src/context.js";
import { shadowStatements, levelsFor, ENGINES } from "../src/engines.js";
import { simulate } from "../src/sim.js";
import { defaultSettings, validateSetting } from "../src/settings.js";

const skip = !sqliteAvailable && "node:sqlite unavailable (needs Node >= 22.5)";
const root = new URL("../../", import.meta.url);
const fx = JSON.parse(readFileSync(new URL("tests/fixtures/xbtusdtm_real.json", root)));
const C = (rows) => rows.map((r) => ({ ts: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], turnover: r[6] || 0 }));
const c1 = C(fx["1h"]), c4 = C(fx["4h"]);
const S = defaultSettings();
const ALL = Object.keys(ENGINES);
const ctxAt = (i) => new MarketContext({ symbol: "XBTUSDTM", timeframe: "1h", candles: c1.slice(Math.max(0, i - 399), i + 1), htfCandles: { "4h": c4 }, mode: "live" });
const run = async (db, i, dir, blocked = null) => {
  const ctx = ctxAt(i), d = { decision: dir || "NO_TRADE", bar_time: ctx.last.ts };
  const sh = await shadowStatements(db, ctx, d, [], S, ALL, blocked, { "4h": c4, "1d": [] });
  await db.batch(sh.stmts);
  return sh;
};
const rows = (db, i) => db.raw.prepare("SELECT * FROM af_engine_shadow WHERE bar_time=? ORDER BY engine").all(c1[i].ts);

// first bar >= 420 where a baseline LONG passes the structural-stop / net-RR gates
const findBar = () => { for (let i = 420; i < 520; i++) { try { levelsFor(ctxAt(i), "LONG", S); return i; } catch { /* next */ } } return null; };

test("0007: applies on top of 0006, rollback restores the 0006 schema", { skip }, () => {
  const db = makeD1({ migrate: false });
  const dir = new URL("../migrations/", import.meta.url);
  for (const f of readdirSync(dir).filter((x) => /^\d{4}_.*\.sql$/.test(x) && x < "0007").sort()) db.raw.exec(readFileSync(new URL(f, dir), "utf8"));
  const schema = () => db.raw.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map((r) => `${r.type}:${r.name}:${r.sql}`);
  const before = schema();
  db.raw.exec(readFileSync(new URL("0007_engine_shadow.sql", dir), "utf8"));
  assert.ok(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE name='af_engine_shadow'").get());
  db.raw.exec(readFileSync(new URL("rollback/0007_down.sql", dir), "utf8"));
  assert.deepEqual(schema(), before);
});

test("shadow: one row per engine per candle, idempotent, levels frozen, resolution equals the shared simulator", { skip }, async () => {
  const db = makeD1(), i = findBar();
  assert.ok(i, "no bar with valid LONG levels in fixture");
  const sh = await run(db, i, "LONG");
  await run(db, i, "LONG"); // same candle again (cron retry) -> no duplicates
  const r0 = rows(db, i);
  assert.equal(r0.length, ALL.length);
  const b = r0.find((r) => r.engine === "baseline");
  assert.equal(b.decision, "LONG"); assert.equal(b.status, "OPEN");
  assert.ok(typeof sh.regime === "string");
  assert.throws(() => db.raw.prepare("UPDATE af_engine_shadow SET stop_loss=1 WHERE id=?").run(b.id), /frozen/);
  // advance past expiry: the open trade is resolved with the exact production exit model
  const j = i + S.signal_expiry_bars + 2;
  await run(db, j, "LONG");
  const after = db.raw.prepare("SELECT * FROM af_engine_shadow WHERE id=?").get(b.id);
  const fut = c1.slice(i + 1, j + 1);
  const ref = simulate("LONG", b.entry, b.stop_loss, b.tp1, b.tp2, c1[i].ts + 3600000, fut, b.expiry_bars, { fee: S.taker_fee, slipBps: S.slippage_bps });
  assert.equal(after.status, ref.status);
  assert.equal(after.result_r, ref.result_r);
  assert.throws(() => db.raw.prepare("UPDATE af_engine_shadow SET status='OPEN' WHERE id=?").run(b.id), /cannot change/);
});

test("shadow: busy rule (one open trade per engine & pair) and data blocks are recorded as NO_TRADE", { skip }, async () => {
  const db = makeD1(), i = findBar();
  await run(db, i, "LONG");
  await run(db, i + 1, "LONG");
  const nxt = rows(db, i + 1).find((r) => r.engine === "baseline");
  const first = rows(db, i).find((r) => r.engine === "baseline");
  const resolvedAtOnce = db.raw.prepare("SELECT status FROM af_engine_shadow WHERE id=?").get(first.id).status !== "OPEN";
  if (!resolvedAtOnce) { assert.equal(nxt.decision, "NO_TRADE"); assert.match(nxt.reason, /busy/); }
  await run(db, i + 2, "LONG", "stale: evaluated 40 min after candle close");
  for (const r of rows(db, i + 2)) { assert.equal(r.decision, "NO_TRADE"); assert.equal(r.status, "NONE"); assert.match(r.reason, /^data: stale/); }
});

test("settings: shadow_engines only accepts known engines; max_signal_delay_min is bounded", () => {
  assert.deepEqual(validateSetting("shadow_engines", ["baseline", "A_math"]), ["baseline", "A_math"]);
  assert.throws(() => validateSetting("shadow_engines", ["baseline", "magic"]), /invalid engine/);
  assert.throws(() => validateSetting("max_signal_delay_min", 500));
  assert.equal(validateSetting("max_signal_delay_min", 20), 20);
});

import { handleExt } from "../src/api_ext.js";
import { parseReport } from "../src/api_engines.js";
const report = JSON.parse(readFileSync(new URL("./fixtures/compete_XBTUSDTM_1h_365d.json", import.meta.url)));
const SUPER = { uid: "1000", role: "SUPER_ADMIN", scopes: [] };
const VIEWER = { uid: "2005", role: "VIEWER", scopes: [] };
const ANALYST = { uid: "2006", role: "ANALYST", scopes: [] };

test("engines API: RBAC, real report upload, duplicate refused, forged ELIGIBLE downgraded, live stats", { skip }, async () => {
  const db = makeD1();
  const call = (pr, path, method = "GET", body = {}) => handleExt({ db, env: { DB: db }, url: new URL("https://x/api/" + path), path, method, pr, actor: `web:${pr.uid}`, envAdmins: new Set(["1000"]), readBody: async () => body });
  assert.equal((await call(VIEWER, "engines")).status, 403);
  assert.equal((await call(ANALYST, "engines/reports", "POST", { report })).status, 403);
  assert.equal((await call(SUPER, "engines/reports", "POST", { report: { symbol: "x" } })).status, 400);
  const up = await (await call(SUPER, "engines/reports", "POST", { report })).json();
  assert.equal(up.ok, true);
  assert.equal(up.inserted, Object.keys(report.engines).length);
  const derivedStatuses = Object.fromEntries(parseReport(report).map((row) => [row.engine, row.status]));
  for (const [e, st] of Object.entries(up.statuses)) assert.equal(st, derivedStatuses[e]);
  assert.equal((await call(SUPER, "engines/reports", "POST", { report })).status, 400, "same file twice");
  // a hand-edited report claiming ELIGIBLE without the evidence is stored as REJECTED
  const forged = structuredClone(report); forged.engines.B_smc.verdict.status = "ELIGIBLE_FOR_SHADOW_PROMOTION";
  assert.equal(parseReport(forged).find((r) => r.engine === "B_smc").status, "REJECTED");
  // live statistics from real shadow rows
  const i = findBar(); await run(db, i, "LONG"); await run(db, i + S.signal_expiry_bars + 2, "LONG");
  const g = await (await call(ANALYST, "engines")).json();
  assert.equal(g.ok, true);
  assert.equal(g.live_engine, "baseline");
  assert.deepEqual(g.eligible, []);
  assert.ok(g.live.engines.baseline.evaluations >= 2);
  assert.equal(g.live.engines.baseline.trades, 1);
  assert.equal(g.reports.length, Object.keys(report.engines).length);
  const rgPath = `engines/regime?symbol=XBTUSDTM&tf=1h&bar=${c1[i].ts}`;
  const rg = await (await handleExt({ db, env: { DB: db }, url: new URL("https://x/api/" + rgPath), path: "engines/regime", method: "GET", pr: VIEWER, actor: "web:2005", envAdmins: new Set(["1000"]), readBody: async () => ({}) })).json();
  assert.equal(rg.ok, true); assert.ok(typeof rg.regime === "string" && rg.regime.length > 0);
});

test("audit: setting and filter changes keep old/new value, user and the given reason", { skip }, async () => {
  const store = await import("../src/store.js");
  const db = makeD1();
  await store.initDefaults(db, true);
  await store.setSetting(db, "max_signal_delay_min", 20, "web:1000", "KuCoin latency during US open");
  const a = db.raw.prepare("SELECT * FROM af_settings_audit WHERE target='max_signal_delay_min' ORDER BY id DESC").get();
  assert.equal(a.actor, "web:1000"); assert.equal(a.new_value, "20"); assert.equal(a.reason, "KuCoin latency during US open");
  const fid = Object.keys((await store.filtersState(db)))[0];
  await store.setFilter(db, fid, { enabled: false }, "web:1000", null, "test reason");
  const b = db.raw.prepare("SELECT * FROM af_settings_audit WHERE kind='filter' ORDER BY id DESC").get();
  assert.equal(b.reason, "test reason"); assert.match(b.old_value, /enabled/);
});
