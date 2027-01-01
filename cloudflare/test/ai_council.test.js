import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCouncilEvidence, formatCouncilReport, councilNoticeDue, runExternalPanel, adjudicateResearch, backfillDeliberation, refreshCouncilSafetySnapshot, summarizeMarketDataFreshness, refreshCouncilDataSnapshot, councilPanelNeedsRetry } from "../src/ai_council.js";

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

test("market freshness requires every active MTF universe symbol to have a recent completed evaluation", () => {
  const summary = summarizeMarketDataFreshness({ symbols: ["BTC", "ETH", "SOL", "XRP"],
    lastBars: { BTC: 900000, ETH: 900000, SOL: 599999 },
    lastScans: { SOL: { at: "2027-01-01T00:00:00.000Z", reason: "candle gap", gaps: 2, entry_recent_gaps: 2, trend_recent_gaps: 0 } },
    expectedBar: 900000, staleAfterMs: 300000, asOf: 1000000 });
  assert.equal(summary.universe_symbols, 4);
  assert.equal(summary.fresh_symbols, 2);
  assert.equal(summary.missing_symbols, 1);
  assert.equal(summary.stale_symbols, 2);
  assert.equal(summary.healthy, false);
  assert.deepEqual(summary.stale_details.map((x) => x.reason).sort(), ["missing_evaluation", "older_than_threshold"]);
  assert.equal(summary.stale_details.find((x) => x.symbol === "SOL").age_ms, 300001);
  assert.equal(summary.stale_details.find((x) => x.symbol === "SOL").last_scan_reason, "candle gap");
  assert.equal(summary.stale_details.find((x) => x.symbol === "SOL").last_scan_entry_gaps, 2);
});

test("invalid expected market bar fails closed and identifies the missing reference", () => {
  const summary = summarizeMarketDataFreshness({ symbols: ["BTC", "ETH"], lastBars: { BTC: 1000, ETH: 1000 }, expectedBar: null, asOf: 2000 });
  assert.equal(summary.healthy, false);
  assert.equal(summary.fresh_symbols, 0);
  assert.equal(summary.stale_symbols, 2);
  assert.ok(summary.stale_details.every((x) => x.reason === "expected_bar_unavailable"));
});

test("stale market data makes council data gate unhealthy even with a fresh heartbeat", () => {
  const r = evaluateCouncilEvidence({ ...base, market_data: { enabled: true, healthy: false,
    universe_symbols: 75, fresh_symbols: 63, stale_symbols: 12, missing_symbols: 2 } });
  assert.equal(r.gates.data_healthy, false);
  assert.equal(r.gates.market_data_fresh, false);
  assert.equal(r.seats.find((s) => s.id === "data").status, "WARNING");
});

test("live council data snapshot refreshes stale market coverage without changing old model reviews", () => {
  const report = evaluateCouncilEvidence(base);
  report.ai_panel = { checked_at: "2026-12-31T01:00:00.000Z", evidence_snapshot_at: "2026-12-31T00:59:00.000Z",
    models: [{ id: "qwen", status: "OK", review: { structured: true, stance: "NEUTRAL" } }] };
  const state = { last_report: report, last_cycle_at: "2026-12-31T01:00:00.000Z" };
  const market = { enabled: true, healthy: false, universe_symbols: 75, fresh_symbols: 63,
    stale_symbols: 12, missing_symbols: 2, expected_bar: 900000, stale_sample: ["BTCUSDTM", "ETHUSDTM"], as_of: "2026-12-31T02:00:00.000Z" };
  const next = refreshCouncilDataSnapshot(state, market, 1000, 0, 1790000001000);
  assert.equal(next.last_report.gates.data_healthy, false);
  assert.equal(next.last_report.gates.market_data_fresh, false);
  assert.equal(next.last_report.seats.find((s) => s.id === "data").status, "WARNING");
  assert.equal(next.last_report.ai_panel.models[0].review.stance, "NEUTRAL");
  assert.equal(next.last_report.ai_panel.evidence_snapshot_at, "2026-12-31T00:59:00.000Z");
  assert.equal(next.last_report.generated_at, report.generated_at,
    "data-health refresh must preserve the original aggregate evidence timestamp");
  assert.equal(next.last_report.data_status_refreshed_at, new Date(1790000001000).toISOString());
  assert.equal(next.last_report.market_data.as_of, new Date(1790000001000).toISOString());
  assert.equal(next.last_report.evidence_snapshot_at, report.evidence_snapshot_at,
    "a data-only refresh must not pretend that the AI evidence was rebuilt");
  const repeated = refreshCouncilDataSnapshot(next, market, 1000, 0, 1790000002000);
  assert.equal(repeated, next, "unchanged health must not create another D1 write");
  assert.equal(repeated.last_report.market_data.as_of, new Date(1790000001000).toISOString());
  assert.equal(repeated.last_report.generated_at, report.generated_at);
  assert.equal(repeated.last_report.data_status_refreshed_at, new Date(1790000001000).toISOString());
  assert.equal(repeated.last_report.evidence_snapshot_at, report.evidence_snapshot_at);
  const advanced = refreshCouncilDataSnapshot(next, { ...market, expected_bar: 1200000 }, 1000, 0, 1790000003000);
  assert.notEqual(advanced, next, "a new closed-candle boundary must be persisted");
  assert.equal(advanced.last_report.market_data.expected_bar, 1200000);
  assert.equal(advanced.last_report.evidence_snapshot_at, report.evidence_snapshot_at);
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
  assert.match(html, /حالت: تحلیل محلی/);
  assert.match(html, /وضعیت مدل‌ها: <b>نامشخص<\/b>/);
  assert.match(html, /درگاه بررسی سه‌مدلی: <b>مدل‌ها یا کنترل‌های ایمنی آماده نیستند/);
  assert.match(html, /وضعیت صدور: <b>این گزارش مجوز صدور نیست/);
  assert.match(html, /موتورهای Shadow: <b>فقط پژوهشی/);
});

