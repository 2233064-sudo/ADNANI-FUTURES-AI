import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCouncilEvidence, formatCouncilReport } from "../src/ai_council.js";

const base = {
  trades: 29, wins: 18, gross_win_r: 20, gross_loss_r: 8, expectancy_r: 0.4,
  heartbeat_age_ms: 30000, data_errors: 0, paused: true, risk_pct: 1,
  active_signals: 1, long_candidates: 3, short_candidates: 2, now_ms: 1790000000000,
};

test("AI Council never publishes signals or changes settings", () => {
  const r = evaluateCouncilEvidence(base);
  assert.equal(r.publish_allowed, false);
  assert.equal(r.settings_change_allowed, false);
  assert.equal(r.verdict, "MONITORING_ONLY");
});

test("insufficient sample blocks promotion even when observed metrics look positive", () => {
  const r = evaluateCouncilEvidence(base);
  assert.equal(r.gates.sample_sufficient, false);
  assert.equal(r.gates.evidence_positive, false);
  assert.equal(r.seats.find((s) => s.id === "quant").status, "INSUFFICIENT_SAMPLE");
});

test("owner pause remains a hard veto and is reported", () => {
  const r = evaluateCouncilEvidence({ ...base, trades: 60, expectancy_r: 0.2, paused: true });
  assert.equal(r.gates.owner_pause_preserved, true);
  assert.equal(r.seats.find((s) => s.id === "risk").status, "VETO_PAUSED");
  assert.equal(r.publish_allowed, false);
});

test("stale heartbeat, data errors and risk above one percent are visible vetoes", () => {
  const r = evaluateCouncilEvidence({ ...base, heartbeat_age_ms: 240000, data_errors: 2, risk_pct: 1.5 });
  assert.equal(r.gates.data_healthy, false);
  assert.equal(r.gates.risk_safe, false);
  assert.equal(r.seats.find((s) => s.id === "data").status, "WARNING");
  assert.equal(r.seats.find((s) => s.id === "risk").status, "VETO_RISK_CONFIG");
});

test("report explicitly distinguishes local-only council from connected external models", () => {
  const r = evaluateCouncilEvidence(base);
  const html = formatCouncilReport({ enabled: true, mode: "local-only", last_cycle_at: r.generated_at, last_report: r });
  assert.match(html, /اتصال OpenAI \/ Claude \/ Gemini: <b>انجام نشده<\/b>/);
  assert.match(html, /صدور سیگنال توسط شورا: <b>غیرفعال<\/b>/);
});
