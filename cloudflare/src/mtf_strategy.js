// Multi-timeframe research strategy. Closed candles only; no orders or look-ahead.
import { ema, atr } from "./indicators.js";
import { analyze } from "./structure.js";
import { strongCandle, reversalPattern } from "./price_action.js";
import { tfMs } from "./kucoin.js";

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

// Experimental anti-false-breakout gates. Kept on the research branch until walk-forward validation.
export const MTF_QUALITY_LIMITS = Object.freeze({ minTrendSeparationAtr: 0.12, minRelativeVolume: 1.05, maxBreakoutExtensionAtr: 0.80, minCloseLocation: 0.62 });

export function mtfQualityCheck({ direction, current, priorHigh, priorLow, atrValue, trendSeparationAtr, averageVolume }) {
  const limits = MTF_QUALITY_LIMITS;
  if (!Number.isFinite(trendSeparationAtr) || trendSeparationAtr < limits.minTrendSeparationAtr)
    return { ok: false, code: "weak_htf_trend", reason: "قدرت روند تایم‌فریم بالاتر کافی نیست.", trendSeparationAtr };
  if (!Number.isFinite(averageVolume) || averageVolume <= 0)
    return { ok: false, code: "volume_unavailable", reason: "میانگین حجم معتبر نیست؛ ورود متوقف شد." };
  const relativeVolume = Number(current.volume) / averageVolume;
  if (!Number.isFinite(relativeVolume) || relativeVolume < limits.minRelativeVolume)
    return { ok: false, code: "low_relative_volume", reason: "حجم شکست نسبت به میانگین کافی نیست.", relativeVolume };
  if (!Number.isFinite(atrValue) || atrValue <= 0)
    return { ok: false, code: "invalid_atr", reason: "ATR برای سنجش شکست معتبر نیست." };
  const breakoutDistance = direction === "LONG" ? current.close - priorHigh : priorLow - current.close;
  const breakoutExtensionAtr = breakoutDistance / atrValue;
  if (!Number.isFinite(breakoutExtensionAtr) || breakoutExtensionAtr > limits.maxBreakoutExtensionAtr)
    return { ok: false, code: "late_breakout", reason: "قیمت از محدوده شکست بیش‌ازحد دور شده؛ ورود تعقیبی رد شد.", breakoutExtensionAtr };
  const range = current.high - current.low;
  const closeLocation = range > 0 ? (current.close - current.low) / range : 0.5;
  if (direction === "LONG" ? closeLocation < limits.minCloseLocation : closeLocation > 1 - limits.minCloseLocation)
    return { ok: false, code: "weak_close_location", reason: "بسته‌شدن کندل در انتهای مناسب جهت معامله نیست.", closeLocation };
  return { ok: true, relativeVolume, breakoutExtensionAtr, trendSeparationAtr, closeLocation };
}