test("specialist roles use independent Shadow engine evidence without granting promotion", () => {
  const engine_stats = { engines: {
    baseline: { evaluations: 100, trades: 45, profit_factor: 1.1, expectancy_r: 0.02, delta_expectancy_vs_baseline: null },
    C_quant: { evaluations: 90, trades: 32, profit_factor: 1.3, expectancy_r: 0.12, delta_expectancy_vs_baseline: 0.1 },
    B_smc: { evaluations: 80, trades: 12, profit_factor: 1.4, expectancy_r: 0.2, delta_expectancy_vs_baseline: 0.18 },
    E_mtf: { evaluations: 80, trades: 40, profit_factor: 0.8, expectancy_r: -0.1, delta_expectancy_vs_baseline: -0.12 }
  }};
  const r = evaluateCouncilEvidence({ ...base, engine_stats });
  assert.equal(r.seats.find((s) => s.id === "quant").status, "POSITIVE_NOT_PROMOTED");
  assert.equal(r.seats.find((s) => s.id === "skeptic").status, "NO_PROMOTION");
  assert.equal(r.engine_evidence.C_quant.trades, 32);
  assert.equal(r.publish_allowed, false);
  assert.equal(r.settings_change_allowed, false);
});

test("AI Council sends the first admin briefing immediately", () => {
  const report = evaluateCouncilEvidence(base);
  const due = councilNoticeDue({ last_admin_notice_by_chat: {} }, report, 1000000, "admin-1");
  assert.equal(due.due, true);
});

test("AI Council suppresses repeated unchanged briefings for six hours", () => {
  const report = evaluateCouncilEvidence(base);
  const first = councilNoticeDue({}, report, 1000000, "admin-1");
  const state = { last_admin_notice_by_chat: { "admin-1": { at: new Date(1000000).toISOString(), signature: first.signature } } };
  assert.equal(councilNoticeDue(state, report, 1000000 + 60 * 60 * 1000, "admin-1").due, false);
  assert.equal(councilNoticeDue(state, report, 1000000 + 7 * 60 * 60 * 1000, "admin-1").due, true);
});

test("stale market freshness changes the admin briefing signature immediately", () => {
  const healthy = evaluateCouncilEvidence({ ...base, market_data: { enabled: true, healthy: true,
    universe_symbols: 75, fresh_symbols: 75, stale_symbols: 0, missing_symbols: 0 } });
  const stale = evaluateCouncilEvidence({ ...base, market_data: { enabled: true, healthy: false,
    universe_symbols: 75, fresh_symbols: 62, stale_symbols: 13, missing_symbols: 2 } });
  const first = councilNoticeDue({}, healthy, 1000000, "admin-1");
  const state = { last_admin_notice_by_chat: { "admin-1": { at: new Date(1000000).toISOString(), signature: first.signature } } };
  assert.equal(councilNoticeDue(state, stale, 1000001, "admin-1").due, true);
});

test("AI Council sends a new briefing immediately when safety gates change", () => {
  const healthy = evaluateCouncilEvidence({ ...base, heartbeat_age_ms: 30000 });
  const unhealthy = evaluateCouncilEvidence({ ...base, heartbeat_age_ms: 300000 });
  const first = councilNoticeDue({}, healthy, 1000000, "admin-1");
  const state = { last_admin_notice_by_chat: { "admin-1": { at: new Date(1000000).toISOString(), signature: first.signature } } };
  assert.equal(councilNoticeDue(state, unhealthy, 1000001, "admin-1").due, true);
});

test("Workers AI panel records only actual model responses", async () => {
  const called = [];
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: { async run(model) {
    called.push(model);
    return { response: "شواهد نیازمند اعتبارسنجی بیشتر است." };
  } } }, evaluateCouncilEvidence(base));
  assert.equal(panel.status, "degraded");
  assert.equal(panel.success_count, 3);
  assert.equal(panel.valid_review_count, 0);
  assert.equal(called.length, 3);
  assert.ok(panel.models.every((m) => m.status === "OK" && m.finding.includes("اعتبارسنجی")));
});

test("Workers AI panel requests JSON in the prompt and accepts only complete structured reviews", async () => {
  const calls = [];
  const response = JSON.stringify({ stance: "CONCERN", strongest_evidence: "نمونه OOS کافی نیست",
    main_concern: "امیدریاضی منفی است", validation_step: "آزمون مستقل را تکرار کن" });
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: { async run(model, options) {
    calls.push({ model, options });
    return { response };
  } } }, evaluateCouncilEvidence(base));
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.options.response_format === undefined));
  assert.ok(calls.every((call) => call.options.max_tokens === 320));
  assert.ok(calls.every((call) => call.options.messages[1].content.includes("فقط JSON خام مطابق schema")));
  assert.deepEqual(calls.map((call) => call.model).sort(), [
    "@cf/google/gemma-4-26b-a4b-it", "@cf/qwen/qwen3.8-27b", "@cf/zai-org/glm-4.7-flash"
  ].sort());
  assert.ok(panel.models.every((model) => model.review?.structured === true));
  assert.equal(panel.adjudication.valid_structured_reviews, 3);
  assert.equal(panel.valid_review_count, 3);
  assert.equal(panel.status, "healthy");
});

