// Independent "Lines + Bars Pattern" research strategy.
// Uses closed OHLCV only. Historical match windows AND their continuations must end
// before the current 60-bar query window. No exchange calls or order execution here.

export const DEFAULT_LINE_PATTERN_CONFIG = Object.freeze({
  timeframe: "1m",
  historyBars: 3000,
  patternBars: 60,
  matchCount: 20,
  minSimilarity: 0.65,
  dominancePct: 0.60,
  projectionBars: 200,
  minMatches: 10,
  retestLookbackBars: 5,
  pivotLeft: 5,
  pivotRight: 5,
  lineLookback: 300,
  minTouches: 2,
  toleranceAtr: 0.25,
  breakAtr: 0.10,
  stopBufferAtr: 0.10,
  minNetRR: 2.5,
  minScore: 70,
  takerFee: 0.0006,
  slippageBps: 3,
  fundingRate: 0,
  backtestBars: 5000,
  backtestFolds: 4,
  backtestStepBars: 10,
  backtestDecisionsPerTick: 3,
  refreshSymbolsPerTick: 4,
  analysisSymbolsPerTick: 2,
  maxSignalDelayBars: 15,
  maxEntryDriftAtr: 0.25,
  invalidationBars: 10,
  invalidationCorrelation: 0.30,
  scoreWeightSimilarity: 40,
  scoreWeightDominance: 25,
  scoreWeightTouches: 15,
  scoreWeightRR: 20,
  touchScoreCap: 6,
});

