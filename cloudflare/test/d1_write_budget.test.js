import test from "node:test";
import assert from "node:assert/strict";
import { shouldRefreshUniverse } from "../src/service.js";

test("unchanged universe within five minutes is not rewritten", () => {
  const now = Date.parse("2026-12-31T20:00:00.000Z");
  const current = { symbols: ["BTCUSDTM", "ETHUSDTM"], updated_at: "2026-12-31T19:56:00.000Z" };
  assert.equal(shouldRefreshUniverse(current, ["ETHUSDTM", "BTCUSDTM"], now), false);
});

test("changed or missing universe is refreshed immediately", () => {
  const now = Date.parse("2026-12-31T20:00:00.000Z");
  const current = { symbols: ["BTCUSDTM", "ETHUSDTM"], updated_at: "2026-12-31T19:59:00.000Z" };
  assert.equal(shouldRefreshUniverse(current, ["BTCUSDTM", "SOLUSDTM"], now), true);
  assert.equal(shouldRefreshUniverse(null, ["BTCUSDTM"], now), true);
});

test("unchanged universe is refreshed after the five-minute freshness window", () => {
  const now = Date.parse("2026-12-31T20:00:00.000Z");
  const current = { symbols: ["BTCUSDTM", "ETHUSDTM"], updated_at: "2026-12-31T19:54:59.000Z" };
  assert.equal(shouldRefreshUniverse(current, ["BTCUSDTM", "ETHUSDTM"], now), true);
});