test("model JSON with extra keys or markdown wrappers is not counted as a structured vote", async () => {
  const invalid = [
    ' ```json\n{"stance":"SUPPORT","strongest_evidence":"شواهد","main_concern":"نگرانی","validation_step":"تکرار آزمون"}\n``` ',
    JSON.stringify({ stance: "SUPPORT", strongest_evidence: "شواهد", main_concern: "نگرانی", validation_step: "تکرار آزمون", extra: true }),
  ];
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: { async run(model) {
    return { response: model.includes("qwen") ? invalid[0] : invalid[1] };
  } } }, evaluateCouncilEvidence(base));
  assert.equal(panel.success_count, 3);
  assert.equal(panel.valid_review_count, 0);
  assert.ok(panel.models.every((model) => model.review?.structured === false));
  assert.equal(panel.status, "degraded");
});

test("two structured model replies never count as unanimous council approval", async () => {
  const valid = JSON.stringify({ stance: "SUPPORT", strongest_evidence: "شواهد کافی", main_concern: "ریسک باقی است",
    validation_step: "آزمون را ادامه بده" });
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: { async run(model) {
    return { response: model.includes("qwen") ? "پاسخ متنی بدون JSON" : valid };
  } } }, evaluateCouncilEvidence(base));
  assert.equal(panel.success_count, 3);
  assert.equal(panel.adjudication.valid_structured_reviews, 2);
  assert.equal(panel.valid_review_count, 2);
  assert.equal(panel.status, "degraded");
  assert.match(panel.adjudication.disagreement, /2 از ۳/);
});

test("Workers AI panel compacts large engine diagnostics before inference", async () => {
  const calls = [];
  const byPair = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ["PAIR" + i, { trades: i, detail: "x".repeat(300) }]));
  const report = {
    ...evaluateCouncilEvidence(base),
    engine_evidence: { baseline: { evaluations: 9000, trades: 45, profit_factor: 1.2, expectancy_r: 0.1, by_pair: byPair, by_reason: { huge: "x".repeat(10000) } } },
    oos_evidence: [{ id: 1, engine: "baseline", symbol: "BTCUSDTM", timeframe: "1h", status: "REJECTED",
      oos: { trades: 40, pf: 0.9, expectancy_r: -0.1, folds: [-0.1, 0.02, -0.2], expectancy_ci95: { lower: -0.3, upper: 0.1, n: 40 } },
      verdict: { bootstrap_p: 0.8, bootstrap_p_adjusted: 1 } }],
  };
  const panel = await runExternalPanel({
    AI_COUNCIL_EXTERNAL_ENABLED: "true",
    AI: { async run(model, options) { calls.push({ model, prompt: options.messages[1].content }); return { response: JSON.stringify({
      stance: "CONCERN", strongest_evidence: "نمونه OOS رد شده است", main_concern: "امیدریاضی منفی است", validation_step: "آزمون مستقل تکرار شود",
    }) }; } },
  }, report);
  assert.equal(calls.length, 3);
  assert.equal(panel.status, "healthy");
  assert.ok(calls.every((call) => call.prompt.includes('"profit_factor":1.2')));
  assert.ok(calls.every((call) => !call.prompt.includes('"by_pair"')));
  assert.ok(calls.every((call) => call.prompt.length < 12000));
});

test("Workers AI panel blocks oversized projected OOS evidence before any model call", async () => {
  let calls = 0;
  const oversizedOos = Array.from({ length: 16 }, (_, i) => ({
    id: i + 1, engine: "baseline", symbol: "X".repeat(1000), timeframe: "1h", status: "REJECTED",
    oos: { trades: 40, pf: 0.9, expectancy_r: -0.1, folds: [-0.1, 0.02, -0.2], expectancy_ci95: { lower: -0.3, upper: 0.1, n: 40 } },
    verdict: { bootstrap_p: 0.8, bootstrap_p_adjusted: 1 },
  }));
  const panel = await runExternalPanel({
    AI_COUNCIL_EXTERNAL_ENABLED: "true",
    AI: { async run() { calls += 1; return { response: "{}" }; } },
  }, { ...evaluateCouncilEvidence(base), oos_evidence: oversizedOos });
  assert.equal(panel.status, "blocked_payload_too_large");
  assert.equal(panel.success_count, 0);
  assert.equal(calls, 0);
});

test("Workers AI panel blocks legacy reports without an explicit evidence snapshot before inference", async () => {
  let calls = 0;
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: { async run() { calls += 1; return { response: "{}" }; } } },
    { ...evaluateCouncilEvidence(base), evidence_snapshot_at: null });
  assert.equal(panel.status, "blocked_missing_evidence_snapshot");
  assert.equal(panel.success_count, 0);
  assert.equal(calls, 0);
});

