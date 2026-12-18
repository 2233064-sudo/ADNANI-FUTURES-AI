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
