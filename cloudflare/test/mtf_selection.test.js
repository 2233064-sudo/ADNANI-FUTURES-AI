import test from "node:test";
import assert from "node:assert/strict";
import { mtfCandidateScore, selectMtfCandidate } from "../research/mtf-selection.js";

test("candidate scoring rejects under-sampled, non-finite, and non-positive-PF results", () => {
  assert.equal(mtfCandidateScore({ trades: 4, expectancy_r: 2, pf: 2 }), null);
  assert.equal(mtfCandidateScore({ trades: 5, expectancy_r: 2, pf: 0 }), null);
  assert.equal(mtfCandidateScore({ trades: 5, expectancy_r: 2, pf: null }), null);
  assert.equal(mtfCandidateScore({ trades: 5, expectancy_r: NaN, pf: 2 }), null);
  assert.equal(mtfCandidateScore({ trades: 5, expectancy_r: 0.1, pf: 2 }), 0.1);
});

test("selection compares only eligible candidate scores, not an invalid candidate's raw expectancy", () => {
  const invalid = { id: "invalid", metrics: { trades: 5, expectancy_r: 99, pf: 0 } };
  const lower = { id: "lower", metrics: { trades: 10, expectancy_r: 0.1, pf: 1.1 } };
  const best = { id: "best", metrics: { trades: 8, expectancy_r: 0.2, pf: 1.01 } };
  assert.equal(selectMtfCandidate([invalid, lower, best]), best);
});

test("ties are deterministic and preserve candidate order", () => {
  const first = { id: "first", metrics: { trades: 5, expectancy_r: 0.25, pf: 1.2 } };
  const second = { id: "second", metrics: { trades: 8, expectancy_r: 0.25, pf: 1.4 } };
  assert.equal(selectMtfCandidate([first, second]), first);
});

test("no candidate is selected when every in-sample sample is insufficient or invalid", () => {
  assert.equal(selectMtfCandidate([
    { id: "few", metrics: { trades: 3, expectancy_r: 0.5, pf: 2 } },
    { id: "broken", metrics: { trades: 20, expectancy_r: 0.5, pf: null } }
  ]), null);
});