test("Workers AI panel blocks reports refreshed after their frozen evidence snapshot", async () => {
  let calls = 0;
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: { async run() { calls += 1; return { response: "{}" }; } } },
    { ...evaluateCouncilEvidence(base), evidence_snapshot_at: "2026-12-31T00:00:00.000Z", generated_at: "2026-12-31T00:10:00.000Z" });
  assert.equal(panel.status, "blocked_report_newer_than_evidence");
  assert.equal(panel.success_count, 0);
  assert.equal(calls, 0);
});

test("Workers AI panel fails closed when the AI binding is absent", async () => {
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true" }, evaluateCouncilEvidence(base));
  assert.equal(panel.status, "unavailable");
  assert.equal(panel.success_count, 0);
  assert.ok(panel.models.every((m) => m.status === "UNAVAILABLE"));
});


test("Workers AI panel stays paused until the free-tier gate is explicitly enabled", async () => {
  let calls = 0;
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "false", AI: { async run() { calls += 1; return { response: "نباید اجرا شود" }; } } }, evaluateCouncilEvidence(base));
  assert.equal(panel.status, "paused_free_tier_verification");
  assert.equal(panel.success_count, 0);
  assert.equal(calls, 0);
  assert.ok(panel.models.every((m) => m.status === "PAUSED"));
});

test("statistical adjudication requires same-symbol live/OOS evidence and paired bootstrap", () => {
  const pair = { trades: 55, profit_factor: 1.4, expectancy_r: 0.2 };
  const challengerPair = { trades: 55, profit_factor: 1.3, expectancy_r: 0.3, delta_expectancy_vs_baseline: 0.1 };
  const r = adjudicateResearch({
    baseline: { trades: 50, profit_factor: 1.4, expectancy_r: 0.2, by_pair: { "XBTUSDTM|1h": pair } },
    C_quant: { trades: 60, profit_factor: 0.8, expectancy_r: -0.1, delta_expectancy_vs_baseline: -0.3, by_pair: {} },
    A_math: { trades: 55, profit_factor: 1.3, expectancy_r: 0.1, delta_expectancy_vs_baseline: 0.05, by_pair: { "XBTUSDTM|1h": challengerPair } }
  }, [{ engine: "A_math", symbol: "XBTUSDTM", timeframe: "1h", status: "ELIGIBLE_FOR_SHADOW_PROMOTION",
    oos: { trades: 40, pf: 1.2, expectancy_r: 0.08, folds: [0.1, 0.04, 0.09],
      expectancy_ci95: { lower: 0.02, upper: 0.14 } },
    verdict: { bootstrap_p: 0.03, bootstrap_p_adjusted: 0.03, paired_vs_baseline: { ci95: [0.0001, 0.001] } } }], []);
  assert.equal(r.engines.C_quant.decision, "KEEP_SHADOW_AND_RESEARCH");
  assert.equal(r.engines.A_math.decision, "ELIGIBLE_FOR_OWNER_REVIEW");
  const mixed = adjudicateResearch({
    baseline: { trades: 50, profit_factor: 1.4, expectancy_r: 0.2, by_pair: { "ETHUSDTM|1h": pair } },
    A_math: { trades: 55, profit_factor: 1.3, expectancy_r: 0.1, delta_expectancy_vs_baseline: 0.05, by_pair: {} }
  }, [{ engine: "A_math", symbol: "XBTUSDTM", timeframe: "1h", status: "ELIGIBLE_FOR_SHADOW_PROMOTION",
    oos: { trades: 40, pf: 1.2, expectancy_r: 0.08, folds: [0.1, 0.04, 0.09], expectancy_ci95: { lower: 0.02, upper: 0.14 } },
    verdict: { bootstrap_p: 0.03, bootstrap_p_adjusted: 0.03, paired_vs_baseline: { ci95: [0.0001, 0.001] } } }], []);
  assert.equal(mixed.engines.A_math.decision, "OOS_VALIDATION_REQUIRED", "ETH live evidence cannot validate XBT OOS results");
  assert.match(r.policy, /فعال‌سازی خودکار ممنوع/);
});
test("OOS adjudication rejects missing fold evidence", () => {
  const r = adjudicateResearch({ A_math: { trades: 60, profit_factor: 1.4, expectancy_r: 0.2, delta_expectancy_vs_baseline: 0.1 } },
    [{ engine: "A_math", status: "ELIGIBLE_FOR_SHADOW_PROMOTION", oos: { trades: 60, pf: 1.4, expectancy_r: 0.2, folds: [] }, verdict: { bootstrap_p: 0.01 } }], []);
  assert.equal(r.engines.A_math.decision, "OOS_VALIDATION_REQUIRED");
});

test("existing saved model answers receive one-time deliberation backfill without new inference", () => {
  const prior = { engine_evidence: { C_quant: { trades: 45, profit_factor: 0.8, expectancy_r: -0.1, delta_expectancy_vs_baseline: -0.2 } },
    ai_panel: { status: "healthy", success_count: 1, models: [{ name: "Qwen 3.8 27B", status: "OK", finding: "داده‌ها نیازمند اعتبارسنجی بیشتر هستند." }] } };
  const next = backfillDeliberation(prior, []);
  assert.equal(next.ai_panel.models[0].review.stance, "NEUTRAL");
  assert.equal(next.ai_panel.adjudication.engines.C_quant.decision, "KEEP_SHADOW_AND_RESEARCH");
  assert.equal(prior.ai_panel.adjudication, undefined);
});

