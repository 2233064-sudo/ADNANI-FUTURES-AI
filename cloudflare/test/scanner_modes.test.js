import test from "node:test";
import assert from "node:assert/strict";
import { scannerRunPlan } from "../src/service.js";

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
