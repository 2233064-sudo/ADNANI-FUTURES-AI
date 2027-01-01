import test from "node:test";
import assert from "node:assert/strict";
import { councilTakeoverActive } from "../src/service.js";

test("AI takeover requires both the deployment safety flag and the owner's on switch", () => {
  assert.equal(councilTakeoverActive({ AI_COUNCIL_AUTONOMOUS_ISSUANCE: "true" }, { enabled: true }), true);
  assert.equal(councilTakeoverActive({ AI_COUNCIL_AUTONOMOUS_ISSUANCE: "true" }, { enabled: false }), false);
  assert.equal(councilTakeoverActive({ AI_COUNCIL_AUTONOMOUS_ISSUANCE: "true" }, null), false);
  assert.equal(councilTakeoverActive({ AI_COUNCIL_AUTONOMOUS_ISSUANCE: "false" }, { enabled: true }), false);
  assert.equal(councilTakeoverActive({}, { enabled: true }), false);
});

test("AI takeover off means the existing engine remains in control", () => {
  const env = { AI_COUNCIL_AUTONOMOUS_ISSUANCE: "true" };
  assert.equal(councilTakeoverActive(env, { enabled: false }), false);
  assert.equal(councilTakeoverActive(env, null), false);
});
