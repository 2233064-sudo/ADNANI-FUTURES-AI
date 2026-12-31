// Multi-timeframe research strategy. Closed candles only; no orders or look-ahead.
import { ema, atr } from "./indicators.js";
import { analyze } from "./structure.js";
import { strongCandle, reversalPattern } from "./price_action.js";
import { tfMs } from "./kucoin.js";

// Live MTF filter defaults preserve the current strategy behavior until an administrator changes D1 key mtf:filters.
export const DEFAULT_MTF_FILTERS = Object.freeze({
  ema_fast: 20, ema_slow: 50, trend_swing: 3, entry_swing: 3,
  breakout_lookback: 5, structure_recent_bars: 4,
  candle_body_ratio: 0.55, candle_range_atr: 0.8,
  stop_lookback: 8, stop_buffer_atr: 0.25,
  stop_min_atr: 0.5, stop_max_atr: 3.5,
  tp1_r: 1.5, tp2_r: 3, min_net_rr: 1.5,
});
const MTF_FILTER_LIMITS = Object.freeze({
  ema_fast: [5, 100], ema_slow: [10, 300], trend_swing: [2, 10], entry_swing: [2, 10],
  breakout_lookback: [3, 20], structure_recent_bars: [2, 10],
  candle_body_ratio: [0.3, 0.9], candle_range_atr: [0.3, 3],
  stop_lookback: [3, 20], stop_buffer_atr: [0.05, 1],
  stop_min_atr: [0.2, 2], stop_max_atr: [1, 6],
  tp1_r: [0.5, 5], tp2_r: [1, 10], min_net_rr: [1, 5],
});
export function normalizeMtfFilters(raw = {}) {
  const out = { ...DEFAULT_MTF_FILTERS };
  for (const [key, [min, max]] of Object.entries(MTF_FILTER_LIMITS)) {
    const n = Number(raw?.[key]);
    if (Number.isFinite(n) && n >= min && n <= max) out[key] = n;
  }
  if (out.ema_fast >= out.ema_slow) {
    out.ema_fast = DEFAULT_MTF_FILTERS.ema_fast;
    out.ema_slow = DEFAULT_MTF_FILTERS.ema_slow;
  }
  if (out.stop_min_atr >= out.stop_max_atr) {
    out.stop_min_atr = DEFAULT_MTF_FILTERS.stop_min_atr;
    out.stop_max_atr = DEFAULT_MTF_FILTERS.stop_max_atr;
  }
  if (out.tp1_r >= out.tp2_r) {
    out.tp1_r = DEFAULT_MTF_FILTERS.tp1_r;
    out.tp2_r = DEFAULT_MTF_FILTERS.tp2_r;
  }
  return out;
}

export function validateMtfFilters(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("MTF filters must be an object");
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(MTF_FILTER_LIMITS, key)) throw new Error("unknown MTF filter: " + key);
    const [min, max] = MTF_FILTER_LIMITS[key], n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error("MTF filter " + key + " must be between " + min + " and " + max);
  }
  const merged = { ...DEFAULT_MTF_FILTERS, ...Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v)])) };
  if (merged.ema_fast >= merged.ema_slow) throw new Error("ema_fast must be lower than ema_slow");
  if (merged.stop_min_atr >= merged.stop_max_atr) throw new Error("stop_min_atr must be lower than stop_max_atr");
  if (merged.tp1_r >= merged.tp2_r) throw new Error("tp1_r must be lower than tp2_r");
  return normalizeMtfFilters(merged);
}

export const MTF_PRESETS = Object.freeze({
  scalp: Object.freeze({ label: "اسکالپ", trendTf: "4h", entryTf: "15m", holding: "چند دقیقه تا چند ساعت", scanBars: 180 }),
  scalp5: Object.freeze({ label: "اسکالپ سریع", trendTf: "4h", entryTf: "5m", holding: "چند دقیقه تا چند ساعت", scanBars: 180 }),
  day: Object.freeze({ label: "معاملاتی روزانه", trendTf: "1d", entryTf: "1h", holding: "حداکثر حدود ۲۴ ساعت", scanBars: 240 }),
  swing: Object.freeze({ label: "سوئینگ", trendTf: "1w", entryTf: "1d", holding: "چند روز تا چند هفته", scanBars: 240 }),
});

export function validateMtfProfile(profile) {
  if (!Object.hasOwn(MTF_PRESETS, profile)) throw new Error("سبک نامعتبر است؛ scalp/scalp5/day/swing مجاز است.");
  return profile;
}

const last = (xs) => xs.length ? xs[xs.length - 1] : null;
const validCandles = (xs, minimum = 60) => Array.isArray(xs) && xs.length >= minimum &&
  xs.every((c, i) => [c.ts,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite) &&
    c.open > 0 && c.high >= Math.max(c.open,c.close) && c.low <= Math.min(c.open,c.close) &&
    (i === 0 || c.ts > xs[i-1].ts));