test("unstructured model prose is never counted as a valid council vote", () => {
  const prior = { engine_evidence: {}, ai_panel: { models: [
    { name: "Qwen 3.8 27B", status: "OK", finding: "قوی‌ترین شواهد: داده‌ها سالم هستند. مهم‌ترین نگرانی: نمونه کم است." },
    { name: "Google Gemma 4 26B", status: "OK", finding: "نگران هستم، لطفاً آزمون بیشتری انجام دهید." },
    { name: "Z.ai GLM 4.7 Flash", status: "OK", finding: "{\"stance\":\"CONCERN\"}" }
  ] } };
  const next = backfillDeliberation(prior, []);
  assert.equal(next.ai_panel.adjudication.valid_structured_reviews, 0);
  assert.deepEqual(next.ai_panel.adjudication.stance_counts, { SUPPORT: 0, CONCERN: 0, NEUTRAL: 0 });
  assert.match(next.ai_panel.adjudication.disagreement, /اجماع معتبر تشکیل نشد/);
  assert.ok(next.ai_panel.models.every((m) => m.review.structured === false));
});
test("deliberation backfill replaces legacy inferred votes even when an old adjudication exists", () => {
  const prior = { engine_evidence: {}, ai_panel: {
    adjudication: { model_reviews: 3, stance_counts: { SUPPORT: 0, CONCERN: 3, NEUTRAL: 0 }, disagreement: "old inferred stance" },
    models: [{ name: "Qwen 3.8 27B", status: "OK", finding: "نگران هستم، نمونه کافی نیست.",
      review: { stance: "CONCERN", strongest_evidence: "", main_concern: "نمونه", validation_step: "بررسی" } }]
  } };
  const next = backfillDeliberation(prior, []);
  assert.equal(next.ai_panel.models[0].review.structured, false);
  assert.equal(next.ai_panel.adjudication.valid_structured_reviews, 0);
  assert.match(next.ai_panel.adjudication.disagreement, /اجماع معتبر تشکیل نشد/);
});
test("complete structured model reviews are counted, but prose is not", () => {
  const prior = { engine_evidence: {}, ai_panel: { models: [
    { name: "Qwen 3.8 27B", status: "OK", finding: "{\"stance\":\"CONCERN\",\"strongest_evidence\":\"داده‌های بسته و معتبر\",\"main_concern\":\"نمونه محدود\",\"validation_step\":\"آزمون چندبخشی\"}" },
    { name: "Google Gemma 4 26B", status: "OK", finding: "{\"stance\":\"CONCERN\",\"strongest_evidence\":\"نمونه کافی نیست\",\"main_concern\":\"تعداد معاملات\",\"validation_step\":\"افزایش داده\"}" },
    { name: "Z.ai GLM 4.7 Flash", status: "OK", finding: "{\"stance\":\"NEUTRAL\",\"strongest_evidence\":\"گزارش موجود\",\"main_concern\":\"عدم قطعیت\",\"validation_step\":\"تکرار آزمون\"}" }
  ] } };
  const next = backfillDeliberation(prior, []);
  assert.equal(next.ai_panel.adjudication.valid_structured_reviews, 3);
  assert.equal(next.ai_panel.adjudication.stance_counts.CONCERN, 2);
  assert.equal(next.ai_panel.adjudication.stance_counts.NEUTRAL, 1);
});
test("new OOS evidence refreshes saved adjudication without additional model inference", () => {
  const prior = { engine_evidence: {
    baseline: { trades: 40, profit_factor: 1.2, expectancy_r: 0.1, by_pair: {} },
    A_math: { trades: 40, profit_factor: 1.1, expectancy_r: 0.05, delta_expectancy_vs_baseline: -0.05, by_pair: {} }
  }, oos_evidence: [], ai_panel: {
    adjudication: { valid_structured_reviews: 3, model_reviews: 3, stance_counts: { SUPPORT: 1, CONCERN: 1, NEUTRAL: 1 } },
    models: [
      { name: "Qwen 3.8 27B", status: "OK", finding: "", review: { stance: "SUPPORT", structured: true } },
      { name: "Google Gemma 4 26B", status: "OK", finding: "", review: { stance: "CONCERN", structured: true } },
      { name: "Z.ai GLM 4.7 Flash", status: "OK", finding: "", review: { stance: "NEUTRAL", structured: true } }
    ]
  } };
  const fresh = [{ id: 7, engine: "A_math", symbol: "XBTUSDTM", timeframe: "1h",
    status: "REJECTED", oos: { trades: 20, pf: 0.8, expectancy_r: -0.1, folds: [-0.1, -0.2],
      expectancy_ci95: { lower: -0.2, upper: 0.1 } }, verdict: { bootstrap_p_adjusted: 0.9 } }];
  const next = backfillDeliberation(prior, fresh, true);
  assert.equal(next.oos_evidence[0].id, 7);
  assert.equal(next.ai_panel.adjudication.engines.A_math.oos_pairs[0].symbol, "XBTUSDTM");
  assert.equal(next.ai_panel.adjudication.valid_structured_reviews, 3);
});
test("live safety refresh updates owner pause and autonomous status without changing model reviews", () => {
  const report = evaluateCouncilEvidence({ ...base, paused: true, trades: 45, expectancy_r: 0.2 });
  report.ai_panel = { success_count: 3, valid_review_count: 3,
    adjudication: { baseline_oos_pairs: [{ decision: "BASELINE_PAIR_QUALIFIED" }] },
    models: [{ name: "Qwen 3.8 27B", status: "OK", review: { stance: "CONCERN" } }] };
  const state = { enabled: true, external_inference_enabled: true, last_report: report, autonomous_issuance_enabled: false };
  const refreshed = refreshCouncilSafetySnapshot(state, { paused: false, risk_pct: 1 }, true, 1790000001000);
  assert.equal(refreshed.autonomous_issuance_enabled, true);
  assert.equal(refreshed.last_report.gates.owner_pause_active, false);
  assert.equal(refreshed.last_report.seats.find((s) => s.id === "risk").status, "GUARDED");
  assert.equal(refreshed.last_report.ai_panel.models[0].review.stance, "CONCERN");
  const html = formatCouncilReport(refreshed);
  assert.match(html, /درگاه بررسی سه‌مدلی: <b>آماده بررسی نامزدهای واجد شرایط/);
  assert.match(html, /وضعیت صدور: <b>این گزارش مجوز صدور نیست/);
  assert.match(html, /مکث ایمنی مالک: <b>خاموش/);
  const unsafe = refreshCouncilSafetySnapshot(state, { paused: false, risk_pct: 1.5 }, true, 1790000002000);
  assert.equal(unsafe.last_report.gates.risk_safe, false);
  assert.equal(unsafe.last_report.seats.find((s) => s.id === "risk").status, "VETO_RISK_CONFIG");
});

