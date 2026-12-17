import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import * as store from "../src/store.js";
import {
  activatePatternMode, patternMode, restorePreviousFilters, updatePatternConfig,
} from "../src/pattern_mode.js";

test("pattern mode persists across reload and restores every filter exactly", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await store.snapshot(db);
    await store.setFilter(db, "ema", { enabled: false, params: { fast: 9, slow: 50 } }, "test-admin");
    const before = await store.snapshot(db);
    const protectedSettings = {
      risk_pct: before.settings.risk_pct,
      max_leverage: before.settings.max_leverage,
      max_concurrent: before.settings.max_concurrent,
      signal_expiry_bars: before.settings.signal_expiry_bars,
    };

    await activatePatternMode(db, "test-admin");
    const during = await store.snapshot(db);
    assert.ok(Object.values(during.filters).every((f) => !f.enabled));
    assert.equal((await patternMode(db)).active, true);

    // Re-read mode from D1 as a process restart would, without relying on in-memory state.
    const reloaded = await patternMode(db);
    assert.equal(reloaded.active, true);

    await restorePreviousFilters(db, "test-admin");
    const after = await store.snapshot(db);
    assert.equal((await patternMode(db)).active, false);
    for (const [id, old] of Object.entries(before.filters)) {
      assert.equal(after.filters[id].enabled, old.enabled, `${id} enabled state`);
      assert.deepEqual(after.filters[id].params, old.params, `${id} params`);
    }
    for (const [key, value] of Object.entries(protectedSettings)) assert.equal(after.settings[key], value, `${key} remains protected`);
  } finally {
    db.raw.close();
  }
});


test("pattern settings reject inherited timeframe property names", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    for (const timeframe of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
      await assert.rejects(() => updatePatternConfig(db, "timeframe", timeframe, "test-admin"), /unsupported timeframe/);
    }
  } finally {
    db.raw.close();
  }
});
