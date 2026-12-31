import test from "node:test";
import assert from "node:assert/strict";
import { adjudicateCandidate, councilEngineQualification, loadCandidateOosEvidence, runCandidateCouncil } from "../src/candidate_council.js";
import { ownerPauseActive, scannerRunPlan } from "../src/service.js";
import { parseReport } from "../src/api_engines.js";

const candidate = { id: "BTCUSDTM|1h|1000|LONG", direction: "LONG" };
const votes = (items) => items.map((vote, i) => ({
  model: ["Qwen 3.8 27B", "Google Gemma 4 26B", "Z.ai GLM 4.7 Flash"][i],
  status: "OK", candidate_id: candidate.id, vote, reason: "evidence reviewed",
}));


test("candidate inference fails closed unless the separate external free-tier gate is explicitly enabled", async () => {
  let calls = 0;
  const env = {
    AI_COUNCIL_AUTONOMOUS_ISSUANCE: "true",
    AI: { async run() { calls += 1; return { response: "{}" }; } },
  };
  const result = await runCandidateCouncil(env, {}, {
    symbol: "BTCUSDTM", timeframe: "1h", decision: "LONG", bar_time: 1000,
    levels: { entry: 100, stop_loss: 99, tp1: 102, tp2: 104 },
  }, [{ ts: 1000, open: 100, high: 101, low: 99, close: 100 }], 2000);
  assert.equal(result.allowed, false);
  assert.match(result.reason, /free-tier cost verification/);
  assert.equal(calls, 0);
});

test("candidate panel uses compact JSON-only prompts and accepts three exact structured votes", async () => {
  const state = {
    enabled: true,
    last_report: {
      gates: { data_healthy: true, risk_safe: true, sample_sufficient: true, evidence_positive: true },
      engine_evidence: { baseline: { trades: 40, profit_factor: 1.2, expectancy_r: 0.1 } },
      oos_evidence: [{
        id: 8, engine: "baseline", symbol: "BTCUSDTM", timeframe: "1h",
        status: "ELIGIBLE_FOR_SHADOW_PROMOTION",
        oos: { trades: 36, pf: 1.4, expectancy_r: 0.12, folds: [0.08, 0.11, 0.17], expectancy_ci95: { lower: 0.02 } },
        verdict: { bootstrap_p: 0.03 },
      }],
    },
  };
  const oosRow = {
    id: 8, engine: "baseline", symbol: "BTCUSDTM", timeframe: "1h",
    status: "ELIGIBLE_FOR_SHADOW_PROMOTION",
    oos: JSON.stringify({ trades: 36, pf: 1.4, expectancy_r: 0.12, folds: [0.08, 0.11, 0.17], expectancy_ci95: { lower: 0.02 } }),
    verdict: JSON.stringify({ bootstrap_p: 0.03 }),
  };
  const calls = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          if (sql.includes("SELECT value FROM af_kv WHERE key=?")) {
            return { async first() { return { value: JSON.stringify(state) }; } };
          }
          if (sql.includes("FROM af_engine_reports")) {
            return { async first() { return oosRow; } };
          }
          if (sql.includes("FROM af_engine_shadow")) {
            return { async first() { return { trades: 42, gross_win_r: 54, gross_loss_r: 40, expectancy_r: 0.11 }; } };
          }
          return { async first() { return null; }, async run() { return { meta: { changes: 1 } }; } };
        },
      };
    },
  };
  const result = await runCandidateCouncil({
    AI_COUNCIL_AUTONOMOUS_ISSUANCE: "true",
    AI_COUNCIL_EXTERNAL_ENABLED: "true",
    AI: { async run(model, options) {
      calls.push({ model, options });
      return { response: JSON.stringify({
        candidate_id: "baseline|BTCUSDTM|1h|1000|LONG",
        vote: "SUPPORT_LONG",
        reason: "ساختار کندل‌های بسته با جهت نامزد هم‌سو است.",
      }) };
    } },
  }, db, {
    symbol: "BTCUSDTM", timeframe: "1h", decision: "LONG", bar_time: 1000,
    levels: { entry: 100, stop_loss: 99, tp1: 102, tp2: 104 },
  }, [{ ts: 1000, open: 100, high: 101, low: 99, close: 100, volume: 10 }], 3601000);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.options.max_tokens === 120));
  assert.ok(calls.every((call) => call.options.messages[1].content.includes("حداکثر ۸۰ نویسه")));
  assert.equal(result.allowed, true);
  assert.equal(result.adjudication.unanimous, true);
});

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