const finite = (x) => Number.isFinite(Number(x));
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const mean = (a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const TF_MS = Object.freeze({ "1m": 60000, "5m": 300000, "15m": 900000, "30m": 1800000, "1h": 3600000, "2h": 7200000, "4h": 14400000, "8h": 28800000, "12h": 43200000, "1d": 86400000, "1w": 604800000 });
const tfMs = (tf) => { if (!Object.hasOwn(TF_MS, tf)) throw new Error(`unsupported timeframe ${tf}`); return TF_MS[tf]; };

export function validateLinePatternConfig(input = {}) {
  const c = { ...DEFAULT_LINE_PATTERN_CONFIG, ...input };
  if (!Object.hasOwn(TF_MS, c.timeframe)) throw new Error(`unsupported timeframe ${c.timeframe}`);
  const ints = ["historyBars", "patternBars", "matchCount", "projectionBars", "minMatches", "retestLookbackBars", "pivotLeft", "pivotRight", "lineLookback", "minTouches", "backtestBars", "backtestFolds", "backtestStepBars", "backtestDecisionsPerTick", "refreshSymbolsPerTick", "analysisSymbolsPerTick", "maxSignalDelayBars", "invalidationBars", "touchScoreCap"];
  for (const k of ints) if (!Number.isInteger(c[k]) || c[k] < 1) throw new Error(`invalid line-pattern config: ${k}`);
  if (c.historyBars < 3000 || c.historyBars < c.patternBars + c.projectionBars + 100) throw new Error("historyBars must be at least 3000 and cover pattern, continuation and line history");
  if (c.historyBars > 6000) throw new Error("historyBars cannot exceed 6000 (Worker request budget)");
  if (c.patternBars < 10 || c.patternBars > 200) throw new Error("patternBars must be between 10 and 200");
  if (c.projectionBars > 200) throw new Error("projectionBars cannot exceed 200");
  if (c.matchCount > 20) throw new Error("matchCount cannot exceed 20");
  if (c.pivotLeft > 20 || c.pivotRight > 20) throw new Error("pivot windows cannot exceed 20");
  if (c.lineLookback > 1000) throw new Error("lineLookback cannot exceed 1000");
  if (c.minTouches < 2 || c.minTouches > 20) throw new Error("minTouches must be between 2 and 20");
  if (c.backtestBars > 7000) throw new Error("backtestBars cannot exceed 7000 (KuCoin request budget)");
  if (c.refreshSymbolsPerTick > 8) throw new Error("refreshSymbolsPerTick cannot exceed 8");
  if (c.analysisSymbolsPerTick > 4) throw new Error("analysisSymbolsPerTick cannot exceed 4");
  if (c.maxSignalDelayBars > 60) throw new Error("maxSignalDelayBars cannot exceed 60");
  if (c.invalidationBars > c.projectionBars) throw new Error("invalidationBars cannot exceed projectionBars");
  if (c.backtestFolds < 2 || c.backtestFolds > 10) throw new Error("backtestFolds must be between 2 and 10");
  if (c.backtestStepBars > 60) throw new Error("backtestStepBars cannot exceed 60");
  if (c.backtestDecisionsPerTick > 10) throw new Error("backtestDecisionsPerTick cannot exceed 10");
  if (c.backtestBars < c.historyBars + c.backtestFolds * 50) throw new Error("backtestBars must include historyBars plus at least 50 OOS bars per fold");
  if (c.minMatches > c.matchCount) throw new Error("minMatches cannot exceed matchCount");
  if (c.retestLookbackBars > 10) throw new Error("retestLookbackBars cannot exceed 10");
  for (const k of ["minSimilarity", "dominancePct", "toleranceAtr", "breakAtr", "stopBufferAtr", "minNetRR", "minScore", "takerFee", "slippageBps", "invalidationCorrelation", "maxEntryDriftAtr", "scoreWeightSimilarity", "scoreWeightDominance", "scoreWeightTouches", "scoreWeightRR"]) {
    if (!finite(c[k]) || Number(c[k]) < 0) throw new Error(`invalid line-pattern config: ${k}`);
  }
  if (c.minSimilarity > 1 || c.dominancePct > 1 || c.minScore > 100 || c.invalidationCorrelation > 1) throw new Error("percentage threshold out of range");
  if (c.toleranceAtr > 5 || c.breakAtr > 5 || c.stopBufferAtr > 5) throw new Error("ATR multipliers cannot exceed 5");
  if (!finite(c.fundingRate)) throw new Error("invalid line-pattern config: fundingRate");
  if (c.minNetRR <= 0) throw new Error("minNetRR must be greater than zero");
  if (c.maxEntryDriftAtr <= 0) throw new Error("maxEntryDriftAtr must be greater than zero");
  if (c.takerFee > 0.05 || c.slippageBps > 1000 || Math.abs(c.fundingRate) > 0.1) throw new Error("fee, slippage or funding rate exceeds safety bounds");
  const scoreWeightSum = c.scoreWeightSimilarity + c.scoreWeightDominance + c.scoreWeightTouches + c.scoreWeightRR;
  if (Math.abs(scoreWeightSum - 100) > 1e-9) throw new Error("score weights must sum to 100");
  return c;
}

export function atr14(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) return null;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const p = candles[i - 1], c = candles[i];
    sum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  const a = sum / period;
  return a > 0 && finite(a) ? a : null;
}

export function confirmedPivots(candles, left = 5, right = 5) {
  const highs = [], lows = [];
  for (let i = left; i < candles.length - right; i++) {
    const h = candles[i].high, l = candles[i].low;
    let isHigh = true, isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (candles[j].high >= h) isHigh = false;
      if (candles[j].low <= l) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highs.push({ idx: i, ts: candles[i].ts, price: h, kind: "H" });
    if (isLow) lows.push({ idx: i, ts: candles[i].ts, price: l, kind: "L" });
  }
  return { highs, lows };
}

function clusterLevels(pivots, tolerance, kind, minTouches) {
  const sorted = pivots.slice().sort((a, b) => a.price - b.price);
  const groups = [];
  for (const p of sorted) {
    let g = groups.find((x) => Math.abs(p.price - x.mean) <= tolerance);
    if (!g) { g = { values: [], mean: p.price, kind }; groups.push(g); }
    g.values.push(p);
    g.mean = mean(g.values.map((x) => x.price));
  }
  return groups.filter((g) => g.values.length >= minTouches).map((g) => ({
    level: mean(g.values.map((x) => x.price)),
    touches: g.values.length,
    kind,
    firstIdx: Math.min(...g.values.map((x) => x.idx)),
    lastIdx: Math.max(...g.values.map((x) => x.idx)),
  })).sort((a, b) => a.level - b.level);
}

