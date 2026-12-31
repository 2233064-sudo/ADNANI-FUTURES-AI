import test from "node:test";
import assert from "node:assert/strict";
import { adjudicateCandidate } from "../src/candidate_council.js";

const candidate = { id: "BTCUSDTM|1h|1000|LONG", direction: "LONG" };
const votes = (items) => items.map((vote, i) => ({
  model: ["Gemma 4", "Llama 3.3 70B", "Qwen 3.8 27B"][i],
  status: "OK", candidate_id: candidate.id, vote, reason: "evidence reviewed",
}));

test("only unanimous same-direction support is accepted", () => {
  const result = adjudicateCandidate(candidate, votes(["SUPPORT_LONG", "SUPPORT_LONG", "SUPPORT_LONG"]));
  assert.equal(result.unanimous, true);
  assert.equal(result.decision, "UNANIMOUS_SUPPORT");
  assert.equal(result.levels_immutable, true);
});

test("one dissenting or abstaining model vetoes publication", () => {
  for (const ballot of [
    ["SUPPORT_LONG", "REJECT", "SUPPORT_LONG"],
    ["SUPPORT_LONG", "ABSTAIN", "SUPPORT_LONG"],
    ["SUPPORT_SHORT", "SUPPORT_SHORT", "SUPPORT_SHORT"],
  ]) {
    assert.equal(adjudicateCandidate(candidate, votes(ballot)).unanimous, false);
  }
});

test("missing, malformed, or mismatched reviews fail closed", () => {
  assert.equal(adjudicateCandidate(candidate, votes(["SUPPORT_LONG", "SUPPORT_LONG"])).unanimous, false);
  const wrong = votes(["SUPPORT_LONG", "SUPPORT_LONG", "SUPPORT_LONG"]);
  wrong[1].candidate_id = "OTHER";
  assert.equal(adjudicateCandidate(candidate, wrong).unanimous, false);
  const failed = votes(["SUPPORT_LONG", "SUPPORT_LONG", "SUPPORT_LONG"]);
  failed[2].status = "ERROR";
  assert.equal(adjudicateCandidate(candidate, failed).unanimous, false);
});