test("research council gates and baseline evidence are required", () => {
  const state = {
    enabled: true,
    last_report: {
      gates: { data_healthy: true, risk_safe: true, sample_sufficient: true, evidence_positive: true },
      engine_evidence: { baseline: { trades: 39, profit_factor: 2.35, expectancy_r: 0.385 } },
      oos_evidence: [],
      ai_panel: { adjudication: { engines: { E_mtf: { decision: "KEEP_SHADOW_AND_RESEARCH" } } } },
    },
  };
  const context = { symbol: "BTCUSDTM", timeframe: "1h" };
  assert.equal(councilEngineQualification(state, "baseline", undefined, context).allowed, false, "positive Shadow metrics must not substitute for OOS proof");
  const qualified = { ...state, last_report: { ...state.last_report, oos_evidence: [{
    id: 1, engine: "baseline", symbol: "BTCUSDTM", timeframe: "1h", status: "ELIGIBLE_FOR_SHADOW_PROMOTION",
    oos: { trades: 36, pf: 1.4, expectancy_r: 0.12, folds: [0.08, 0.11, 0.17],
      expectancy_ci95: { lower: 0.02, upper: 0.21, n: 36, method: "iid_trade_percentile_bootstrap" } },
    verdict: { bootstrap_p: 0.03 },
  }] } };
  assert.equal(councilEngineQualification(qualified, "baseline", undefined, context).allowed, true);
  const noCi = { ...qualified, last_report: { ...qualified.last_report, oos_evidence: [{ ...qualified.last_report.oos_evidence[0], oos: { ...qualified.last_report.oos_evidence[0].oos, expectancy_ci95: null } }] } };
  assert.equal(councilEngineQualification(noCi, "baseline", undefined, context).allowed, false,
    "a positive point estimate without a positive bootstrap confidence bound must fail closed");
  assert.equal(councilEngineQualification(qualified, "baseline", undefined, { symbol: "ETHUSDTM", timeframe: "1h" }).allowed, false,
    "BTC OOS proof must never qualify an ETH candidate");
  assert.equal(councilEngineQualification(qualified, "baseline", undefined, { symbol: "BTCUSDTM", timeframe: "15m" }).allowed, false,
    "1h OOS proof must never qualify a 15m candidate");
  assert.equal(councilEngineQualification(qualified, "baseline", undefined, null).allowed, false,
    "missing candidate identity fails closed");
  assert.equal(councilEngineQualification(qualified, "baseline", {
    trades: 92, profit_factor: 0.8487, expectancy_r: -0.0814,
  }, context).allowed, false, "fresh negative pair-specific shadow performance overrides a stale positive council snapshot");
  assert.equal(councilEngineQualification(qualified, "baseline", null, context).allowed, false, "live metric query failure fails closed");
  assert.equal(councilEngineQualification(qualified, "baseline", {
    trades: 42, profit_factor: 1.35, expectancy_r: 0.11,
  }, context).allowed, true, "fresh positive pair-specific shadow performance can satisfy the live evidence gate");
  for (const invalid of [
    { oos: { trades: 29, pf: 1.4, expectancy_r: 0.12, folds: [0.08, 0.11, 0.17] }, verdict: { bootstrap_p: 0.03 } },
    { oos: { trades: 36, pf: 0.9, expectancy_r: 0.12, folds: [0.08, 0.11, 0.17] }, verdict: { bootstrap_p: 0.03 } },
    { oos: { trades: 36, pf: 1.4, expectancy_r: 0.12, folds: [0.08, -0.01, 0.17] }, verdict: { bootstrap_p: 0.03 } },
    { oos: { trades: 36, pf: 1.4, expectancy_r: 0.12, folds: [0.08, 0.11, 0.17] }, verdict: { bootstrap_p: 0.08 } },
  ]) {
    assert.equal(councilEngineQualification({ ...state, last_report: { ...state.last_report, oos_evidence: [{ id: 2, engine: "baseline", symbol: "BTCUSDTM", timeframe: "1h", status: "ELIGIBLE_FOR_SHADOW_PROMOTION", ...invalid }] } }, "baseline", undefined, context).allowed, false);
  }
  assert.equal(councilEngineQualification(state, "E_mtf").allowed, false);
  assert.equal(councilEngineQualification({ ...state, enabled: false }, "baseline").allowed, false);
  assert.equal(councilEngineQualification({ ...state, last_report: { ...state.last_report, gates: { ...state.last_report.gates, data_healthy: false } } }, "baseline").allowed, false);
});

test("owner pause is read live and fails closed on database errors", async () => {
  const db = (value, fail = false) => ({
    prepare() {
      return { async first() { if (fail) throw new Error("D1 unavailable"); return value === null ? null : { value: JSON.stringify(value) }; } };
    },
  });
  assert.equal(await ownerPauseActive(db(true), false), true);
  assert.equal(await ownerPauseActive(db(false), false), false);
  assert.equal(await ownerPauseActive(db(false), true), true);
  assert.equal(await ownerPauseActive(db(null), false), false);
  assert.equal(await ownerPauseActive(db(false, true), false), true);
});

test("MTF keeps its existing mode while the council can run a separate qualified baseline lane", () => {
  assert.deepEqual(scannerRunPlan(false, false, true, false), { runPattern: false, runLegacy: false });
  assert.deepEqual(scannerRunPlan(false, false, true, true), { runPattern: false, runLegacy: true });
  assert.deepEqual(scannerRunPlan(false, true, true, true), { runPattern: false, runLegacy: false });
  assert.deepEqual(scannerRunPlan(true, false, false, false), { runPattern: true, runLegacy: true });
});