function lineFromPair(a, b, touches, tolerance, kind) {
  if (b.idx <= a.idx) return null;
  const slope = (b.price - a.price) / (b.idx - a.idx);
  if ((kind === "up" && slope <= 0) || (kind === "down" && slope >= 0)) return null;
  const intercept = a.price - slope * a.idx;
  const hits = touches.filter((p) => Math.abs(p.price - (slope * p.idx + intercept)) <= tolerance);
  if (hits.length < 2) return null;
  return { kind, slope, intercept, touches: hits.length, firstIdx: a.idx, lastIdx: b.idx, valueAt: (idx) => slope * idx + intercept };
}

function bestTrendline(pivots, kind, tolerance) {
  let best = null;
  for (let i = 0; i < pivots.length; i++) for (let j = i + 1; j < pivots.length; j++) {
    const l = lineFromPair(pivots[i], pivots[j], pivots, tolerance, kind);
    if (!l) continue;
    if (!best || l.touches > best.touches || (l.touches === best.touches && l.lastIdx > best.lastIdx)) best = l;
  }
  return best;
}

export function buildPriceLines(candles, config = DEFAULT_LINE_PATTERN_CONFIG) {
  const c = validateLinePatternConfig(config);
  const a = atr14(candles, 14);
  if (!a) return null;
  const start = Math.max(0, candles.length - c.lineLookback);
  const piv = confirmedPivots(candles, c.pivotLeft, c.pivotRight);
  const highs = piv.highs.filter((p) => p.idx >= start);
  const lows = piv.lows.filter((p) => p.idx >= start);
  const tol = c.toleranceAtr * a;
  const supports = clusterLevels(lows, tol, "support", c.minTouches);
  const resistances = clusterLevels(highs, tol, "resistance", c.minTouches);
  return {
    atr: a,
    tolerance: tol,
    pivots: { highs, lows },
    supports,
    resistances,
    risingLow: bestTrendline(lows, "up", tol),
    fallingHigh: bestTrendline(highs, "down", tol),
  };
}

export function zscore(values) {
  if (!values.length || values.some((x) => !finite(x) || Number(x) <= 0)) return null;
  const xs = values.map((x) => Math.log(Number(x))), m = mean(xs);
  const variance = mean(xs.map((x) => (x - m) ** 2));
  const sd = Math.sqrt(variance);
  if (sd < 1e-12) return null;
  return xs.map((x) => (x - m) / sd);
}

export function pearson(a, b) {
  if (!a || !b || a.length !== b.length || a.length < 2) return null;
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  const den = Math.sqrt(da * db);
  return den > 1e-12 ? clamp(num / den, -1, 1) : null;
}

/**
 * The query is the last N closed candles. A candidate is admitted only if its
 * entire forward continuation ends before the query starts. Candidate pattern
 * windows are stepped by patternBars, so the 20 selected pattern pieces cannot overlap.
 */
