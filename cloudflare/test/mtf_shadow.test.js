import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import { recordMtfShadow } from "../src/mtf_service.js";
import { save, setMtfShadowVersion, mtfShadowVersion, ensureMtfShadowBaseline, mtfShadowReport } from "../src/versions.js";

const skip = !sqliteAvailable && "node:sqlite unavailable";
test("MTF shadow stores decisions separately and resolves outcomes with the shared simulator", { skip }, async () => {
  const db = makeD1();
  try {
    const candles = [
      { ts: 0, open: 100, high: 101, low: 99, close: 100, volume: 10 },
      { ts: 60000, open: 100, high: 103, low: 99, close: 102, volume: 10 },
      { ts: 120000, open: 100, high: 101, low: 99, close: 100, volume: 10 },
    ];
    await recordMtfShadow(db, { versionId: 7, profile: "scalp", symbol: "XBTUSDTM", timeframe: "1m", barTime: 0, candles,
      decision: { decision: "LONG", setup_score: 70, entry: 100, stop_loss: 98, tp1: 102, tp2: 104 }, fee: 0, slippageBps: 0, expiryBars: 10 });
    const row = db.raw.prepare("SELECT * FROM af_mtf_shadow WHERE version_id=7 AND bar_time=0").get();
    assert.equal(row.decision, "LONG"); assert.equal(row.status, "OPEN");
    assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM af_signals").get().n, 0, "shadow must never create a live signal");
    await recordMtfShadow(db, { versionId: 7, profile: "scalp", symbol: "XBTUSDTM", timeframe: "1m", barTime: 120000, candles,
      decision: { decision: "WAIT", reason: "no setup" }, fee: 0, slippageBps: 0, expiryBars: 10 });
    const closed = db.raw.prepare("SELECT * FROM af_mtf_shadow WHERE version_id=7 AND bar_time=0").get();
    assert.equal(closed.status, "TP1_BE"); assert.ok(Number.isFinite(closed.result_r));
    assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM af_mtf_shadow WHERE version_id=7").get().n, 1,
      "only directional candidates are persisted in the Shadow outcome table");
    assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM af_mtf_shadow WHERE version_id=7 AND bar_time=120000").get().n, 0,
      "NO_TRADE evaluations remain in af_scan_log rather than duplicating Shadow rows");
  } finally { db.raw.close(); }
});

test("MTF shadow marks missing post-entry candles unresolved instead of inventing an outcome", { skip }, async () => {
  const db = makeD1();
  try {
    const first = [{ ts: 0, open: 100, high: 101, low: 99, close: 100, volume: 10 }];
    await recordMtfShadow(db, { versionId: 8, profile: "scalp", symbol: "ETHUSDTM", timeframe: "1m", barTime: 0, candles: first,
      decision: { decision: "LONG", entry: 100, stop_loss: 98, tp1: 102, tp2: 104 }, expiryBars: 10 });
    const later = [{ ts: 180000, open: 100, high: 101, low: 99, close: 100, volume: 10 }];
    await recordMtfShadow(db, { versionId: 8, profile: "scalp", symbol: "ETHUSDTM", timeframe: "1m", barTime: 180000, candles: later,
      decision: { decision: "WAIT" }, expiryBars: 10 });
    assert.equal(db.raw.prepare("SELECT status FROM af_mtf_shadow WHERE version_id=8 AND bar_time=0").get().status, "UNRESOLVED");
    assert.equal(db.raw.prepare("SELECT result_r FROM af_mtf_shadow WHERE version_id=8 AND bar_time=0").get().result_r, null);
  } finally { db.raw.close(); }
});
test("MTF Shadow version pointer is separate, validated, and reversible", { skip }, async () => {
  const db = makeD1();
  try {
    const id = await save(db, { label: "MTF candidate", actor: "test-admin" });
    await setMtfShadowVersion(db, id, "test-admin");
    const selected = await mtfShadowVersion(db);
    assert.equal(selected.id, id);
    assert.ok(Object.hasOwn(selected.snap, "mtf_filters"));
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM af_config_versions WHERE status='SHADOW'").get().n, 0,
      "MTF Shadow must not overwrite the generic engine Shadow selector");
    await setMtfShadowVersion(db, null, "test-admin");
    assert.equal(await mtfShadowVersion(db), null);
    assert.equal(await ensureMtfShadowBaseline(db, "system:test"), null, "explicit stop must disable automatic restart");
  } finally { db.raw.close(); }
});

test("MTF baseline Shadow auto-initializes once without changing live filters", { skip }, async () => {
  const db = makeD1();
  try {
    const before = await (await import("../src/versions.js")).currentSnapshot(db);
    const first = await ensureMtfShadowBaseline(db, "system:test");
    const second = await ensureMtfShadowBaseline(db, "system:test");
    assert.ok(first && first.id > 0);
    assert.equal(second.id, first.id, "baseline snapshot is idempotent");
    const after = await (await import("../src/versions.js")).currentSnapshot(db);
    assert.deepEqual(after.mtf_filters, before.mtf_filters);
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM af_config_versions").get().n, 1);
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM af_config_versions WHERE status='SHADOW'").get().n, 0);
  } finally { db.raw.close(); }
});


test("MTF Shadow does not persist no-trade rows when no candidate exists", { skip }, async () => {
  const db = makeD1();
  try {
    const result = await recordMtfShadow(db, { versionId: 9, profile: "scalp", symbol: "SOLUSDTM", timeframe: "1m", barTime: 0,
      candles: [{ ts: 0, open: 100, high: 101, low: 99, close: 100, volume: 10 }],
      decision: { decision: "WAIT", reason: "insufficient setup" }, expiryBars: 10 });
    assert.equal(result.decision, "NO_TRADE");
    assert.equal(result.persisted, false);
    assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM af_mtf_shadow WHERE version_id=9").get().n, 0);
  } finally { db.raw.close(); }
});


test("MTF Shadow candidate totals exclude legacy no-trade rows", { skip }, async () => {
  const db = makeD1();
  try {
    db.raw.prepare("INSERT INTO af_mtf_shadow(version_id,profile,symbol,timeframe,bar_time,decision,reason,expiry_bars,status) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(10, "scalp", "BTCUSDTM", "1m", 0, "NO_TRADE", "legacy no-trade row", 48, "NONE");
    db.raw.prepare("INSERT INTO af_mtf_shadow(version_id,profile,symbol,timeframe,bar_time,decision,reason,entry,stop_loss,tp1,tp2,expiry_bars,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(10, "scalp", "BTCUSDTM", "1m", 60000, "LONG", "candidate", 100, 98, 102, 104, 48, "OPEN");
    const report = await mtfShadowReport(db, 10);
    assert.equal(report.evaluations, null);
    assert.equal(report.candidate_records, 1);
    assert.equal(report.decisions, 1);
  } finally { db.raw.close(); }
});
