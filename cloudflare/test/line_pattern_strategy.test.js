import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { entryQualityFeatures, entryQualityRejections } from "../src/line_pattern_backtest.js";
import {
  DEFAULT_LINE_PATTERN_CONFIG, atr14, confirmedPivots, findPatternMatches,
  pearson, zscore, analyzeLinePattern, patternPathCorrelation, validateLinePatternConfig, calculateNetRR,
  projectedTargetFromMatches,
} from "../src/line_pattern_strategy.js";

function candles(n = 3000) {
  const out = [];
  let close = 100;
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i * 0.13) * 1.8 + Math.sin(i * 0.031) * 3;
    close = 100 + wave + i * 0.002;
    out.push({ ts: i * 60000, open: close - 0.15, high: close + 0.8, low: close - 0.8, close, volume: 100 + (i % 17) });
  }
  return out;
}

test("z-score uses log prices and Pearson recognises identical shapes", () => {
  const a = zscore([100, 101, 102, 103, 104]);
  const b = zscore([200, 202, 204, 206, 208]);
  assert.ok(a && b);
  assert.ok(Math.abs(pearson(a, b) - 1) < 1e-10);
});

test("confirmed pivots exclude the unconfirmed right edge", () => {
  const cs = [
    { high: 1, low: 0 }, { high: 2, low: -1 }, { high: 8, low: -2 },
    { high: 3, low: -1 }, { high: 2, low: 0 }, { high: 7, low: -3 },
    { high: 2, low: -1 },
  ];
  const p = confirmedPivots(cs, 2, 2);
  assert.ok(p.highs.some((x) => x.idx === 2));
  assert.ok(!p.highs.some((x) => x.idx === 5));
});

test("ATR is based on true range and returns null for insufficient candles", () => {
  assert.equal(atr14(candles(10)), null);
  assert.ok(atr14(candles(30)) > 0);
});

test("pattern matches are historical, non-overlapping and end before the query", () => {
  const cs = candles(3000);
  const c = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 0.0, matchCount: 20 };
  const result = findPatternMatches(cs, c);
  assert.ok(result.matches.length > 0);
  const queryStart = cs.length - c.patternBars;
  for (const m of result.matches) {
    assert.ok(m.end < queryStart);
    assert.ok(m.continuationEnd < queryStart);
  }
  const sorted = result.matches.slice().sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].start >= sorted[i - 1].end + 1);
});

test("historical matches never cross a missing-candle gap", () => {
  const cs = candles(3000);
  for (let i = 1500; i < cs.length; i++) cs[i].ts += 60000;
  const result = findPatternMatches(cs, { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 0, matchCount: 20 });
  assert.ok(result.matches.length > 0);
  for (const match of result.matches) {
    assert.ok(!(match.start < 1500 && match.continuationEnd >= 1500));
  }
});

test("current query window with a missing candle is rejected", () => {
  const cs = candles(3000);
  for (let i = 2970; i < cs.length; i++) cs[i].ts += 60000;
  const result = findPatternMatches(cs, { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 0 });
  assert.equal(result.matches.length, 0);
  assert.match(result.reason, /query window contains candle gap/);
});

test("optimized rolling correlation matches the reference z-score/Pearson calculation", () => {
  const cs = candles(3000);
  const c = { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 0, matchCount: 20 };
  const result = findPatternMatches(cs, c);
  assert.ok(result.matches.length > 0);
  const m = result.matches[0];
  const query = zscore(cs.slice(-c.patternBars).map((x) => x.close));
  const candidate = zscore(cs.slice(m.start, m.start + c.patternBars).map((x) => x.close));
  assert.ok(Math.abs(m.similarity - pearson(query, candidate)) < 1e-9);
  assert.equal(m.path.length, c.projectionBars + 1);
});


test("robust target projection uses a conservative quantile across all dominant matches", () => {
  const matches = [
    { direction: "LONG", similarity: 0.80, path: [1, 1.02, 1.05] },
    { direction: "LONG", similarity: 0.85, path: [1, 1.03, 1.10] },
    { direction: "LONG", similarity: 0.99, path: [1, 1.04, 1.50] }, // isolated extreme must not set the target
    { direction: "SHORT", path: [1, 0.90, 0.80] },
    { direction: "SHORT", path: [1, 0.88, 0.84] },
  ];
  const target = projectedTargetFromMatches(matches, 100, "LONG", 0.35);
  assert.ok(target > 105 && target < 110);
  assert.ok(target < 150);
  const short = projectedTargetFromMatches(matches, 100, "SHORT", 0.35);
  assert.ok(short > 80 && short < 90);
  const legacy = projectedTargetFromMatches(matches, 100, "LONG", 0.35, "legacy_best_match");
  assert.equal(legacy, 150);
  assert.equal(projectedTargetFromMatches([], 100, "LONG", 0.35), null);
  assert.equal(projectedTargetFromMatches(matches, 100, "LONG", 0.01), null);
});