export function findPatternMatches(candles, config = DEFAULT_LINE_PATTERN_CONFIG) {
  const c = validateLinePatternConfig(config);
  if (candles.length < c.historyBars) return { matches: [], bullish: null, bearish: null, queryStart: null };
  const queryStart = candles.length - c.patternBars;
  // Match only continuous candle runs. Missing exchange candles are never fabricated:
  // a candidate is usable only when its pattern AND projected continuation are contiguous.
  const step = tfMs(c.timeframe);
  const segmentStart = new Int32Array(candles.length);
  for (let i = 0; i < candles.length; i++) {
    segmentStart[i] = i > 0 && candles[i].ts - candles[i - 1].ts === step ? segmentStart[i - 1] : i;
  }
  if (segmentStart[candles.length - 1] > queryStart) {
    return { matches: [], bullish: null, bearish: null, queryStart, reason: "query window contains candle gap" };
  }
  const queryLogs = candles.slice(queryStart).map((x) => Math.log(x.close));
  const queryMean = mean(queryLogs);
  const queryDev = queryLogs.map((x) => x - queryMean);
  const querySq = queryDev.reduce((sum, x) => sum + x * x, 0);
  if (!(querySq > 1e-12)) return { matches: [], bullish: null, bearish: null, queryStart };

  // Compute log prices and prefix moments once. Candidate correlations are then
  // O(patternBars) dot products without repeatedly allocating/z-scoring each window.
  const logs = candles.map((x) => Math.log(x.close));
  // A common offset leaves Pearson correlation unchanged and reduces cancellation
  // in the rolling variance calculation for high-priced, low-volatility markets.
  const logOrigin = logs[0] || 0;
  for (let i = 0; i < logs.length; i++) logs[i] -= logOrigin;
  const prefix = new Float64Array(logs.length + 1);
  const prefixSq = new Float64Array(logs.length + 1);
  for (let i = 0; i < logs.length; i++) {
    prefix[i + 1] = prefix[i] + logs[i];
    prefixSq[i + 1] = prefixSq[i] + logs[i] * logs[i];
  }

  const candidates = [];
  const n = c.patternBars;
  const maxStart = queryStart - n - c.projectionBars;
  for (let start = 0; start <= maxStart; start++) {
    const continuationEnd = start + n + c.projectionBars - 1;
    if (segmentStart[continuationEnd] > start) continue;
    const sumX = prefix[start + n] - prefix[start];
    const sumX2 = prefixSq[start + n] - prefixSq[start];
    const varianceSum = sumX2 - (sumX * sumX) / n;
    if (!(varianceSum > 1e-12)) continue;
    let dot = 0;
    for (let j = 0; j < n; j++) dot += queryDev[j] * logs[start + j];
    const similarity = clamp(dot / Math.sqrt(querySq * varianceSum), -1, 1);
    if (similarity < c.minSimilarity) continue;

    const base = candles[start + n - 1].close;
    const final = candles[start + n + c.projectionBars - 1].close;
    const change = final / base - 1;
    const direction = change > 0 ? "LONG" : change < 0 ? "SHORT" : "FLAT";
    if (direction === "FLAT") continue;
    candidates.push({
      start, end: start + n - 1, continuationEnd: start + n + c.projectionBars - 1,
      similarity, direction, change,
      sourceTs: candles[start].ts, endTs: candles[start + n + c.projectionBars - 1].ts,
    });
  }

  candidates.sort((a, b) => b.similarity - a.similarity || b.end - a.end);
  // Greedy highest-correlation selection with non-overlapping pattern windows.
  // Build the 200-bar projected path only for the final selected matches.
  const matches = [];
  for (const candidate of candidates) {
    if (matches.every((picked) => candidate.end < picked.start || candidate.start > picked.end)) {
      const base = candles[candidate.end].close;
      const path = [1];
      for (let i = candidate.end + 1; i <= candidate.continuationEnd; i++) path.push(candles[i].close / base);
      matches.push({ ...candidate, path });
    }
    if (matches.length >= c.matchCount) break;
  }

  const bulls = matches.filter((x) => x.direction === "LONG");
  const bears = matches.filter((x) => x.direction === "SHORT");
  const total = bulls.length + bears.length;
  const bullishPct = total ? bulls.length / total : 0;
  const bearishPct = total ? bears.length / total : 0;
  const bullish = bulls[0] || null, bearish = bears[0] || null;
  return {
    matches, bullish, bearish, bullishPct, bearishPct,
    dominant: bullishPct >= bearishPct ? "LONG" : "SHORT",
    dominance: Math.max(bullishPct, bearishPct), totalDirectional: total, queryStart,
  };
}

