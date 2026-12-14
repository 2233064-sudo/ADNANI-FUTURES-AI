// Port of adnani/analysis/quant.py
import { stdev } from "./indicators.js";

export function logReturns(closes) {
  const out = [];
  for (let i = 1; i < closes.length; i++) if (closes[i - 1] > 0 && closes[i] > 0) out.push(Math.log(closes[i] / closes[i - 1]));
  return out;
}

export function efficiencyRatio(closes, period = 20) {
  if (closes.length <= period) return null;
  const w = closes.slice(-period - 1);
  let path = 0;
  for (let i = 1; i < w.length; i++) path += Math.abs(w[i] - w[i - 1]);
  return path === 0 ? 0 : Math.abs(w[w.length - 1] - w[0]) / path;
}

export function percentileRank(values, x) {
  if (!values.length) return 0.5;
  let n = 0;
  for (const v of values) if (v <= x) n++;
  return n / values.length;
}

export function volatilityRegime(atrSeries, lookback = 200) {
  const vals = atrSeries.slice(-lookback).filter((v) => v !== null);
  if (vals.length < 30) return null;
  const cur = vals[vals.length - 1];
  const pr = percentileRank(vals, cur);
  return { atr: cur, percentile: pr, regime: pr < 0.2 ? "low" : pr > 0.85 ? "high" : "normal" };
}

export function momentumZ(closes, period = 10, volWindow = 100) {
  const rets = logReturns(closes.slice(-(volWindow + 1)));
  const base = closes[closes.length - period - 1];
  if (rets.length < Math.max(30, period) || !(base > 0)) return null;
  const sd = stdev(rets);
  if (sd === 0) return 0;
  return Math.log(closes[closes.length - 1] / base) / (sd * Math.sqrt(period));
}

export function displacementZ(c, window = 100) {
  if (c.length < window + 1) return null;
  const bodies = c.slice(-window - 1, -1).map((k) => k.close - k.open);
  const sd = stdev(bodies);
  if (sd === 0) return 0;
  const mean = bodies.reduce((a, b) => a + b, 0) / bodies.length;
  const L = c[c.length - 1];
  return (L.close - L.open - mean) / sd;
}

export function rangeExpansion(c, window = 20) {
  if (c.length < window + 1) return null;
  let s = 0;
  for (const k of c.slice(-window - 1, -1)) s += k.high - k.low;
  const avg = s / window;
  const L = c[c.length - 1];
  return avg === 0 ? null : (L.high - L.low) / avg;
}

export function hurstRs(closes, minChunk = 8) {
  const rets = logReturns(closes);
  const n = rets.length;
  if (n < minChunk * 8) return null;
  const xs = [], ys = [];
  let size = minChunk;
  while (size <= Math.floor(n / 2)) {
    const rs = [];
    for (let start = 0; start < n - size + 1; start += size) {
      const chunk = rets.slice(start, start + size);
      const m = chunk.reduce((a, b) => a + b, 0) / size;
      let cum = 0, mn = 0, mx = 0;
      for (const r of chunk) { cum += r - m; mn = Math.min(mn, cum); mx = Math.max(mx, cum); }
      const sd = stdev(chunk);
      if (sd > 0) rs.push((mx - mn) / sd);
    }
    if (rs.length) { xs.push(Math.log(size)); ys.push(Math.log(rs.reduce((a, b) => a + b, 0) / rs.length)); }
    size *= 2;
  }
  if (xs.length < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let den = 0, num = 0;
  for (let i = 0; i < xs.length; i++) { den += (xs[i] - mx) ** 2; num += (xs[i] - mx) * (ys[i] - my); }
  return den === 0 ? null : num / den;
}

export function returnDistribution(closes, window = 200) {
  const r = logReturns(closes.slice(-(window + 1)));
  if (r.length < 30) return null;
  const n = r.length, m = r.reduce((a, b) => a + b, 0) / n;
  const sd = stdev(r);
  if (sd === 0) return { mean: m, stdev: 0, skew: 0, kurtosis: 0 };
  let s3 = 0, s4 = 0;
  for (const x of r) { s3 += ((x - m) / sd) ** 3; s4 += ((x - m) / sd) ** 4; }
  return { mean: m, stdev: sd, skew: s3 / n, kurtosis: s4 / n - 3 };
}

export function pivotGeometry(swings) {
  const hs = swings.filter((s) => s.kind === "H").slice(-2), ls = swings.filter((s) => s.kind === "L").slice(-2);
  if (hs.length < 2 || ls.length < 2) return null;
  const sh = (hs[1].price - hs[0].price) / Math.max(1, hs[1].idx - hs[0].idx);
  const sl = (ls[1].price - ls[0].price) / Math.max(1, ls[1].idx - ls[0].idx);
  const shape = sh > 0 && sl > 0 ? "ascending" : sh < 0 && sl < 0 ? "descending" : sh < 0 && 0 < sl ? "contracting" : "expanding";
  return { high_slope: sh, low_slope: sl, shape };
}