test("production default preserves legacy target projection; robust mode is explicit opt-in", () => {
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.targetProjectionMode, "legacy_best_match");
  assert.equal(validateLinePatternConfig({ targetProjectionMode: "robust_quantile" }).targetProjectionMode, "robust_quantile");
});

test("target projection percentile is bounded and defaults to a conservative lower quantile", () => {
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.targetProjectionPercentile, 0.35);
  assert.equal(validateLinePatternConfig({ targetProjectionPercentile: 0.5 }).targetProjectionPercentile, 0.5);
  assert.equal(validateLinePatternConfig({ targetProjectionMode: "legacy_best_match" }).targetProjectionMode, "legacy_best_match");
  assert.throws(() => validateLinePatternConfig({ targetProjectionMode: "optimistic" }), /targetProjectionMode/);
  assert.throws(() => validateLinePatternConfig({ targetProjectionPercentile: 0.01 }), /percentage/);
  assert.throws(() => validateLinePatternConfig({ targetProjectionPercentile: 0.99 }), /percentage/);
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.maxTargetRR, null);
  assert.equal(validateLinePatternConfig({ maxTargetRR: 3 }).maxTargetRR, 3);
  assert.equal(validateLinePatternConfig({ maxTargetRR: 4.5 }).maxTargetRR, 4.5);
  assert.throws(() => validateLinePatternConfig({ maxTargetRR: 2 }), /maxTargetRR/);
  assert.throws(() => validateLinePatternConfig({ maxTargetRR: 21 }), /maxTargetRR/);
});

test("all setup target fallbacks use the current robust projection helper", () => {
  const source = readFileSync(new URL("../src/line_pattern_strategy.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bprojectedTarget\s*\(/);
  assert.match(source, /projectedTargetFromMatches\(patterns\.matches/);
});

test("strategy ignores forming candles and requires configured closed history", () => {
  const cs = candles(3001);
  const now = cs[3000].ts + 30000;
  const r = analyzeLinePattern(cs, { ...DEFAULT_LINE_PATTERN_CONFIG, minSimilarity: 0 }, now);
  assert.equal(r.candles, 3000);
  const short = analyzeLinePattern(cs.slice(0, 1000), DEFAULT_LINE_PATTERN_CONFIG, now);
  assert.equal(short.signal, null);
  assert.match(short.reason, /need 3000 closed candles/);
});

test("setup analysis returns explicit rejection diagnostics when no setup qualifies", () => {
  const cs = candles(3000);
  const now = cs[cs.length - 1].ts + 60000;
  const result = analyzeLinePattern(cs, {
    ...DEFAULT_LINE_PATTERN_CONFIG,
    minSimilarity: 0,
    minMatches: 1,
    dominancePct: 0,
  }, now);
  assert.ok(Array.isArray(result.setupRejections));
  if (!result.signal) assert.ok(result.setupRejections.length > 0);
  for (const rejection of result.setupRejections) {
    assert.ok(["A", "B"].includes(rejection.setup));
    assert.ok(typeof rejection.code === "string" && rejection.code.length > 0);
  }
});

test("path correlation rejects incomplete realised path and scores aligned paths", () => {
  const scenario = { path: Array.from({ length: 201 }, (_, i) => Math.exp(i * 0.001 + Math.sin(i * 0.3) * 0.0002)) };
  assert.equal(patternPathCorrelation(scenario, candles(5), 10), null);
  const actual = Array.from({ length: 11 }, (_, i) => ({ close: 100 * scenario.path[i] }));
  assert.ok(patternPathCorrelation(scenario, actual, 10) > 0.99);
});

test("all numeric thresholds and score weights are configurable but constrained", () => {
  const c = validateLinePatternConfig({
    invalidationBars: 20, invalidationCorrelation: 0.25,
    scoreWeightSimilarity: 35, scoreWeightDominance: 25, scoreWeightTouches: 20, scoreWeightRR: 20,
    touchScoreCap: 8, backtestStepBars: 15,
  });
  assert.equal(c.invalidationBars, 20);
  assert.equal(c.scoreWeightSimilarity, 35);
  assert.equal(c.backtestStepBars, 15);
  assert.equal(c.refreshSymbolsPerTick, 4);
  assert.equal(c.maxSignalDelayBars, 15);
  assert.throws(() => validateLinePatternConfig({ scoreWeightRR: 21 }), /sum to 100/);
  assert.throws(() => validateLinePatternConfig({ invalidationBars: 201 }), /cannot exceed projectionBars/);
});

test("default configuration requires all 20 requested non-overlapping matches", () => {
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.matchCount, 20);
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.minMatches, 10);
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.minSimilarity, 0.65);
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.backtestDecisionsPerTick, 3);
});