function nearestBelow(levels, price) { return levels.filter((x) => x.level < price).sort((a, b) => b.level - a.level)[0] || null; }
function nearestAbove(levels, price) { return levels.filter((x) => x.level > price).sort((a, b) => a.level - b.level)[0] || null; }
function recentExtreme(pivots, direction, fallback) {
  const p = pivots.slice(-12);
  if (!p.length) return fallback;
  return direction === "high" ? Math.max(...p.map((x) => x.price)) : Math.min(...p.map((x) => x.price));
}
export function calculateNetRR(direction, entry, sl, tp, c, holdingHours) {
  const feeSlip = c.takerFee + c.slippageBps / 10000;
  const cost = (a, b) => (a + b) * feeSlip;
  const signedFunding = (direction === "LONG" ? 1 : -1) * c.fundingRate * entry * holdingHours / 8;
  const reward = Math.abs(tp - entry) - cost(entry, tp) - signedFunding;
  const risk = Math.abs(entry - sl) + cost(entry, sl) + signedFunding;
  return risk > 0 ? reward / risk : 0;
}
function validLevels(direction, entry, sl, tp) {
  return direction === "LONG" ? sl < entry && entry < tp : tp < entry && entry < sl;
}

function projectedTarget(match, price, direction) {
  if (!match) return null;
  const vals = match.path.slice(1).map((x) => price * x);
  if (!vals.length) return null;
  return direction === "LONG" ? Math.max(...vals) : Math.min(...vals);
}

function scoreSignal(similarity, dominance, touches, rr, c) {
  const parts = {
    similarity: c.scoreWeightSimilarity * clamp(similarity, 0, 1),
    dominance: c.scoreWeightDominance * clamp(dominance, 0, 1),
    lineTouches: c.scoreWeightTouches * clamp(touches / c.touchScoreCap, 0, 1),
    riskReward: c.scoreWeightRR * clamp(rr / c.minNetRR, 0, 1),
  };
  return { score: Math.round(Object.values(parts).reduce((a, b) => a + b, 0) * 100) / 100, parts };
}

export function findBreakRetest(candles, candidates, direction, config, atr, tolerance) {
  const n = candles.length;
  if (n < 4) return null;
  const last = candles[n - 1];
  const directional = direction === "LONG" ? last.close > last.open : last.close < last.open;
  if (!directional) return null;
  const currentLookback = Math.max(2, n - config.retestLookbackBars - 1);
  for (const x of candidates) {
    const levelLast = Number(x.levelAt(n - 1));
    if (!finite(levelLast)) continue;
    const confirmed = direction === "LONG" ? last.close > levelLast : last.close < levelLast;
    if (!confirmed) continue;
    for (let retestIdx = n - 2; retestIdx >= currentLookback; retestIdx--) {
      const candle = candles[retestIdx];
      const levelRetest = Number(x.levelAt(retestIdx));
      if (!finite(levelRetest)) continue;
      const retested = direction === "LONG"
        ? candle.low <= levelRetest + tolerance && candle.close > levelRetest
        : candle.high >= levelRetest - tolerance && candle.close < levelRetest;
      if (!retested) continue;
      const firstBreak = Math.max(1, retestIdx - config.retestLookbackBars);
      for (let breakIdx = retestIdx - 1; breakIdx >= firstBreak; breakIdx--) {
        const levelBreak = Number(x.levelAt(breakIdx));
        if (!finite(levelBreak)) continue;
        const broke = direction === "LONG"
          ? candles[breakIdx].close > levelBreak + config.breakAtr * atr
          : candles[breakIdx].close < levelBreak - config.breakAtr * atr;
        if (broke) return {
          type: x.type, value: levelLast, touches: x.touches,
          breakIndex: breakIdx, retestIndex: retestIdx,
        };
      }
    }
  }
  return null;
}

export function findTrendlineRejection(candles, trend, direction, lookbackBars = 1, tolerance = 0) {
  if (!Array.isArray(candles) || candles.length < 2 || !trend || typeof trend.valueAt !== "function") return null;
  const n = candles.length, last = candles[n - 1];
  const lineNow = trend.valueAt(n - 1);
  const confirmed = direction === "LONG"
    ? last.close > lineNow && last.close > last.open
    : last.close < lineNow && last.close < last.open;
  if (!confirmed) return null;
  const window = Math.max(1, Math.min(10, Math.trunc(Number(lookbackBars) || 1)));
  const start = Math.max(0, n - window);
  for (let i = n - 1; i >= start; i--) {
    const candle = candles[i], level = trend.valueAt(i);
    const touched = direction === "LONG"
      ? candle.low <= level + tolerance && candle.close > level
      : candle.high >= level - tolerance && candle.close < level;
    if (touched) return { index: i, value: level, confirmationIndex: n - 1, barsSinceTouch: n - 1 - i };
  }
  return null;
}

