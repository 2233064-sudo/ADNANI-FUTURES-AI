import test from "node:test";
import assert from "node:assert/strict";
import { scannerRunPlan, cronPairBudget, DEFAULT_CRON_PAIR_BUDGET, scanAll, acquireScanLease } from "../src/service.js";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import * as store from "../src/store.js";
import { activateMtfMode } from "../src/mtf_mode.js";

test("both research engines run when pattern mode is active and scanner is not paused", () => {
  assert.deepEqual(scannerRunPlan(true, false), { runPattern: true, runLegacy: true });
});

test("legacy scanner remains available when pattern mode is inactive", () => {
  assert.deepEqual(scannerRunPlan(false, false), { runPattern: false, runLegacy: true });
});

test("global pause blocks signal scanning without disabling pattern mode state", () => {
  assert.deepEqual(scannerRunPlan(true, true), { runPattern: true, runLegacy: false });
  assert.deepEqual(scannerRunPlan(false, true), { runPattern: false, runLegacy: false });
});

test("manual scan reports the active pattern scan as busy instead of falling back to legacy pairs", async () => {
  const { manualScanLockResult } = await import("../src/service.js");
  const result = manualScanLockResult(true, "1m", 50);
  assert.equal(result.length, 1);
  assert.equal(result[0].symbol, "ALL");
  assert.equal(result[0].timeframe, "1m");
  assert.equal(result[0].pattern.active, true);
  assert.equal(result[0].pattern.pending, true);
  assert.equal(result[0].pattern.symbols, 50);
});

test("manual scan keeps legacy pending pairs when pattern mode is inactive", async () => {
  const { manualScanLockResult } = await import("../src/service.js");
  assert.equal(manualScanLockResult(false, "1m", 50), null);
});

test("MTF mode exclusively disables legacy and pattern signal scanners", () => {
  assert.deepEqual(scannerRunPlan(false, false, true), { runPattern: false, runLegacy: false });
  assert.deepEqual(scannerRunPlan(true, false, true), { runPattern: false, runLegacy: false });
  assert.deepEqual(scannerRunPlan(false, true, true), { runPattern: false, runLegacy: false });
});

test("manual scan never falls back to legacy pairs while MTF owns a busy scan lease", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await store.snapshot(db);
    await activateMtfMode(db, "test-admin", "day");
    await store.kvSet(db, "universe:active", { symbols: ["XBTUSDTM", "ETHUSDTM", "SOLUSDTM"] });
    const now = Date.now();
    const lease = await acquireScanLease(db, { now });
    assert.ok(lease);
    const result = await scanAll({ DB: db }, { now });
    assert.equal(result.length, 1);
    assert.equal(result[0].symbol, "ALL");
    assert.equal(result[0].mtf.active, true);
    assert.equal(result[0].mtf.profile, "day");
    assert.equal(result[0].mtf.symbols, 3);
  } finally { db.raw.close(); }
});

test("cron scan budget clears a 100-pair universe inside the freshness window without overloading combined modes", () => {
  assert.equal(DEFAULT_CRON_PAIR_BUDGET, 7);
  assert.equal(cronPairBudget(false, false, false), 7);
  assert.equal(cronPairBudget(true, false, false), 4);
  assert.equal(cronPairBudget(false, true, true), 2);
  assert.equal(cronPairBudget(false, true, false), 7);
  assert.equal(cronPairBudget(false, false, false, 3), 3);
});