test("baseline OOS report is promoted only by server-derived strict evidence", () => {
  const makeReport = (overrides = {}) => ({
    symbol: "BTCUSDTM", timeframe: "1h", days: 365,
    engines: { baseline: {
      oos: { total_trades: 42, profit_factor: 1.35, expectancy_r: 0.11, net_r: 4.62,
        expectancy_ci95: { lower: 0.02, upper: 0.19, n: 42, method: "iid_trade_percentile_bootstrap" } },
      folds: [
        { oos: { expectancy_r: 0.08 } },
        { oos: { expectancy_r: 0.12 } },
        { oos: { expectancy_r: 0.09 } },
        { oos: { expectancy_r: 0.15 } },
      ],
      verdict: { bootstrap_p: 0.03 },
      ...overrides,
    } },
  });
  assert.equal(parseReport(makeReport())[0].status, "ELIGIBLE_FOR_SHADOW_PROMOTION");
  assert.equal(parseReport(makeReport({ oos: { total_trades: 42, profit_factor: 1.35, expectancy_r: 0.11,
    expectancy_ci95: { lower: -0.01, upper: 0.19, n: 42 } } }))[0].status, "REJECTED",
    "point expectancy cannot qualify when the bootstrap interval crosses zero");
  assert.equal(parseReport(makeReport({ verdict: { bootstrap_p: 0.08 } }))[0].status, "REJECTED");
  assert.equal(parseReport(makeReport({ verdict: { bootstrap_p: 0.03 }, folds: [
    { oos: { expectancy_r: 0.08 } }, { oos: { expectancy_r: -0.02 } }, { oos: { expectancy_r: 0.09 } },
  ] }))[0].status, "REJECTED");
  assert.equal(parseReport(makeReport({ oos: { total_trades: 29, profit_factor: 1.35, expectancy_r: 0.11 } }))[0].status, "INSUFFICIENT_SAMPLE");
  assert.equal(parseReport(makeReport({ oos: { total_trades: 42, profit_factor: 0.95, expectancy_r: 0.11 } }))[0].status, "REJECTED");
});

test("challenger OOS reports require multiple-testing-adjusted p and paired confidence", () => {
  const make = (verdict = {}) => ({
    symbol: "BTCUSDTM", timeframe: "1h", days: 365,
    engines: { A_math: {
      oos: { total_trades: 45, profit_factor: 1.3, expectancy_r: 0.12,
        expectancy_ci95: { lower: 0.02, upper: 0.2, n: 45 } },
      folds: [{ oos: { expectancy_r: 0.1 } }, { oos: { expectancy_r: 0.12 } }, { oos: { expectancy_r: 0.14 } }],
      verdict: { status: "ELIGIBLE_FOR_SHADOW_PROMOTION", edge_proven: true, bootstrap_p: 0.004,
        bootstrap_p_adjusted: 0.024, multiple_testing_tests: 6,
        expectancy_ci95: { lower: 0.02, upper: 0.2 },
        paired_vs_baseline: { ci95: [0.001, 0.02] }, ...verdict }
    } }
  });
  assert.equal(parseReport(make())[0].status, "ELIGIBLE_FOR_SHADOW_PROMOTION");
  assert.equal(parseReport(make({ bootstrap_p_adjusted: 0.12 }))[0].status, "REJECTED");
  assert.equal(parseReport(make({ bootstrap_p_adjusted: 0.001 }))[0].status, "REJECTED",
    "the server must recompute Bonferroni-adjusted p rather than trusting an uploaded value");
  assert.equal(parseReport(make({ bootstrap_p_adjusted: undefined }))[0].status, "REJECTED");
  assert.equal(parseReport(make({ paired_vs_baseline: { ci95: [-0.01, 0.02] } }))[0].status, "REJECTED");
});
test("candidate OOS loader reads only the exact symbol/timeframe and fails closed on malformed JSON", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      calls.push(sql);
      return {
        bind(...args) {
          calls.push(args);
          return { async first() {
            return { id: 8, engine: "baseline", symbol: "XBTUSDTM", timeframe: "1h",
              status: "REJECTED", oos: JSON.stringify({ trades: 91, pf: 0.697 }),
              verdict: JSON.stringify({ bootstrap_p: 0.9286 }) };
          } };
        },
      };
    },
  };
  const rows = await loadCandidateOosEvidence(db, "XBTUSDTM", "1h");
  assert.equal(calls[1][0], "XBTUSDTM");
  assert.equal(calls[1][1], "1h");
  assert.equal(rows[0].oos.trades, 91);
  assert.equal(rows[0].verdict.bootstrap_p, 0.9286);
  assert.match(calls[0], /engine='baseline' AND symbol=\? AND timeframe=\?/);
  const missing = await loadCandidateOosEvidence({ prepare() { return { bind() { return { async first() { return null; } }; } }; } }, "ETHUSDTM", "1h");
  assert.deepEqual(missing, []);
  const malformed = await loadCandidateOosEvidence({ prepare() { return { bind() { return { async first() { return { oos: "{", verdict: "{}" }; } }; } }; } }, "XBTUSDTM", "1h");
  assert.equal(malformed, null);
});