function makeSetup(direction, type, candles, lines, patterns, c, diagnostics = []) {
  const reject = (code) => { diagnostics.push({ setup: type, direction, code }); return null; };
  const n = candles.length, last = candles[n - 1], prev = candles[n - 2], before = candles[n - 3];
  const entry = last.close, a = lines.atr, tol = lines.tolerance;
  const rising = lines.risingLow, falling = lines.fallingHigh;
  const support = nearestBelow(lines.supports, entry), resistance = nearestAbove(lines.resistances, entry);
  const dominantMatch = direction === "LONG" ? patterns.bullish : patterns.bearish;
  const trend = direction === "LONG" ? rising : falling;
  let sl = null, tp = null, touches = 0, reference = null;
  if (type === "A") {
    if (!trend) return reject("no_valid_trendline");
    const rejection = findTrendlineRejection(candles, trend, direction, c.retestLookbackBars, tol);
    if (!rejection) return reject("trendline_rejection_not_confirmed");
    const y = trend.valueAt(n - 1);
    if (direction === "LONG") {
      sl = recentExtreme(lines.pivots.lows, "low", Math.min(...candles.slice(-20).map((x) => x.low))) - c.stopBufferAtr * a;
      const opposing = falling?.valueAt(n - 1);
      tp = opposing && opposing > entry ? opposing : resistance?.level ?? projectedTarget(dominantMatch, entry, direction);
    } else {
      sl = recentExtreme(lines.pivots.highs, "high", Math.max(...candles.slice(-20).map((x) => x.high))) + c.stopBufferAtr * a;
      const opposing = rising?.valueAt(n - 1);
      tp = opposing && opposing < entry ? opposing : support?.level ?? projectedTarget(dominantMatch, entry, direction);
    }
    touches = trend.touches; reference = { type: "trendline", value: y, line: trend, touchIndex: rejection.index, barsSinceTouch: rejection.barsSinceTouch };
  } else {
    // A break can be followed by a retest several closed candles later; the final candle must still confirm direction.
    const candidates = direction === "LONG"
      ? [...lines.resistances.map((x) => ({ levelAt: () => x.level, touches: x.touches, type: "resistance" })), ...(falling ? [{ levelAt: (idx) => falling.valueAt(idx), touches: falling.touches, type: "falling_trendline" }] : [])]
      : [...lines.supports.map((x) => ({ levelAt: () => x.level, touches: x.touches, type: "support" })), ...(rising ? [{ levelAt: (idx) => rising.valueAt(idx), touches: rising.touches, type: "rising_trendline" }] : [])];
    reference = findBreakRetest(candles, candidates, direction, c, a, tol);
    if (!reference) return reject("break_retest_confirmation_missing");
    const reaction = candles.slice(reference.retestIndex);
    if (direction === "LONG") {
      sl = Math.min(...reaction.map((x) => x.low)) - c.stopBufferAtr * a;
      tp = resistance?.level ?? projectedTarget(dominantMatch, entry, direction);
    } else {
      sl = Math.max(...reaction.map((x) => x.high)) + c.stopBufferAtr * a;
      tp = support?.level ?? projectedTarget(dominantMatch, entry, direction);
    }
    touches = Number(reference.touches || 2);
  }
  if (!finite(tp) || !validLevels(direction, entry, sl, tp)) return reject("invalid_or_missing_target_stop");
  const holdHours = c.projectionBars * tfMs(c.timeframe) / 3600000;
  const rr = calculateNetRR(direction, entry, sl, tp, c, holdHours);
  if (!finite(rr) || rr < c.minNetRR) return reject("net_rr_below_minimum");
  const similarity = dominantMatch?.similarity ?? 0;
  const parts = scoreSignal(similarity, patterns.dominance, touches, rr, c);
  if (parts.score < c.minScore) return reject("score_below_minimum");
  return { direction, setup: type, entry, stopLoss: sl, takeProfit: tp, netRR: rr, score: parts.score, scoreParts: parts.parts,
    similarity, dominance: patterns.dominance, dominantPatterns: patterns.dominant, matchCount: patterns.matches.length,
    lineTouches: touches, reference, scenario: dominantMatch, barTime: last.ts };
}