test("research council displays normalized live cause families and rejection reasons", () => {
  const engine_stats = { engines: {
    baseline: { evaluations: 100, trades: 40, profit_factor: 0.9, expectancy_r: -0.02 },
    C_quant: {
      evaluations: 1000, trades: 35, profit_factor: 0.7, expectancy_r: -0.12,
      by_trade_reason_family: { momentum_continuation: { trades: 20, profit_factor: 0.8, expectancy_r: -0.08 } },
      by_rejection_reason_family: { quant_setup_not_found: { evaluations: 900, trades: 0 } }
    }
  }};
  const report = evaluateCouncilEvidence({ ...base, engine_stats });
  const html = formatCouncilReport({ enabled: true, mode: "local-only", provider_status: "3/3 پاسخ؛ 0/3 رأی ساختاریافته معتبر", last_report: report });
  assert.match(html, /momentum_continuation/);
  assert.match(html, /quant_setup_not_found/);
  assert.match(html, /0\/3 رأی ساختاریافته معتبر/);
});

test("Workers AI JSON schema object payloads are normalized into valid reviews", async () => {
  const response = { stance: "NEUTRAL", strongest_evidence: "چهار بخش OOS بررسی شد",
    main_concern: "فاصله اطمینان هنوز صفر را دربرمی‌گیرد", validation_step: "نمونه مستقل را افزایش بده" };
  const sourceReport = { ...evaluateCouncilEvidence(base), evidence_snapshot_at: "2026-12-31T01:02:59.000Z", generated_at: "2026-12-31T01:03:02.029Z" };
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: { async run() { return { response }; } } }, sourceReport);
  assert.equal(panel.valid_review_count, 3);
  assert.equal(panel.evidence_snapshot_at, "2026-12-31T01:02:59.000Z");
  assert.ok(panel.models.every((model) => model.review.structured === true));
});


test("live shadow qualification names only non-baseline engines meeting all three aggregate gates", () => {
  const report = evaluateCouncilEvidence({ ...base, engine_stats: {
    days: 90, window_start: "2026-10-02T00:00:00.000Z", as_of: "2026-12-31T12:00:00.000Z",
    cohort: "shadow_rows_created_within_window",
    engines: {
      baseline: { trades: 37, profit_factor: 2.34, expectancy_r: 0.392 },
      A_math: { trades: 154, profit_factor: 1.08, expectancy_r: 0.02, delta_expectancy_vs_baseline: -0.01 },
      B_smc: { trades: 199, profit_factor: 1.01, expectancy_r: 0.004, delta_expectancy_vs_baseline: 0.001 },
      C_quant: { trades: 55, profit_factor: 0.75, expectancy_r: -0.115 },
      D_orderflow: { trades: 310, profit_factor: 0.79, expectancy_r: -0.111 },
      E_mtf: { trades: 62, profit_factor: 0.95, expectancy_r: -0.028 },
      center: { trades: 3, profit_factor: 1.12, expectancy_r: 0.043 },
    }
  }});
  assert.deepEqual(report.preliminary_live_shadow_screen_passes, ["B_smc"]);
  assert.match(report.seats.find((s) => s.id === "skeptic").finding, /غربال مقدماتی زنده/);
  assert.equal(report.engine_evidence_scope.days, 90);
  assert.equal(report.engine_evidence_scope.cohort, "shadow_rows_created_within_window");
});

test("research signal issuance is reported separately from closed research outcomes", () => {
  const report = evaluateCouncilEvidence({ ...base, trades: 43, signals_issued_90d: 87, active_signals: 2 });
  assert.equal(report.metrics.trades, 43);
  assert.equal(report.metrics.signals_issued_90d, 87);
  assert.equal(report.metrics.signals_active_now, 2);
});

