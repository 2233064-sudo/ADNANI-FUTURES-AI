import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LINE_PATTERN_CONFIG, atr14, confirmedPivots, findPatternMatches,
  pearson, zscore, analyzeLinePattern, patternPathCorrelation, validateLinePatternConfig, calculateNetRR,
  findBreakRetest, findTrendlineRejection, patternChartUrl,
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

test("break-retest accepts a delayed retest while requiring a fresh directional close", () => {
  const support = { type: "support", touches: 3, levelAt: () => 100 };
  const short = Array.from({ length: 10 }, () => ({ open: 100, high: 100.5, low: 99.5, close: 100 }));
  short[3] = { open: 100.1, high: 100.2, low: 98.8, close: 99.0 };
  short[6] = { open: 99.2, high: 100.2, low: 98.9, close: 99.4 };
  short[9] = { open: 99.3, high: 99.6, low: 98.5, close: 98.7 };
  const config = { retestLookbackBars: 4, breakAtr: 0.1 };
  const result = findBreakRetest(short, [support], "SHORT", config, 1, 0.25);
  assert.equal(result.breakIndex, 3);
  assert.equal(result.retestIndex, 6);
  const invalid = short.map((x) => ({ ...x }));
  invalid[9] = { open: 99.3, high: 100.2, low: 98.5, close: 100.1 };
  assert.equal(findBreakRetest(invalid, [support], "SHORT", config, 1, 0.25), null);
});

test("break-retest supports the mirrored long setup", () => {
  const resistance = { type: "resistance", touches: 4, levelAt: () => 100 };
  const long = Array.from({ length: 10 }, () => ({ open: 100, high: 100.5, low: 99.5, close: 100 }));
  long[3] = { open: 100, high: 101.2, low: 99.9, close: 101.0 };
  long[6] = { open: 100.8, high: 101.1, low: 99.8, close: 100.2 };
  long[9] = { open: 100.7, high: 101.4, low: 100.5, close: 101.2 };
  const result = findBreakRetest(long, [resistance], "LONG", { retestLookbackBars: 4, breakAtr: 0.1 }, 1, 0.25);
  assert.equal(result.breakIndex, 3);
  assert.equal(result.retestIndex, 6);
});

test("trendline rejection accepts a recent touch followed by a fresh closed-candle confirmation", () => {
  const trend = { valueAt: () => 100 };
  const long = Array.from({ length: 10 }, () => ({ open: 100, high: 100.5, low: 99.5, close: 100 }));
  long[6] = { open: 100.1, high: 100.8, low: 99.8, close: 100.4 };
  long[9] = { open: 100.2, high: 101.1, low: 100.3, close: 100.8 };
  assert.deepEqual(findTrendlineRejection(long, trend, "LONG", 5, 0.25), {
    index: 6, value: 100, confirmationIndex: 9, barsSinceTouch: 3,
  });
  const unconfirmed = long.map((x) => ({ ...x }));
  unconfirmed[9] = { open: 100.8, high: 100.9, low: 100.1, close: 100.2 };
  assert.equal(findTrendlineRejection(unconfirmed, trend, "LONG", 5, 0.25), null);

  const short = Array.from({ length: 10 }, () => ({ open: 100, high: 100.5, low: 99.5, close: 100 }));
  short[6] = { open: 99.9, high: 100.2, low: 99.2, close: 99.6 };
  short[9] = { open: 99.8, high: 99.7, low: 99.0, close: 99.2 };
  assert.deepEqual(findTrendlineRejection(short, trend, "SHORT", 5, 0.25), {
    index: 6, value: 100, confirmationIndex: 9, barsSinceTouch: 3,
  });
});

test("Telegram pattern chart uses OHLC candles, projected path and risk/reward zones", () => {
  const cs = candles(240);
  const lines = { risingLow: null, fallingHigh: null, supports: [{ level: 95 }], resistances: [{ level: 110 }] };
  const patterns = { bullish: { path: Array.from({ length: 201 }, (_, i) => 1 + i * 0.001) }, bearish: null };
  const signal = { direction: "LONG", setup: "A", entry: 100, stopLoss: 98, takeProfit: 104, score: 80, netRR: 2 };
  const url = patternChartUrl(cs, lines, patterns, signal);
  assert.ok(url);
  assert.match(url, /version=4/);
  const config = JSON.parse(new URL(url).searchParams.get("c"));
  assert.equal(config.type, "candlestick");
  assert.ok(config.data.datasets.some((x) => x.label === "OHLC candles"));
  assert.ok(config.data.datasets.some((x) => x.label === "Bars Pattern projection"));
  assert.equal(config.data.datasets.find((x) => x.label === "Bars Pattern projection").data.length, 201);
  assert.ok(config.data.datasets.some((x) => x.label === "Volume"));
  assert.ok(config.options.plugins.annotation.annotations.riskZone);
  assert.ok(config.options.plugins.annotation.annotations.rewardZone);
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
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.retestLookbackBars, 5);
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.minSimilarity, 0.65);
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.backtestDecisionsPerTick, 3);
  assert.equal(DEFAULT_LINE_PATTERN_CONFIG.analysisSymbolsPerTick, 2);
});

test("configuration validation prevents impossible or unsafe ranges", () => {
  assert.throws(() => validateLinePatternConfig({ historyBars: 200 }), /historyBars/);
  assert.throws(() => validateLinePatternConfig({ minSimilarity: 1.5 }), /percentage/);
  assert.throws(() => validateLinePatternConfig({ minNetRR: 0 }), /greater than zero/);
  assert.throws(() => validateLinePatternConfig({ retestLookbackBars: 11 }), /cannot exceed 10/);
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
  assert.throws(() => validateLinePatternConfig({ analysisSymbolsPerTick: 5 }), /analysisSymbolsPerTick/);
  assert.throws(() => validateLinePatternConfig({ maxSignalDelayBars: 61 }), /maxSignalDelayBars/);
  assert.equal(validateLinePatternConfig({ backtestDecisionsPerTick: 10 }).backtestDecisionsPerTick, 10);
  assert.throws(() => validateLinePatternConfig({ backtestDecisionsPerTick: 11 }), /backtestDecisionsPerTick/);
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
