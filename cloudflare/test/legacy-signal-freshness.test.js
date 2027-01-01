import test from "node:test";
import assert from "node:assert/strict";
import { legacySignalFreshness } from "../src/legacy/telegram-ui.mjs";

test("legacy dashboard marks data older than one hour as stale", () => {
  const now = Date.parse("2027-01-01T03:00:00.000Z");
  assert.deepEqual(legacySignalFreshness("2027-01-01T01:30:00.000Z", now), {
    stale: true,
    ageMinutes: 90,
  });
});

test("legacy dashboard does not mark recently updated data as stale", () => {
  const now = Date.parse("2027-01-01T03:00:00.000Z");
  assert.deepEqual(legacySignalFreshness("2027-01-01T02:45:00.000Z", now), {
    stale: false,
    ageMinutes: 15,
  });
});

test("legacy dashboard fails closed when update timestamp is missing", () => {
  assert.deepEqual(legacySignalFreshness(null, Date.now()), {
    stale: true,
    ageMinutes: null,
  });
});
