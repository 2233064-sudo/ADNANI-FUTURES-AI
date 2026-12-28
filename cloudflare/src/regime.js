// Experimental, non-production market-regime diagnostics.
// Not wired into the live signal engine. ADX measures strength, not direction;
// Bollinger width measures volatility expansion/contraction, not direction.
import * as ind from "./indicators.js";

function wilder(values, period) {
  if (!Number.isInteger(period) || period <= 0) throw new Error("period must be > 0");
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function adx(highs, lows, closes, period = 14) {
  if (!Number.isInteger(period) || period <= 0) throw new Error("period must be > 0");
  if (highs.length !== lows.length || highs.length !== closes.length) throw new Error("highs, lows and closes must have equal lengths");
  const n = closes.length;
  if (!n) return [[], [], []];
  const tr = ind.trueRange(highs, lows, closes);
  const plusDm = new Array(n).fill(0), minusDm = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = highs[i] - highs[i - 1], down = lows[i - 1] - lows[i];
    plusDm[i] = up > down && up > 0 ? up : 0;
    minusDm[i] = down > up && down > 0 ? down : 0;
  }
  const atrS = wilder(tr, period), plusS = wilder(plusDm, period), minusS = wilder(minusDm, period);
  const plusDi = new Array(n).fill(null), minusDi = new Array(n).fill(null), dx = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (atrS[i] === null || atrS[i] <= 0) continue;
    plusDi[i] = 100 * (plusS[i] || 0) / atrS[i];
    minusDi[i] = 100 * (minusS[i] || 0) / atrS[i];
    const total = plusDi[i] + minusDi[i];
    dx[i] = total > 0 ? 100 * Math.abs(plusDi[i] - minusDi[i]) / total : 0;
  }
  const out = new Array(n).fill(null);
  const first = dx.findIndex((value) => value !== null);
  if (first < 0 || n - first < period) return [plusDi, minusDi, out];
  const seedIndex = first + period - 1;
  let prev = dx.slice(first, seedIndex + 1).reduce((a, b) => a + b, 0) / period;
  out[seedIndex] = prev;
  for (let i = seedIndex + 1; i < n; i++) {
    if (dx[i] !== null) {
      prev = (prev * (period - 1) + dx[i]) / period;
      out[i] = prev;
    }
  }
  return [plusDi, minusDi, out];
}

export function bollingerWidth(closes, period = 20, deviations = 2) {
  if (!Number.isInteger(period) || period <= 1) throw new Error("period must be > 1");
  if (!Number.isFinite(deviations) || deviations <= 0) throw new Error("deviations must be finite and > 0");
  const out = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const win = closes.slice(i - period + 1, i + 1);
    const middle = win.reduce((a, b) => a + b, 0) / period;
    if (!Number.isFinite(middle) || middle <= 0) continue;
    const variance = win.reduce((a, value) => a + (value - middle) ** 2, 0) / period;
    out[i] = (2 * deviations * Math.sqrt(Math.max(0, variance))) / middle;
  }
  return out;
}

export function rsiSlope(closes, period = 14, lookback = 1) {
  if (!Number.isInteger(lookback) || lookback <= 0) throw new Error("lookback must be > 0");
  const values = ind.rsi(closes, period), out = new Array(values.length).fill(null);
  for (let i = lookback; i < values.length; i++) {
    if (values[i] !== null && values[i - lookback] !== null) out[i] = values[i] - values[i - lookback];
  }
  return out;
}

export function classifyRegime(adxValue, rangeBelow = 20, trendAbove = 25) {
  if (!Number.isFinite(rangeBelow) || !Number.isFinite(trendAbove) || rangeBelow >= trendAbove) {
    throw new Error("rangeBelow must be finite and less than trendAbove");
  }
  if (adxValue === null || !Number.isFinite(adxValue)) return "unknown";
  if (adxValue < rangeBelow) return "range";
  if (adxValue > trendAbove) return "trend";
  return "transition";
}