test("configuration validation prevents impossible or unsafe ranges", () => {
  assert.throws(() => validateLinePatternConfig({ historyBars: 200 }), /historyBars/);
  assert.throws(() => validateLinePatternConfig({ minSimilarity: 1.5 }), /percentage/);
  assert.throws(() => validateLinePatternConfig({ minNetRR: 0 }), /greater than zero/);
});


test("net RR includes fee, slippage and direction-aware funding estimate", () => {
  const base = { ...DEFAULT_LINE_PATTERN_CONFIG, takerFee: 0.0006, slippageBps: 3, fundingRate: 0 };
  const longNoFunding = calculateNetRR("LONG", 100, 98, 106, base, 8);
  const longPayFunding = calculateNetRR("LONG", 100, 98, 106, { ...base, fundingRate: 0.001 }, 8);
  const shortReceiveFunding = calculateNetRR("SHORT", 100, 102, 94, { ...base, fundingRate: 0.001 }, 8);
  assert.ok(longPayFunding < longNoFunding);
  assert.ok(shortReceiveFunding > longNoFunding);
  assert.ok(longNoFunding > 0);
});

test("new scan fairness settings reject unsafe values", () => {
  assert.throws(() => validateLinePatternConfig({ refreshSymbolsPerTick: 9 }), /refreshSymbolsPerTick/);
  assert.throws(() => validateLinePatternConfig({ maxSignalDelayBars: 61 }), /maxSignalDelayBars/);
  assert.throws(() => validateLinePatternConfig({ backtestDecisionsPerTick: 6 }), /backtestDecisionsPerTick/);
});


test("line-pattern config rejects unsupported timeframe names", () => {
  for (const timeframe of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
    assert.throws(() => validateLinePatternConfig({ timeframe }), /unsupported timeframe/);
  }
});

test("configuration caps prevent Worker CPU and exchange-request exhaustion", () => {
  assert.throws(() => validateLinePatternConfig({ historyBars: 6001 }), /historyBars cannot exceed 6000/);
  assert.throws(() => validateLinePatternConfig({ backtestBars: 7001 }), /backtestBars cannot exceed 7000/);
  assert.throws(() => validateLinePatternConfig({ patternBars: 9 }), /patternBars must be between 10 and 200/);
  assert.throws(() => validateLinePatternConfig({ lineLookback: 1001 }), /lineLookback cannot exceed 1000/);
  assert.throws(() => validateLinePatternConfig({ minTouches: 1 }), /minTouches must be between 2 and 20/);
  assert.throws(() => validateLinePatternConfig({ stopBufferAtr: 5.1 }), /ATR multipliers cannot exceed 5/);
});

test("entry quality features are computed from closed history and filter rejects weak contexts", () => {
  const cs = candles(3000);
  const features = entryQualityFeatures(cs, "LONG");
  assert.ok(features);
  assert.ok(Number.isFinite(features.bodyFraction));
  assert.ok(Number.isFinite(features.directionalCloseLocation));
  assert.ok(Number.isFinite(features.extensionAtr));
  assert.ok(Number.isFinite(features.momentum3Atr));
  assert.ok(features.volumeRatio > 0);
  const rejected = entryQualityRejections(features, {
    requireTrendAlignment: true, minBodyFraction: 1.01,
    minDirectionalCloseLocation: 1.01, maxExtensionAtr: 0.001,
    minVolumeRatio: 100, minMomentumAtr: 100,
  });
  assert.ok(rejected.length >= 4);
  assert.deepEqual(entryQualityRejections(features, null), []);
  assert.deepEqual(entryQualityRejections(null, { requireTrendAlignment: true }), ["quality_features_unavailable"]);
});


test("reverse-historical mode mirrors every historical continuation instead of relabelling outcomes", () => {
  const cs = candles(3000);
  const now = cs[cs.length - 1].ts + 60000;
  const config = {
    ...DEFAULT_LINE_PATTERN_CONFIG,
    minSimilarity: 0,
    minMatches: 1,
    dominancePct: 0,
  };
  const normal = analyzeLinePattern(cs, { ...config, directionMode: "historical" }, now);
  const reversed = analyzeLinePattern(cs, { ...config, directionMode: "reverse_historical" }, now);
  assert.ok(normal.patterns?.matches?.length > 0);
  assert.equal(reversed.patterns.matches.length, normal.patterns.matches.length);
  for (let i = 0; i < normal.patterns.matches.length; i++) {
    const original = normal.patterns.matches[i];
    const mirrored = reversed.patterns.matches[i];
    assert.equal(mirrored.direction, original.direction === "LONG" ? "SHORT" : "LONG");
    assert.ok(Math.abs(mirrored.change - (1 / (1 + original.change) - 1)) < 1e-12);
    assert.equal(mirrored.path.length, original.path.length);
    for (let j = 0; j < original.path.length; j++) {
      assert.ok(Math.abs(mirrored.path[j] - 1 / original.path[j]) < 1e-12);
    }
  }
  assert.equal(reversed.patterns.dominant, normal.patterns.dominant === "LONG" ? "SHORT" : "LONG");
});