/** Returns WAIT unless both closed-timeframe trend and closed-entry trigger agree. */
export function evaluateMtf({ symbol, profile = "scalp", trendCandles, entryCandles, now = Date.now(), fee = 0.0006, slippageBps = 3, filters = DEFAULT_MTF_FILTERS }) {
  validateMtfProfile(profile);
  const p = MTF_PRESETS[profile], f = normalizeMtfFilters(filters), step = tfMs(p.entryTf), trendStep = tfMs(p.trendTf);
  const wait = (reason, extra = {}) => ({ decision: "WAIT", symbol, profile, trendTf: p.trendTf, entryTf: p.entryTf, reason, ...extra });
  if (!validCandles(trendCandles) || !validCandles(entryCandles)) return wait("تاریخچه کندل کافی یا معتبر نیست.");
  const ht = last(trendCandles), lt = last(entryCandles);
  if (ht.ts + trendStep > now || lt.ts + step > now) return wait("آخرین کندل هنوز بسته نشده است.");
  if (Math.floor(now / step) * step - step !== lt.ts) return wait("کندل ورود قدیمی است؛ منتظر کندل بسته‌شده جدید.");
  const hc = trendCandles.map(x => x.close), lc = entryCandles.map(x => x.close);
  const h20 = last(ema(hc, f.ema_fast)), h50 = last(ema(hc, f.ema_slow));
  const structure = analyze(trendCandles, f.trend_swing, f.trend_swing, f.trend_swing);
  const trend = h20 > h50 && structure.trend === "bull" ? "LONG" :
    h20 < h50 && structure.trend === "bear" ? "SHORT" : null;
  if (!trend) return wait("روند تایم‌فریم بالاتر هم‌جهت و تأییدشده نیست.", { trendStructure: structure.trend, ema20: h20, ema50: h50 });
  const ls = analyze(entryCandles, f.entry_swing, f.entry_swing, f.entry_swing);
  const lAtr = last(atr(entryCandles.map(x=>x.high), entryCandles.map(x=>x.low), lc, 14));
  if (!Number.isFinite(lAtr) || lAtr <= 0) return wait("ATR تایم ورود معتبر نیست.", { trend });
  const current = lt, prev = entryCandles[entryCandles.length - 2];
  const candle = strongCandle(current, lAtr, f.candle_body_ratio, f.candle_range_atr);
  const reversal = reversalPattern(prev, current);
  const recent = entryCandles.slice(-(f.breakout_lookback + 1), -1);
  const priorHigh = Math.max(...recent.map(x=>x.high)), priorLow = Math.min(...recent.map(x=>x.low));
  const breakout = trend === "LONG" ? current.close > priorHigh : current.close < priorLow;
  const structureTrigger = ls.lastEvent && ls.lastEvent.direction === (trend === "LONG" ? "bull" : "bear") &&
    ls.lastEvent.idx >= entryCandles.length - f.structure_recent_bars;
  const candleTrigger = candle === (trend === "LONG" ? "bull" : "bear") || reversal?.[0] === (trend === "LONG" ? "bull" : "bear");
  if (!(breakout && (structureTrigger || candleTrigger))) return wait("تریگر ورود در تایم پایین‌تر تأیید نشده است.", { trend, entryStructure: ls.trend });
  const entry = current.close, direction = trend === "LONG" ? 1 : -1;
  const recentBars = entryCandles.slice(-(f.stop_lookback + 1), -1);
  const rawStop = trend === "LONG" ? Math.min(...recentBars.map(x=>x.low)) - f.stop_buffer_atr*lAtr :
    Math.max(...recentBars.map(x=>x.high)) + f.stop_buffer_atr*lAtr;
  const risk = Math.abs(entry - rawStop);
  if (!(risk >= f.stop_min_atr*lAtr && risk <= f.stop_max_atr*lAtr)) return wait("فاصله حدضرر خارج از محدوده معتبر ATR است.", { trend });
  const tp1 = entry + direction * risk * f.tp1_r, tp2 = entry + direction * risk * f.tp2_r;
  const cost = (2*fee + 2*slippageBps/10000) * entry;
  const netRR = (((f.tp1_r + f.tp2_r) / 2) * risk - cost) / (risk + cost);
  if (!Number.isFinite(netRR) || netRR < f.min_net_rr) return wait("نسبت سود به زیان خالص پس از هزینه‌ها کافی نیست.", { trend, netRR });
  return {
    decision: trend, symbol, profile, trendTf: p.trendTf, entryTf: p.entryTf, bar_time: current.ts,
    entry, stop_loss: rawStop, tp1, tp2, risk_per_unit: risk, sl_atr: risk/lAtr, net_rr: Number(netRR.toFixed(3)),
    quality: "MTF-CONFIRMED", setup_score: 70, reasons: [
      `روند ${p.trendTf}: EMA${f.ema_fast}/${f.ema_slow} و ساختار بازار هم‌جهت`,
      `تریگر ${p.entryTf}: شکست بسته‌شده محدوده ${f.breakout_lookback} کندل و تأیید ساختار/کندل`,
    ], trendStructure: structure.trend, entryStructure: ls.trend,
  };
}
