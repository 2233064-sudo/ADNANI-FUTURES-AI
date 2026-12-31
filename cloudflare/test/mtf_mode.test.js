import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import * as store from "../src/store.js";
import { activateMtfMode, mtfMode, restoreMtfFilters } from "../src/mtf_mode.js";
import { activatePatternMode } from "../src/pattern_mode.js";

test("MTF mode snapshots and restores every filter and parameter across reload", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await store.snapshot(db);
    await store.kvSet(db, "mtf:filters", { ema_fast: 24, ema_slow: 60, tp1_r: 1.3, tp2_r: 2.9 });
    await store.setFilter(db, "ema", { enabled: false, params: { fast: 9, slow: 50 } }, "test-admin");
    const before = await store.snapshot(db);
    await activateMtfMode(db, "test-admin", "day");
    await store.kvSet(db, "mtf:filters", { ema_fast: 30, ema_slow: 80 });
    assert.equal((await mtfMode(db)).active, true);
    assert.equal((await mtfMode(db)).profile, "day");
    assert.ok(Object.values((await store.snapshot(db)).filters).every(f => !f.enabled));
    // A second process reads the persistent mode and can switch profile without overwriting the original backup.
    await activateMtfMode(db, "test-admin", "swing");
    assert.equal((await mtfMode(db)).profile, "swing");
    await restoreMtfFilters(db, "test-admin");
    const after = await store.snapshot(db);
    assert.equal((await mtfMode(db)).active, false);
    assert.equal((await store.kvGet(db, "mtf:filters")).ema_fast, 24, "MTF filter pack restored with the legacy filters");
    for (const [id, old] of Object.entries(before.filters)) {
      assert.equal(after.filters[id].enabled, old.enabled, id + " enabled");
      assert.deepEqual(after.filters[id].params, old.params, id + " params");
    }
  } finally { db.raw.close(); }
});

test("MTF and pattern strategy modes cannot both own the scanner", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await store.snapshot(db);
    await activateMtfMode(db, "test-admin", "scalp");
    await assert.rejects(() => activatePatternMode(db, "test-admin"), /MTF/);
  } finally { db.raw.close(); }
});
