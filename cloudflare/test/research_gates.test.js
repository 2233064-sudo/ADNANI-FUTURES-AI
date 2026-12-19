import test from "node:test";
import assert from "node:assert/strict";
import { selectPromotionCandidate } from "../src/research_gates.js";

test("incomplete universe or dataset never yields a promotion candidate", () => {
  const quality = { q1: { promotion_eligible: true } };
  const tuning = { t1: { promotion_eligible: true } };
  assert.equal(selectPromotionCandidate(quality, tuning, false), null);
  assert.equal(selectPromotionCandidate(quality, tuning, true), "q1");
});

test("candidate selection falls back to tuning only when quality filters fail", () => {
  assert.equal(selectPromotionCandidate(
    { q1: { promotion_eligible: false } },
    { t1: { promotion_eligible: true } },
    true,
  ), "t1");
  assert.equal(selectPromotionCandidate({}, {}, true), null);
});