test("baseline OOS qualification is visible per symbol and timeframe", () => {
  const r = adjudicateResearch({
    baseline: { by_pair: { "BNBUSDTM|1h": { trades: 40, profit_factor: 1.2, expectancy_r: 0.1 } } },
  }, [{
    id: 1, engine: "baseline", symbol: "BNBUSDTM", timeframe: "1h",
    status: "ELIGIBLE_FOR_SHADOW_PROMOTION",
    oos: { trades: 31, pf: 2.19, expectancy_r: 0.3599, folds: [0.2, 0.3, 0.4], expectancy_ci95: { lower: 0.0688, upper: 0.6771 } },
    verdict: { bootstrap_p: 0.0076 }
  }], []);
  assert.equal(r.baseline_oos_pairs.length, 1);
  assert.equal(r.baseline_oos_pairs[0].decision, "BASELINE_PAIR_QUALIFIED");
  assert.equal(r.baseline_oos_pairs[0].symbol, "BNBUSDTM");
});

test("external council receives a bounded recent OOS sample and records omitted rows", async () => {
  const prompts = [];
  const evidence = Array.from({ length: 22 }, (_, i) => ({
    id: i + 1, engine: i % 2 ? "A_math" : "baseline", symbol: `COIN${String(i).padStart(2, "0")}USDTM`,
    timeframe: "1h", status: "REJECTED",
    oos: { trades: 40, pf: 0.8, expectancy_r: -0.1, folds: [-0.1, -0.2, -0.1],
      expectancy_ci95: { lower: -0.2, upper: 0.01, n: 40 } },
    verdict: { bootstrap_p: 0.9, bootstrap_p_adjusted: 1 }
  }));
  const report = { ...evaluateCouncilEvidence(base), oos_evidence: evidence };
  const panel = await runExternalPanel({ AI_COUNCIL_EXTERNAL_ENABLED: "true", AI: {
    async run(_model, input) {
      prompts.push(input.messages[1].content);
      return { response: { stance: "CONCERN", strongest_evidence: "نمونه محدود", main_concern: "عدم قطعیت", validation_step: "تکرار آزمون" } };
    }
  } }, report);
  assert.equal(panel.valid_review_count, 3);
  assert.match(prompts[0], /COIN21USDTM/);
  assert.match(prompts[0], /"oos_reports_included":\d+/);
  assert.match(prompts[0], /"oos_reports_omitted":\d+/);
  assert.ok(prompts[0].length < 12000);
  assert.match(prompts[0], /bounded_recent_sample/);
});


test("healthy model panel is not presented as candidate-ready without a qualified baseline pair", () => {
  const report = evaluateCouncilEvidence({ ...base, trades: 45, expectancy_r: 0.2, paused: false });
  report.ai_panel = { success_count: 3, valid_review_count: 3, adjudication: { baseline_oos_pairs: [] }, models: [] };
  const html = formatCouncilReport({
    enabled: true, external_inference_enabled: true, autonomous_issuance_enabled: true,
    mode: "cloudflare-workers-ai", provider_status: "3/3 پاسخ؛ 3/3 رأی معتبر", last_report: report
  });
  assert.match(html, /مدل‌ها سالم‌اند؛ در انتظار Baseline واجد OOS و نمونه زنده هم‌نماد/);
  assert.doesNotMatch(html, /آماده بررسی نامزدهای واجد شرایط/);
});


test("OOS report distinguishes standalone positive edge from rejection versus Baseline", () => {
  const report = evaluateCouncilEvidence(base);
  report.ai_panel = {
    checked_at: "2026-12-31T12:12:14.660Z",
    evidence_snapshot_at: "2026-12-31T01:03:02.029Z",
    adjudication: {
      valid_structured_reviews: 3, stance_counts: { SUPPORT: 0, CONCERN: 3, NEUTRAL: 0 },
      disagreement: "اختلاف صریح در برچسب موضع شناسایی نشد.", oos_report_count: 35,
      oos_status_counts: { REJECTED: 30, INSUFFICIENT_SAMPLE: 5 },
      engines: { center: { decision: "INSUFFICIENT_LIVE_SAMPLE", live_trades: 3, oos_pairs: [{
        symbol: "BNBUSDTM", timeframe: "1h", oos_status: "REJECTED", oos_trades: 31,
        oos_pf: 2.19, oos_expectancy_r: 0.3599,
        expectancy_ci95: { lower: 0.0688, upper: 0.6771 },
        bootstrap_p_adjusted: 0.0456, edge_proven: true,
        paired_vs_baseline: { ci95: [-0.000154, 0.009005] },
        rejection_reasons: ["paired same-candle block-bootstrap does not prove positive edge over baseline"],
        live_trades: 0, decision: "KEEP_SHADOW_AND_RESEARCH"
      }] } }
    }, models: []
  };
  const html = formatCouncilReport({ enabled: true, mode: "cloudflare-workers-ai", last_cycle_at: "2026-12-31T01:03:02.029Z", last_report: report });
  assert.match(html, /زمان مبنای شواهد مدل‌ها: 2026-12-31T01:03:02.029Z/);
  assert.match(html, /آخرین تحلیل مستقل مدل‌ها: 2026-12-31T12:12:14.660Z/);
  assert.match(html, /لبه مستقل مثبت گزارش شده/);
  assert.match(html, /CI اختلاف با پایه \[-0.000154, 0.009005\]/);
  assert.match(html, /paired same-candle block-bootstrap does not prove positive edge over baseline/);
  assert.match(html, /REJECTED یعنی شروط ارتقا/);
});