export function analyzeLinePattern(inputCandles, inputConfig = {}, nowMs = Date.now()) {
  const c = validateLinePatternConfig(inputConfig);
  const step = tfMs(c.timeframe);
  const candles = inputCandles.filter((x) => x && finite(x.ts) && finite(x.close) && x.close > 0 && Number(x.ts) + step <= nowMs);
  if (candles.length < c.historyBars) return { signal: null, reason: `need ${c.historyBars} closed candles, have ${candles.length}`, candles: candles.length };
  const cs = candles.slice(-c.historyBars);
  const lines = buildPriceLines(cs, c);
  if (!lines) return { signal: null, reason: "ATR unavailable" };
  const patterns = findPatternMatches(cs, c);
  if (patterns.reason) return { signal: null, reason: patterns.reason, matches: patterns.matches.length };
  if (patterns.matches.length < c.minMatches || patterns.totalDirectional < c.minMatches) {
    return { signal: null, reason: "not enough historical matches", matches: patterns.matches.length, directionalMatches: patterns.totalDirectional, requiredMatches: c.minMatches };
  }
  if (patterns.dominance < c.dominancePct) return { signal: null, reason: "no dominant scenario", dominance: patterns.dominance };
  const direction = patterns.dominant;
  const setupRejections = [];
  const candidates = [makeSetup(direction, "A", cs, lines, patterns, c, setupRejections), makeSetup(direction, "B", cs, lines, patterns, c, setupRejections)].filter(Boolean);
  candidates.sort((a, b) => b.score - a.score);
  return { signal: candidates[0] || null, candidates, setupRejections, lines, patterns, candles: cs.length, barTime: cs[cs.length - 1].ts };
}

/** Correlation of the first ten realised log-price steps with the stored projected scenario. */
export function patternPathCorrelation(scenario, actualCandles, maxBars = 10) {
  if (!scenario || !Array.isArray(scenario.path) || !Array.isArray(actualCandles) || actualCandles.length < maxBars + 1) return null;
  const expected = scenario.path.slice(1, maxBars + 1).map((x, i, a) => Math.log(x / (i ? a[i - 1] : 1)));
  const actual = actualCandles.slice(0, maxBars + 1).map((x) => x.close);
  const returns = actual.slice(1).map((x, i) => Math.log(x / actual[i]));
  return pearson(expected, returns);
}

