import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("legacy Telegram signal dashboard uses the canonical af_signals ledger", async () => {
  const source = await readFile(new URL("../src/legacy/telegram-ui.mjs", import.meta.url), "utf8");
  const dashboard = source.slice(source.indexOf("async function signalDashboard"), source.indexOf("async function callback"));
  assert.match(dashboard, /FROM af_signals/);
  assert.match(dashboard, /SUM\(CASE WHEN result_r > 0/);
  assert.match(dashboard, /SUM\(CASE WHEN result_r < 0/);
  assert.match(dashboard, /MAX\(created_at\) AS latest_recorded/);
  assert.doesNotMatch(dashboard, /FROM signal_events/);
});

test("legacy signal history no longer deletes signal rows during reset", async () => {
  const source = await readFile(new URL("../src/legacy/telegram-ui.mjs", import.meta.url), "utf8");
  const callbacks = source.slice(source.indexOf("async function callback"), source.indexOf("export async function handleTelegramUpdate"));
  assert.match(callbacks, /INSERT OR IGNORE INTO af_signal_archive/);
  assert.match(callbacks, /status NOT IN \('ACTIVE','TP1_OPEN'\)/);
  assert.doesNotMatch(callbacks, /DELETE FROM signal_events/);
});

test("signal filters expose new-engine outcomes and administrative invalidation separately", async () => {
  const source = await readFile(new URL("../src/legacy/telegram-ui.mjs", import.meta.url), "utf8");
  const dashboard = source.slice(source.indexOf("async function signalDashboard"), source.indexOf("async function callback"));
  for (const token of ["NEUTRAL", "INVALIDATED", "af_signals", "admin_state"]) assert.ok(dashboard.includes(token), token);
});


test("archived signals are hidden from ordinary lists but remain in dashboard performance totals", async () => {
  const source = await readFile(new URL("../src/legacy/telegram-ui.mjs", import.meta.url), "utf8");
  const list = source.slice(source.indexOf("async function signalList"), source.indexOf("async function callback"));
  const dashboard = source.slice(source.indexOf("async function signalDashboard"), source.indexOf("async function signalList"));
  assert.match(list, /NOT EXISTS \(SELECT 1 FROM af_signal_archive/);
  assert.match(list, /COUNT\(\*\) AS n FROM af_signals s WHERE/);
  assert.match(list, /FROM af_signals s WHERE/);
  assert.match(dashboard, /FROM af_signals/);
  assert.doesNotMatch(dashboard, /af_signal_archive/);
  assert.match(list, /زمان ثبت سیگنال:/);
  assert.doesNotMatch(list, /زمان کشف\/صدور:/);
});
