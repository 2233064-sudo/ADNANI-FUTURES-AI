// Port of adnani/indicators.py – values not yet defined are null. Never looks forward.
export function sma(values, period) {
  if (period <= 0) throw new Error("period must be > 0");
  const out = new Array(values.length).fill(null);
  let s = 0;
  for (let i = 0; i < values.length; i++) {
    s += values[i];
    if (i >= period) s -= values[i - period];
    if (i >= period - 1) out[i] = s / period;
  }
  return out;
}

export function ema(values, period) {
  if (period <= 0) throw new Error("period must be > 0");
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) { prev = values[i] * k + prev * (1 - k); out[i] = prev; }
  return out;
}

function wilder(values, period, start) {
  const out = new Array(values.length).fill(null);
  if (values.length - start < period) return out;
  let prev = 0;
  for (let i = start; i < start + period; i++) prev += values[i];
  prev /= period;
  out[start + period - 1] = prev;
  for (let i = start + period; i < values.length; i++) { prev = (prev * (period - 1) + values[i]) / period; out[i] = prev; }
  return out;
}

export function rsi(closes, period = 14) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= period) return out;
  const gains = [0], losses = [0];
  for (let i = 1; i < n; i++) { gains.push(Math.max(closes[i] - closes[i - 1], 0)); losses.push(Math.max(closes[i - 1] - closes[i], 0)); }
  const ag = wilder(gains, period, 1), al = wilder(losses, period, 1);
  for (let i = 0; i < n; i++) {
    if (ag[i] === null || al[i] === null) continue;
    out[i] = al[i] === 0 ? (ag[i] > 0 ? 100 : 50) : 100 - 100 / (1 + ag[i] / al[i]);
  }
  return out;
}

export function trueRange(h, l, c) {
  if (!h.length) return [];
  const tr = [h[0] - l[0]];
  for (let i = 1; i < h.length; i++) tr.push(Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
  return tr;
}

export const atr = (h, l, c, period = 14) => wilder(trueRange(h, l, c), period, 0);

export function macd(closes, fast = 12, slow = 26, signal = 9) {
  const ef = ema(closes, fast), es = ema(closes, slow);
  const line = ef.map((a, i) => (a === null || es[i] === null ? null : a - es[i]));
  const first = line.findIndex((v) => v !== null);
  const sig = new Array(closes.length).fill(null);
  if (first >= 0) {
    const part = ema(line.slice(first), signal);
    for (let i = 0; i < part.length; i++) sig[first + i] = part[i];
  }
  const hist = line.map((a, i) => (a === null || sig[i] === null ? null : a - sig[i]));
  return [line, sig, hist];
}

function smaOpt(values, period) {
  const out = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let s = 0, ok = true;
    for (let j = i - period + 1; j <= i; j++) { if (values[j] === null) { ok = false; break; } s += values[j]; }
    if (ok) out[i] = s / period;
  }
  return out;
}

export function stochastic(h, l, c, kPeriod = 14, dPeriod = 3, smooth = 3) {
  const n = c.length;
  const raw = new Array(n).fill(null);
  for (let i = kPeriod - 1; i < n; i++) {
    let hh = -Infinity, ll = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) { if (h[j] > hh) hh = h[j]; if (l[j] < ll) ll = l[j]; }
    raw[i] = hh === ll ? 50 : ((c[i] - ll) / (hh - ll)) * 100;
  }
  const k = smaOpt(raw, smooth);
  return [k, smaOpt(k, dPeriod)];
}

export function stdev(values) {
  const n = values.length;
  if (n < 2) return 0;
  const m = values.reduce((a, b) => a + b, 0) / n;
  return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1));
}

export function last(values, back = 0) {
  const i = values.length - 1 - back;
  return i >= 0 && i < values.length ? values[i] : null;
}