/** QuickChart image URL for Telegram; no chart image is sent if URL encoding exceeds the provider limit. */
export function patternChartUrl(candles, lines, patterns, signal) {
  const recent = candles.slice(-24);
  if (!recent.length) return null;
  const offset = candles.length - recent.length;
  const step = recent.length > 1 ? recent[1].ts - recent[0].ts : 60000;
  const lastTs = recent[recent.length - 1].ts;
  const scenario = signal.direction === "LONG" ? patterns.bullish : patterns.bearish;
  const projectionBars = Math.min(200, Math.max(1, (scenario?.path?.length || 81) - 1));
  const futureEnd = lastTs + step * projectionBars;
  const datasets = [{
    label: "OHLC candles",
    data: recent.map((x) => ({ x: x.ts, o: x.open, h: x.high, l: x.low, c: x.close })),
    backgroundColors: { up: "#16a34a", down: "#dc2626", unchanged: "#94a3b8" },
    borderColors: { up: "#16a34a", down: "#dc2626", unchanged: "#94a3b8" },
  }];
  const addLine = (label, points, color, dash = [5, 4], width = 1) => {
    if (!points.length) return;
    datasets.push({ type: "line", label, data: points, borderColor: color, borderDash: dash, borderWidth: width, pointRadius: 0, fill: false });
  };
  const addTrend = (line, label, color) => {
    if (!line) return;
    addLine(label, [
      { x: recent[0].ts, y: line.valueAt(offset) },
      { x: lastTs, y: line.valueAt(candles.length - 1) },
      { x: futureEnd, y: line.valueAt(candles.length - 1 + projectionBars) },
    ], color);
  };
  addTrend(lines.risingLow, "Rising support", "#16a34a");
  addTrend(lines.fallingHigh, "Falling resistance", "#dc2626");
  for (const x of lines.supports.slice(-2)) addLine("Support", [{ x: recent[0].ts, y: x.level }, { x: futureEnd, y: x.level }], "#0d9488", [3, 3]);
  for (const x of lines.resistances.slice(0, 2)) addLine("Resistance", [{ x: recent[0].ts, y: x.level }, { x: futureEnd, y: x.level }], "#d97706", [3, 3]);
  if (scenario?.path?.length) {
    const path = scenario.path.slice(0, projectionBars + 1);
    addLine("Bars Pattern projection", path.map((ratio, i) => ({ x: lastTs + step * i, y: signal.entry * ratio })), "#22d3ee", [5, 3], 2);
  }
  datasets.push({
    type: "bar", label: "Volume", yAxisID: "volume",
    data: recent.map((x) => ({ x: x.ts, y: Number(x.volume) || 0 })),
    backgroundColor: "rgba(100,116,139,0.28)", borderWidth: 0, barPercentage: 0.9, categoryPercentage: 0.9,
  });
  const annotations = {};
  if ([signal.entry, signal.stopLoss, signal.takeProfit].every(finite)) {
    annotations.riskZone = {
      type: "box", xMin: lastTs, xMax: futureEnd,
      yMin: Math.min(signal.entry, signal.stopLoss), yMax: Math.max(signal.entry, signal.stopLoss),
      backgroundColor: "rgba(220,38,38,0.12)", borderColor: "rgba(220,38,38,0.45)", borderWidth: 1,
    };
    annotations.rewardZone = {
      type: "box", xMin: lastTs, xMax: futureEnd,
      yMin: Math.min(signal.entry, signal.takeProfit), yMax: Math.max(signal.entry, signal.takeProfit),
      backgroundColor: "rgba(22,163,74,0.12)", borderColor: "rgba(22,163,74,0.45)", borderWidth: 1,
    };
    for (const [key, label, value, color] of [
      ["entry", "ENTRY", signal.entry, "#f8fafc"],
      ["stop", "STOP", signal.stopLoss, "#ef4444"],
      ["target", "TARGET", signal.takeProfit, "#22c55e"],
    ]) annotations[key] = {
      type: "line", yMin: value, yMax: value, borderColor: color, borderWidth: 1, borderDash: [4, 3],
      label: { display: true, content: label, position: "end", color },
    };
  }
  const cfg = {
    type: "candlestick",
    data: { datasets },
    options: {
      plugins: {
        title: { display: true, text: `${signal.direction} ${signal.setup} | score ${signal.score} | RR ${Number(signal.netRR).toFixed(2)}`, color: "#e2e8f0" },
        legend: { display: false },
        annotation: { annotations },
      },
      scales: {
        x: { type: "time", time: { unit: "minute" }, ticks: { display: false }, grid: { display: false } },
        y: { type: "linear", position: "right", grid: { color: "rgba(148,163,184,0.14)" } },
        volume: { type: "linear", position: "left", display: false, grid: { drawOnChartArea: false } },
      },
    },
  };
  const raw = JSON.stringify(cfg);
  return raw.length < 12000
    ? `https://quickchart.io/chart?version=4&width=1000&height=700&format=png&backgroundColor=%230b1220&c=${encodeURIComponent(raw)}`
    : null;
}