/** Returns WAIT unless both closed-timeframe trend and closed-entry trigger agree. */
export function evaluateMtf({ symbol, profile = "scalp", trendCandles, entryCandles, now = Date.now(), fee = 0.0006, slippageBps = 3 }) {
  validateMtfProfile(profile);
  const p = MTF_PRESETS[profile], step = tfMs(p.entryTf), trendStep = tfMs(p.trendTf);
  const wait = (reason, extra = {}) => ({ decision: "WAIT", symbol, profile, trendTf: p.trendTf, entryTf: p.entryTf, reason, ...extra });
  if (!validCandles(trendCandles) || !validCandles(entryCandles)) return wait("تاریخچه کندل کافی یا معتبر نیست.");
  const ht = last(trendCandles), lt = last(entryCandles);
  if (ht.ts + trendStep > now || lt.ts + step > now) return wait("آخرین کندل هنوز بسته نشده است.");
  if (Math.floor(now / step) * step - step !== lt.ts) return wait("کندل ورود قدیمی است؛ منتظر کندل بسته‌شده جدید.");
  const hc = trendCandles.map(x => x.close), lc = entryCandles.map(x => x.close);
  const h20 = last(ema(hc, 20)), h50 = last(ema(hc, 50));
  const structure = analyze(trendCandles, 3, 3, 3);
  const trend = h20 > h50 && structure.trend === "bull" ? "LONG" :
    h20 < h50 && structure.trend === "bear" ? "SHORT" : null;
  if (!trend) return wait("روند تایم‌فریم بالاتر هم‌جهت و تأییدشده نیست.", { trendStructure: structure.trend, ema20: h20, ema50: h50 });
  const ls = analyze(entryCandles, 3, 3, 3);
  const lAtr = last(atr(entryCandles.map(x=>x.high), entryCandles.map(x=>x.low), lc, 14));
  if (!Number.isFinite(lAtr) || lAtr <= 0) return wait("ATR تایم ورود معتبر نیست.", { trend });
  const current = lt, prev = entryCandles[entryCandles.length - 2];
  const candle = strongCandle(current, lAtr, 0.55, 0.8);
  const reversal = reversalPattern(prev, current);
  const recent = entryCandles.slice(-6, -1);
  const priorHigh = Math.max(...recent.map(x=>x.high)), priorLow = Math.min(...recent.map(x=>x.low));
  const breakout = trend === "LONG" ? current.close > priorHigh : current.close < priorLow;
  if (!breakout) return wait("شکست محدوده پنج کندل تأیید نشده است.", { trend, entryStructure: ls.trend });
  const structureTrigger = ls.lastEvent && ls.lastEvent.direction === (trend === "LONG" ? "bull" : "bear") &&
    ls.lastEvent.idx >= entryCandles.length - 4;
  const candleTrigger = candle === (trend === "LONG" ? "bull" : "bear") || reversal?.[0] === (trend === "LONG" ? "bull" : "bear");
  if (!(structureTrigger || candleTrigger)) return wait("تریگر ساختار یا کندل در تایم پایین‌تر تأیید نشده است.", { trend, entryStructure: ls.trend });
  const hAtr = last(atr(trendCandles.map(x=>x.high), trendCandles.map(x=>x.low), hc, 14));
  const trendSeparationAtr = Number.isFinite(hAtr) && hAtr > 0 ? Math.abs(h20 - h50) / hAtr : null;
  const volumeWindow = entryCandles.slice(-21, -1);
  const averageVolume = volumeWindow.length === 20 ? volumeWindow.reduce((sum, x) => sum + x.volume, 0) / 20 : null;
  const quality = mtfQualityCheck({ direction: trend, current, priorHigh, priorLow, atrValue: lAtr, trendSeparationAtr, averageVolume });
  if (!quality.ok) return wait(quality.reason, { trend, qualityCode: quality.code, qualityMetrics: quality });
  const entry = current.close, direction = trend === "LONG" ? 1 : -1;
  const recentBars = entryCandles.slice(-9, -1);
  const rawStop = trend === "LONG" ? Math.min(...recentBars.map(x=>x.low)) - 0.25*lAtr :
    Math.max(...recentBars.map(x=>x.high)) + 0.25*lAtr;
  const risk = Math.abs(entry - rawStop);
  if (!(risk >= 0.5*lAtr && risk <= 3.5*lAtr)) return wait("فاصله حدضرر خارج از محدوده معتبر ATR است.", { trend });
  const tp1 = entry + direction * risk * 1.5, tp2 = entry + direction * risk * 3;
  const cost = (2*fee + 2*slippageBps/10000) * entry;
  const netRR = (2.25*risk - cost) / (risk + cost);
  if (!Number.isFinite(netRR) || netRR < 1.5) return wait("نسبت سود به زیان خالص پس از هزینه‌ها کافی نیست.", { trend, netRR });
  return {
    decision: trend, symbol, profile, trendTf: p.trendTf, entryTf: p.entryTf, bar_time: current.ts,
    entry, stop_loss: rawStop, tp1, tp2, risk_per_unit: risk, sl_atr: risk/lAtr, net_rr: Number(netRR.toFixed(3)),
    quality: "MTF-QUALITY-GATED", setup_score: 75, reasons: [
      `روند ${p.trendTf}: EMA20/50 و ساختار بازار هم‌جهت`,
      `تریگر ${p.entryTf}: شکست بسته‌شده + تأیید ساختار/کندل + حجم نسبی و کنترل تعقیب قیمت`,
    ], trendStructure: structure.trend, entryStructure: ls.trend, qualityMetrics: quality,
  };
}