test("missing model evidence snapshot is never replaced with a newer aggregate report timestamp", () => {
  const report = { ...evaluateCouncilEvidence(base), generated_at: "2026-12-31T12:38:19.242Z", ai_panel: {
    success_count: 3, valid_review_count: 3, checked_at: "2026-12-31T12:12:14.660Z", evidence_snapshot_at: null, models: []
  } };
  const html = formatCouncilReport({ enabled: true, mode: "cloudflare-workers-ai", last_cycle_at: "2026-12-31T01:03:02.029Z", last_report: report });
  assert.match(html, /زمان مبنای شواهد مدل‌ها: نامشخص؛ زمان snapshot مدل‌ها ثبت نشده است/);
  assert.match(html, /آخرین به‌روزرسانی گزارش تجمیعی: 2026-12-31T12:38:19.242Z/);
  assert.doesNotMatch(html, /زمان مبنای شواهد مدل‌ها: 2026-12-31T12:38:19.242Z/);
});


test("council warns when aggregate evidence is newer than the last model review", () => {
  const report = { ...evaluateCouncilEvidence(base), generated_at: "2026-12-31T12:38:19.242Z", ai_panel: {
    checked_at: "2026-12-31T12:12:14.660Z", evidence_snapshot_at: null, models: []
  } };
  const html = formatCouncilReport({ enabled: true, mode: "cloudflare-workers-ai", last_report: report });
  assert.match(html, /گزارش تجمیعی پس از آخرین تحلیل مدل‌ها تازه‌سازی شده است/);
  assert.match(html, /پاسخ مدل‌ها لزوماً این نسخهٔ جدید را پوشش نمی‌دهند/);
});

test("council separately warns when only the live data-health snapshot is newer than model review", () => {
  const report = { ...evaluateCouncilEvidence(base), generated_at: "2026-12-31T12:00:00.000Z",
    data_status_refreshed_at: "2026-12-31T12:45:00.000Z",
    ai_panel: { checked_at: "2026-12-31T12:30:00.000Z", evidence_snapshot_at: "2026-12-31T12:00:00.000Z", models: [] } };
  const html = formatCouncilReport({ enabled: true, mode: "cloudflare-workers-ai", last_report: report });
  assert.doesNotMatch(html, /گزارش تجمیعی پس از آخرین تحلیل مدل‌ها تازه‌سازی شده است/);
  assert.match(html, /وضعیت سلامت داده پس از آخرین تحلیل مدل‌ها به‌روزرسانی شده است/);
  assert.match(html, /پاسخ مدل‌ها لزوماً این وضعیت جدید را پوشش نمی‌دهند/);
});

test("council does not warn when the model review is at least as recent as the aggregate report", () => {
  const report = { ...evaluateCouncilEvidence(base), generated_at: "2026-12-31T12:38:19.242Z", ai_panel: {
    checked_at: "2026-12-31T12:38:19.242Z", evidence_snapshot_at: "2026-12-31T12:38:19.242Z", models: []
  } };
  const html = formatCouncilReport({ enabled: true, mode: "cloudflare-workers-ai", last_report: report });
  assert.doesNotMatch(html, /گزارش تجمیعی پس از آخرین تحلیل مدل‌ها تازه‌سازی شده است/);
});

test("Workers AI panel samples bounded recent OOS evidence instead of exceeding the model payload limit", async () => {
  const calls = [];
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: 60 - i, engine: i % 3 === 0 ? "baseline" : "C_quant", symbol: "SYMBOL" + i + "USDTM",
    timeframe: "1h", status: "REJECTED",
    oos: { trades: 40, pf: 0.9, expectancy_r: -0.1, folds: [-0.1, 0.02, -0.2],
      expectancy_ci95: { lower: -0.3, upper: 0.1, n: 40 } },
    verdict: { bootstrap_p: 0.8, bootstrap_p_adjusted: 1 },
  }));
  const report = { ...evaluateCouncilEvidence(base), oos_evidence: rows };
  const panel = await runExternalPanel({
    AI_COUNCIL_EXTERNAL_ENABLED: "true",
    AI: { async run(model, options) {
      calls.push(options.messages[1].content);
      return { response: JSON.stringify({ stance: "CONCERN", strongest_evidence: "نمونه محدود", main_concern: "شواهد کامل نیست", validation_step: "گزارش کامل محلی بررسی شود" }) };
    } },
  }, report);
  assert.equal(calls.length, 3);
  assert.equal(panel.status, "healthy");
  assert.ok(calls.every((prompt) => prompt.length < 12000));
  assert.ok(calls.every((prompt) => prompt.includes('"oos_reports_included":')));
  assert.ok(calls.every((prompt) => prompt.includes('"oos_reports_omitted":')));
  assert.ok(calls.every((prompt) => !prompt.includes('"oos_reports_omitted":0')));
  assert.ok(calls.every((prompt) => prompt.includes("bounded_recent_sample")));
});

test("payload-blocked council panel retries promptly but no more than every ten minutes", () => {
  const state = { last_report: { ai_panel: { status: "blocked_payload_too_large", models: [] } } };
  assert.equal(councilPanelNeedsRetry(state, 1000000), true);
  const retried = { ...state, last_payload_retry_at: new Date(1000000).toISOString() };
  assert.equal(councilPanelNeedsRetry(retried, 1000000 + 9 * 60 * 1000), false);
  assert.equal(councilPanelNeedsRetry(retried, 1000000 + 10 * 60 * 1000), true);
  assert.equal(councilPanelNeedsRetry({ last_report: { ai_panel: { status: "healthy" } } }, 2000000), false);
});
