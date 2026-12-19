// Independent "Lines + Bars Pattern" research strategy.
// Uses closed OHLCV only. Historical match windows AND their continuations must end
// before the current 60-bar query window. No exchange calls or order execution here.

export const DEFAULT_LINE_PATTERN_CONFIG = Object.freeze({
  timeframe: "1m",
  backtestTimeframe: "5m",
  historyBars: 3000,
  patternBars: 60,
  matchCount: 20,
  minSimilarity: 0.65,
  dominancePct: 0.60,
  projectionBars: 200,
  targetProjectionPercentile: 0.35,
  // Experimental only: cap an overly distant projected target in R multiples. Null preserves legacy behavior.
  maxTargetRR: null,
  targetProjectionMode: "legacy_best_match",
  // Experimental only: invert each historical continuation path and direction.
  directionMode: "historical",
  minMatches: 10,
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
  maxSignalDelayBars: 15,
  maxEntryDriftAtr: 0.25,
  entryDriftGuardEnabled: false,
  qualityFilterMode: "off",
  qualityVolumeRatioMin: 0.8,
  qualitySlopeBars: 10,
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
  if (!Object.hasOwn(TF_MS, c.backtestTimeframe)) throw new Error(`unsupported backtest timeframe ${c.backtestTimeframe}`);
  if (!["robust_quantile", "legacy_best_match"].includes(c.targetProjectionMode)) throw new Error("invalid targetProjectionMode");
  if (!["historical", "reverse_historical"].includes(c.directionMode)) throw new Error("invalid directionMode");
  const ints = ["historyBars", "patternBars", "matchCount", "projectionBars", "minMatches", "pivotLeft", "pivotRight", "lineLookback", "minTouches", "backtestBars", "backtestFolds", "backtestStepBars", "backtestDecisionsPerTick", "refreshSymbolsPerTick", "maxSignalDelayBars", "invalidationBars", "touchScoreCap"];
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
  if (c.maxSignalDelayBars > 60) throw new Error("maxSignalDelayBars cannot exceed 60");
  if (c.invalidationBars > c.projectionBars) throw new Error("invalidationBars cannot exceed projectionBars");
  if (c.backtestFolds < 2 || c.backtestFolds > 10) throw new Error("backtestFolds must be between 2 and 10");
  if (c.backtestStepBars > 60) throw new Error("backtestStepBars cannot exceed 60");
  if (c.backtestDecisionsPerTick > 5) throw new Error("backtestDecisionsPerTick cannot exceed 5");
  if (c.backtestBars < c.historyBars + c.backtestFolds * 50) throw new Error("backtestBars must include historyBars plus at least 50 OOS bars per fold");
  if (c.minMatches > c.matchCount) throw new Error("minMatches cannot exceed matchCount");
  for (const k of ["minSimilarity", "dominancePct", "targetProjectionPercentile", "toleranceAtr", "breakAtr", "stopBufferAtr", "minNetRR", "minScore", "takerFee", "slippageBps", "invalidationCorrelation", "maxEntryDriftAtr", "scoreWeightSimilarity", "scoreWeightDominance", "scoreWeightTouches", "scoreWeightRR"]) {
    if (!finite(c[k]) || Number(c[k]) < 0) throw new Error(`invalid line-pattern config: ${k}`);
  }
  if (c.minSimilarity > 1 || c.dominancePct > 1 || c.targetProjectionPercentile < 0.05 || c.targetProjectionPercentile > 0.95 || c.minScore > 100 || c.invalidationCorrelation > 1) throw new Error("percentage threshold out of range");
  if (c.toleranceAtr > 5 || c.breakAtr > 5 || c.stopBufferAtr > 5) throw new Error("ATR multipliers cannot exceed 5");
  if (!finite(c.fundingRate)) throw new Error("invalid line-pattern config: fundingRate");
  if (c.maxTargetRR !== null && (!finite(c.maxTargetRR) || c.maxTargetRR < c.minNetRR || c.maxTargetRR > 20)) throw new Error("maxTargetRR must be null or between minNetRR and 20");
  if (c.minNetRR <= 0) throw new Error("minNetRR must be greater than zero");
  if (c.maxEntryDriftAtr <= 0) throw new Error("maxEntryDriftAtr must be greater than zero");
  if (typeof c.entryDriftGuardEnabled !== "boolean") throw new Error("entryDriftGuardEnabled must be boolean");
  if (!["off", "balanced", "strict"].includes(c.qualityFilterMode)) throw new Error("invalid qualityFilterMode");
  if (!finite(c.qualityVolumeRatioMin) || c.qualityVolumeRatioMin <= 0 || c.qualityVolumeRatioMin > 5) throw new Error("qualityVolumeRatioMin out of range");
  if (!Number.isInteger(c.qualitySlopeBars) || c.qualitySlopeBars < 2 || c.qualitySlopeBars > 50) throw new Error("qualitySlopeBars out of range");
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

function quantile(values, percentile) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const position = (sorted.length - 1) * percentile;
  const lower = Math.floor(position), upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/**
 * Estimate a conservative projected target from the distribution of favourable
 * excursions across every selected match in the dominant direction. The old
 * single-best-match extreme is highly sensitive to one unusually large move.
 * A conservative directional quantile (35th percentile for LONG, mirrored for SHORT)
 * avoids anchoring the target to that outlier. Only fully historical paths returned by findPatternMatches are used.
 */
export function projectedTargetFromMatches(matches, price, direction, percentile = 0.35, mode = "robust_quantile") {
  if (!Array.isArray(matches) || !Number.isFinite(price) || price <= 0 ||
      !["LONG", "SHORT"].includes(direction) || !Number.isFinite(percentile) ||
      percentile < 0.05 || percentile > 0.95 || !["robust_quantile", "legacy_best_match"].includes(mode)) return null;
  const directional = matches.filter((match) => match?.direction === direction && Array.isArray(match.path) && match.path.length > 1);
  if (mode === "legacy_best_match") {
    const best = directional.slice().sort((a, b) => Number(b.similarity || 0) - Number(a.similarity || 0))[0];
    const path = best?.path?.slice(1).filter((value) => Number.isFinite(value) && value > 0) || [];
    if (!path.length) return null;
    const factor = direction === "LONG" ? Math.max(...path) : Math.min(...path);
    return (direction === "LONG" ? factor > 1 : factor < 1) ? price * factor : null;
  }
  const excursions = directional
    .filter((match) => match?.direction === direction && Array.isArray(match.path) && match.path.length > 1)
    .map((match) => {
      const path = match.path.slice(1).filter((value) => Number.isFinite(value) && value > 0);
      if (!path.length) return null;
      return direction === "LONG" ? Math.max(...path) : Math.min(...path);
    })
    .filter((value) => Number.isFinite(value) && (direction === "LONG" ? value > 1 : value < 1));
  // For shorts, a higher price is the less ambitious target, so invert the quantile.
  const factor = quantile(excursions, direction === "LONG" ? percentile : 1 - percentile);
  return factor === null ? null : price * factor;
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

function emaLast(values, period) {
  if (!Array.isArray(values) || values.length < period) return null;
  let value = mean(values.slice(0, period));
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i++) value = alpha * values[i] + (1 - alpha) * value;
  return value;
}

function signalQuality(candles, direction, c) {
  const closes = candles.map((x) => Number(x.close));
  const ema20 = emaLast(closes, 20), ema50 = emaLast(closes, 50);
  const priorEma50 = emaLast(closes.slice(0, -c.qualitySlopeBars), 50);
  const last = candles.at(-1);
  const priorVolumes = candles.slice(-21, -1).map((x) => Number(x.volume ?? x.vol ?? 0)).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  const medianVolume = priorVolumes.length ? priorVolumes[Math.floor(priorVolumes.length / 2)] : null;
  const currentVolume = Number(last.volume ?? last.vol ?? 0);
  const volumeRatio = medianVolume && currentVolume > 0 ? currentVolume / medianVolume : null;
  const trendAligned = ema20 !== null && ema50 !== null && (direction === "LONG" ? ema20 > ema50 : ema20 < ema50);
  const slopeAligned = ema50 !== null && priorEma50 !== null && (direction === "LONG" ? ema50 > priorEma50 : ema50 < priorEma50);
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= c.qualityVolumeRatioMin;
  const score = Number(trendAligned) + Number(slopeAligned) + Number(volumeConfirmed);
  return {
    score, components: 3, trendAligned, slopeAligned, volumeConfirmed,
    ema20, ema50,
    ema50SlopePct: ema50 && priorEma50 ? (ema50 / priorEma50 - 1) * 100 : null,
    volumeRatio, volumeMedian: medianVolume,
    filterMode: c.qualityFilterMode,
  };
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
    const y = trend.valueAt(n - 1);
    const rejected = direction === "LONG"
      ? last.low <= y + tol && last.close > y && last.close > last.open
      : last.high >= y - tol && last.close < y && last.close < last.open;
    if (!rejected) return reject("trendline_rejection_not_confirmed");
    if (direction === "LONG") {
      sl = recentExtreme(lines.pivots.lows, "low", Math.min(...candles.slice(-20).map((x) => x.low))) - c.stopBufferAtr * a;
      const opposing = falling?.valueAt(n - 1);
      tp = opposing && opposing > entry ? opposing : resistance?.level ?? projectedTargetFromMatches(patterns.matches, entry, direction, c.targetProjectionPercentile, c.targetProjectionMode);
    } else {
      sl = recentExtreme(lines.pivots.highs, "high", Math.max(...candles.slice(-20).map((x) => x.high))) + c.stopBufferAtr * a;
      const opposing = rising?.valueAt(n - 1);
      tp = opposing && opposing < entry ? opposing : support?.level ?? projectedTargetFromMatches(patterns.matches, entry, direction, c.targetProjectionPercentile, c.targetProjectionMode);
    }
    touches = trend.touches; reference = { type: "trendline", value: y, line: trend };
  } else {
    // A confirmed break, then a failed retest, then a directional closed confirmation candle.
    const candidates = direction === "LONG"
      ? [...lines.resistances.map((x) => ({ levelAt: () => x.level, touches: x.touches, type: "resistance" })), ...(falling ? [{ levelAt: (idx) => falling.valueAt(idx), touches: falling.touches, type: "falling_trendline" }] : [])]
      : [...lines.supports.map((x) => ({ levelAt: () => x.level, touches: x.touches, type: "support" })), ...(rising ? [{ levelAt: (idx) => rising.valueAt(idx), touches: rising.touches, type: "rising_trendline" }] : [])];
    for (const x of candidates) {
      const levelBefore = x.levelAt(n - 3), levelPrev = x.levelAt(n - 2), levelLast = x.levelAt(n - 1);
      const broke = direction === "LONG" ? before.close > levelBefore + c.breakAtr * a : before.close < levelBefore - c.breakAtr * a;
      const retest = direction === "LONG" ? prev.low <= levelPrev + tol && prev.close > levelPrev : prev.high >= levelPrev - tol && prev.close < levelPrev;
      const confirmed = direction === "LONG" ? last.close > levelLast && last.close > last.open : last.close < levelLast && last.close < last.open;
      if (broke && retest && confirmed) { reference = { type: x.type, value: levelLast, touches: x.touches }; break; }
    }
    if (!reference) return reject("break_retest_confirmation_missing");
    if (direction === "LONG") {
      sl = Math.min(prev.low, last.low) - c.stopBufferAtr * a;
      tp = resistance?.level ?? projectedTargetFromMatches(patterns.matches, entry, direction, c.targetProjectionPercentile, c.targetProjectionMode);
    } else {
      sl = Math.max(prev.high, last.high) + c.stopBufferAtr * a;
      tp = support?.level ?? projectedTargetFromMatches(patterns.matches, entry, direction, c.targetProjectionPercentile, c.targetProjectionMode);
    }
    touches = Number(reference.touches || 2);
  }
  if (!finite(tp) || !validLevels(direction, entry, sl, tp)) return reject("invalid_or_missing_target_stop");
  // Optional research guard: cap targets whose projected R multiple is implausibly distant.
  // Disabled by default; the cap is applied before fee/slippage/funding-aware RR validation.
  if (c.maxTargetRR !== null) {
    const riskDistance = Math.abs(entry - sl);
    const cappedDistance = riskDistance * c.maxTargetRR;
    tp = direction === "LONG" ? Math.min(tp, entry + cappedDistance) : Math.max(tp, entry - cappedDistance);
  }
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
  // Reverse-historical mode is a true signal-generation experiment: each
  // historical continuation is mirrored around its own pattern endpoint,
  // then the dominant projected direction is recomputed before setups are built.
  // This is distinct from merely relabelling completed trade outcomes.
  const activePatterns = c.directionMode === "reverse_historical"
    ? (() => {
        const matches = patterns.matches.map((match) => ({
          ...match,
          direction: match.direction === "LONG" ? "SHORT" : "LONG",
          change: (1 / (1 + match.change)) - 1,
          path: match.path.map((factor) => 1 / factor),
        }));
        const bulls = matches.filter((x) => x.direction === "LONG");
        const bears = matches.filter((x) => x.direction === "SHORT");
        const total = bulls.length + bears.length;
        const bullishPct = total ? bulls.length / total : 0;
        const bearishPct = total ? bears.length / total : 0;
        return {
          ...patterns, matches, bullish: bulls[0] || null, bearish: bears[0] || null,
          bullishPct, bearishPct,
          dominant: bullishPct >= bearishPct ? "LONG" : "SHORT",
          dominance: Math.max(bullishPct, bearishPct), totalDirectional: total,
        };
      })()
    : patterns;
  if (activePatterns.dominance < c.dominancePct) return { signal: null, reason: "no dominant scenario", dominance: activePatterns.dominance };
  const direction = activePatterns.dominant;
  const setupRejections = [];
  const candidates = [makeSetup(direction, "A", cs, lines, activePatterns, c, setupRejections), makeSetup(direction, "B", cs, lines, activePatterns, c, setupRejections)].filter(Boolean);
  candidates.sort((a, b) => b.score - a.score);
  const quality = signalQuality(cs, direction, c);
  const qualified = candidates.map((candidate) => ({ ...candidate, quality }));
  const requiredQuality = c.qualityFilterMode === "strict" ? 3 : c.qualityFilterMode === "balanced" ? 2 : 0;
  const accepted = qualified.filter((candidate) => quality.score >= requiredQuality);
  return {
    signal: accepted[0] || null, candidates: qualified, setupRejections, lines, patterns: activePatterns,
    quality, qualityRejected: qualified.length > 0 && accepted.length === 0,
    reason: qualified.length > 0 && accepted.length === 0 ? "quality_filter_rejected" : undefined,
    candles: cs.length, barTime: cs[cs.length - 1].ts,
  };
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
  const recent = candles.slice(-100), labels = recent.map((_, i) => String(i - recent.length + 1));
  const close = recent.map((x) => x.close);
  const datasets = [{ label: "Close", data: close, borderColor: "#1687ff", borderWidth: 2, pointRadius: 0, fill: false }];
  const addLine = (line, label, color) => {
    if (!line) return;
    datasets.push({ label, data: recent.map((_, i) => line.valueAt(candles.length - recent.length + i)), borderColor: color, borderDash: [6, 4], borderWidth: 1, pointRadius: 0, fill: false });
  };
  addLine(lines.risingLow, "Rising support", "#16a34a");
  addLine(lines.fallingHigh, "Falling resistance", "#dc2626");
  for (const x of lines.supports.slice(-3)) datasets.push({ label: "Support", data: recent.map(() => x.level), borderColor: "#0d9488", borderDash: [3, 3], pointRadius: 0, borderWidth: 1 });
  for (const x of lines.resistances.slice(0, 3)) datasets.push({ label: "Resistance", data: recent.map(() => x.level), borderColor: "#d97706", borderDash: [3, 3], pointRadius: 0, borderWidth: 1 });
  for (const [label, value, color] of [["Entry", signal.entry, "#16a34a"], ["Stop Loss", signal.stopLoss, "#dc2626"], ["Take Profit", signal.takeProfit, "#2563eb"]]) {
    if (finite(value)) datasets.push({ label, data: recent.map(() => value), borderColor: color, borderDash: [2, 2], pointRadius: 0, borderWidth: 2 });
  }
  const scenario = (m, label, color) => {
    if (!m) return;
    const vals = m.path.slice(0, 101).map((x) => signal.entry * x);
    datasets.push({ label, data: [...Array(Math.max(0, close.length - 1)).fill(null), signal.entry, ...vals.slice(1)], borderColor: color, borderDash: [5, 5], pointRadius: 0, borderWidth: 2, fill: false });
  };
  scenario(patterns.bullish, "Bull scenario", "#16a34a");
  scenario(patterns.bearish, "Bear scenario", "#dc2626");
  const cfg = { type: "line", data: { labels: [...labels, ...Array(Math.max(0, datasets.reduce((m, d) => Math.max(m, d.data.length), labels.length) - labels.length)).fill("")], datasets },
    options: { plugins: { title: { display: true, text: `${signal.direction} ${signal.setup} | score ${signal.score} | RR ${signal.netRR.toFixed(2)}` }, legend: { display: true } }, scales: { x: { display: false } } } };
  const raw = JSON.stringify(cfg);
  return raw.length < 12000 ? `https://quickchart.io/chart?width=1000&height=600&format=png&backgroundColor=white&c=${encodeURIComponent(raw)}` : null;
}
