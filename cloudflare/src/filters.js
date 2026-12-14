// Port of adnani/filters/base.py + library.py (20 independent filters).
import * as ind from "./indicators.js";
import * as pa from "./price_action.js";
import * as qt from "./quant.js";
import * as smc from "./smc.js";
import { analyze, detectSweep } from "./structure.js";
import { tfMs } from "./kucoin.js";
import { fixed, pct, spct, g, fstr } from "./pyfmt.js";
export { g };

export const OK = "OK", NO_DATA = "NO_DATA", ERROR = "ERROR", DISABLED = "DISABLED";
export class NoData extends Error {}
export class DataFetchError extends Error {}

export const COMMON_SCHEMA = {
  weight: { type: "float", min: 0, max: 5, default: 1.0, help: "Weight in the directional score" },
  required: { type: "bool", default: false, help: "Signal is rejected unless this filter confirms the direction" },
};
const I = (d, lo, hi, help = "") => ({ type: "int", default: d, min: lo, max: hi, help });
const F = (d, lo, hi, help = "") => ({ type: "float", default: d, min: lo, max: hi, help });
const B = (d, help = "") => ({ type: "bool", default: d, help });
const SWING = { swing_left: I(3, 1, 10), swing_right: I(3, 1, 10) };

export const REGISTRY = {};
function register(id, name, nameFa, category, schema, fn, opts = {}) {
  const sch = { ...schema };
  if (opts.weight !== undefined) sch.weight = { ...COMMON_SCHEMA.weight, default: opts.weight };
  REGISTRY[id] = { id, name, nameFa, category, directional: opts.directional !== false, schema: sch, fn, description: opts.description || "", defaultEnabled: opts.defaultEnabled !== false };
}
export const fullSchema = (spec) => ({ ...COMMON_SCHEMA, ...spec.schema });
export const defaults = (spec) => Object.fromEntries(Object.entries(fullSchema(spec)).map(([k, v]) => [k, v.default]));

const pct0 = (x) => pct(x, 0);
const signedPct0 = (x) => spct(x, 0);
const f2 = (x) => fixed(x, 2);

export function coerce(s, raw, key) {
  const t = s.type;
  let v;
  const bad = () => new Error(`invalid value for '${key}': ${JSON.stringify(raw)} (expected ${t}${t === "choice" ? " " + JSON.stringify(s.choices) : ""})`);
  if (t === "bool") {
    if (typeof raw === "boolean") v = raw;
    else {
      const x = String(raw).trim().toLowerCase();
      if (["1", "true", "on", "yes", "y", "فعال", "روشن"].includes(x)) v = true;
      else if (["0", "false", "off", "no", "n", "غیرفعال", "خاموش", ""].includes(x)) v = false;
      else throw bad();
    }
  } else if (t === "int") {
    const f = typeof raw === "number" ? raw : String(raw).trim() === "" ? NaN : Number(raw);
    if (!Number.isFinite(f) || f !== Math.trunc(f)) throw bad();
    v = f;
  } else if (t === "float") {
    const f = typeof raw === "number" ? raw : String(raw).trim() === "" ? NaN : Number(raw);
    if (!Number.isFinite(f)) throw bad();
    v = f;
  } else if (t === "choice") {
    v = String(raw).trim();
    if (!s.choices.includes(v)) throw bad();
  } else if (t === "list") {
    const items = Array.isArray(raw) ? raw : String(raw).replace(/ /g, ",").split(",").filter(Boolean);
    v = items.map((x) => String(x).trim());
  } else throw bad();
  if (t === "int" || t === "float") {
    if (s.min !== undefined && v < s.min) throw new Error(`'${key}' must be >= ${s.min}`);
    if (s.max !== undefined && v > s.max) throw new Error(`'${key}' must be <= ${s.max}`);
  }
  return v;
}

export function validateParams(spec, params, partial = true) {
  const schema = fullSchema(spec);
  const out = {};
  for (const [k, raw] of Object.entries(params || {})) {
    if (!(k in schema)) throw new Error(`unknown parameter '${k}' for filter '${spec.id}'`);
    out[k] = coerce(schema[k], raw, k);
  }
  if (!partial) for (const [k, s] of Object.entries(schema)) if (!(k in out)) out[k] = s.default;
  return out;
}

const R = (vote = 0, strength = 0, reason = "", blocks = [], metrics = {}) =>
  ({ vote, strength: Math.max(0, Math.min(1, Number(strength))), reason, blocks: blocks || [], metrics });
function need(ctx, bars) { if (ctx.candles.length < bars) throw new NoData(`need ${bars} closed candles, have ${ctx.candles.length}`); }
function needAtr(ctx, period = 14) { const a = ctx.atr(period); if (!a || a <= 0) throw new NoData("ATR not available"); return a; }

// ------------------------------------------------------------------ indicators
register("ema", "EMA Trend", "روند EMA", "indicator",
  { fast: I(21, 2, 200, "Fast EMA period"), slow: I(50, 3, 400, "Slow EMA period"), trend: I(200, 0, 500, "Long-term EMA (0 = off). Blocks trades against it") },
  (ctx, p) => {
    if (p.fast >= p.slow) throw new Error("fast period must be < slow period");
    need(ctx, Math.max(p.slow, p.trend) + 2);
    const a = needAtr(ctx);
    const ef = ind.last(ctx.ema(p.fast)), es = ind.last(ctx.ema(p.slow));
    const c = ctx.last.close;
    let blocks = [], et = null;
    if (p.trend) { et = ind.last(ctx.ema(p.trend)); blocks = c > et ? ["SHORT"] : ["LONG"]; }
    const sep = Math.abs(ef - es) / a;
    const m = { ema_fast: ef, ema_slow: es, ema_trend: et, sep_atr: sep };
    if (ef > es && c > ef) return R(1, Math.min(1, sep / 1.5), `EMA${p.fast} > EMA${p.slow}, price above`, blocks, m);
    if (ef < es && c < ef) return R(-1, Math.min(1, sep / 1.5), `EMA${p.fast} < EMA${p.slow}, price below`, blocks, m);
    return R(0, 0, "EMAs not aligned with price", blocks, m);
  }, { description: "Fast/slow EMA alignment and price location." });

register("rsi", "RSI Momentum", "مومنتوم RSI", "indicator",
  { period: I(14, 2, 100), bull_level: F(55, 50, 90), bear_level: F(45, 10, 50), overbought: F(75, 55, 100, "Blocks LONG above"), oversold: F(25, 0, 45, "Blocks SHORT below") },
  (ctx, p) => {
    need(ctx, p.period + 2);
    const r = ind.last(ind.rsi(ctx.closes, p.period));
    if (r === null) throw new NoData("RSI warm-up");
    const blocks = [...(r >= p.overbought ? ["LONG"] : []), ...(r <= p.oversold ? ["SHORT"] : [])];
    if (p.bull_level <= r && r < p.overbought) return R(1, ((r - p.bull_level) / Math.max(1e-9, p.overbought - p.bull_level)) * 0.5 + 0.5, `RSI ${fixed(r, 1)} bullish momentum`, blocks, { rsi: r });
    if (p.oversold < r && r <= p.bear_level) return R(-1, ((p.bear_level - r) / Math.max(1e-9, p.bear_level - p.oversold)) * 0.5 + 0.5, `RSI ${fixed(r, 1)} bearish momentum`, blocks, { rsi: r });
    return R(0, 0, `RSI ${fixed(r, 1)} neutral/extreme`, blocks, { rsi: r });
  });

register("macd", "MACD", "MACD", "indicator", { fast: I(12, 2, 100), slow: I(26, 3, 200), signal: I(9, 2, 50) },
  (ctx, p) => {
    if (p.fast >= p.slow) throw new Error("fast must be < slow");
    need(ctx, p.slow + p.signal + 2);
    const a = needAtr(ctx);
    const [line, , hist] = ind.macd(ctx.closes, p.fast, p.slow, p.signal);
    const h0 = ind.last(hist), h1 = ind.last(hist, 1);
    if (h0 === null || h1 === null) throw new NoData("MACD warm-up");
    const s = Math.min(1, Math.abs(h0) / (0.3 * a));
    const m = { macd: ind.last(line), hist: h0 };
    if (h0 > 0 && h0 >= h1) return R(1, s, "MACD histogram positive and rising", [], m);
    if (h0 < 0 && h0 <= h1) return R(-1, s, "MACD histogram negative and falling", [], m);
    return R(0, 0, "MACD momentum fading", [], m);
  });

register("stochastic", "Stochastic", "استوکاستیک", "indicator",
  { k_period: I(14, 3, 100), d_period: I(3, 1, 20), smooth: I(3, 1, 20), upper: F(80, 50, 100), lower: F(20, 0, 50) },
  (ctx, p) => {
    need(ctx, p.k_period + p.d_period + p.smooth + 2);
    const [k, d] = ind.stochastic(ctx.highs, ctx.lows, ctx.closes, p.k_period, p.d_period, p.smooth);
    const k0 = ind.last(k), d0 = ind.last(d), k1 = ind.last(k, 1), d1 = ind.last(d, 1);
    if ([k0, d0, k1, d1].includes(null)) throw new NoData("Stochastic warm-up");
    const m = { k: k0, d: d0 };
    if (k1 <= d1 && k0 > d0 && k1 < p.lower + 10) return R(1, 1, `%K crossed above %D from oversold (${fixed(k0, 0)})`, [], m);
    if (k1 >= d1 && k0 < d0 && k1 > p.upper - 10) return R(-1, 1, `%K crossed below %D from overbought (${fixed(k0, 0)})`, [], m);
    if (k0 > d0 && k0 < p.upper) return R(1, 0.4, "%K above %D", [], m);
    if (k0 < d0 && k0 > p.lower) return R(-1, 0.4, "%K below %D", [], m);
    return R(0, 0, "Stochastic at extreme without cross", [], m);
  }, { weight: 0.5 });

register("volume", "Relative Volume", "حجم نسبی", "indicator",
  { period: I(20, 5, 200), threshold: F(1.3, 1.0, 10, "RVOL that counts as participation"), min_rvol: F(0.4, 0, 1, "Block all trades below this RVOL (0 = off)") },
  (ctx, p) => {
    need(ctx, p.period + 1);
    const v = ctx.volumes;
    let s = 0;
    for (let i = v.length - p.period - 1; i < v.length - 1; i++) s += v[i];
    const avg = s / p.period;
    if (avg <= 0) throw new NoData("zero average volume");
    const rvol = v[v.length - 1] / avg;
    const blocks = p.min_rvol && rvol < p.min_rvol ? ["LONG", "SHORT"] : [];
    const c = ctx.last;
    if (rvol >= p.threshold && c.close !== c.open) {
      const d = c.close > c.open ? 1 : -1;
      return R(d, Math.min(1, (rvol - 1) / Math.max(0.01, p.threshold)), `RVOL ${f2(rvol)} on ${d > 0 ? "bull" : "bear"} candle`, blocks, { rvol });
    }
    return R(0, 0, `RVOL ${f2(rvol)}` + (blocks.length ? " too low" : ""), blocks, { rvol });
  }, { weight: 0.75 });

// ------------------------------------------------------------------ structure
register("market_structure", "Market Structure", "ساختار بازار", "structure", { ...SWING },
  (ctx, p) => {
    need(ctx, 40);
    const s = ctx.structure(p.swing_left, p.swing_right);
    const hs = s.swings.filter((x) => x.kind === "H" && x.label).map((x) => x.label).slice(-2);
    const ls = s.swings.filter((x) => x.kind === "L" && x.label).map((x) => x.label).slice(-2);
    const cnt = (a, v) => a.filter((x) => x === v).length;
    const bull = cnt(hs, "HH") + cnt(ls, "HL"), bear = cnt(hs, "LH") + cnt(ls, "LL");
    const labels = [...hs, ...ls].join(",");
    const m = { trend: s.trend, swings: labels };
    if (s.trend === "bull" && bull >= bear) return R(1, 0.5 + 0.125 * bull, `Bullish structure (${labels})`, [], m);
    if (s.trend === "bear" && bear >= bull) return R(-1, 0.5 + 0.125 * bear, `Bearish structure (${labels})`, [], m);
    return R(0, 0, `Mixed structure (${s.trend}; ${labels})`, [], m);
  }, { weight: 1.5, description: "HH/HL vs LH/LL trend from confirmed swings" });

register("bos_choch", "BOS / CHoCH", "شکست ساختار BOS/CHoCH", "structure", { ...SWING, max_age: I(12, 1, 100, "Max bars since the break") },
  (ctx, p) => {
    need(ctx, 40);
    const ev = ctx.structure(p.swing_left, p.swing_right).lastEvent;
    if (!ev) return R(0, 0, "No structure break yet");
    const age = ctx.candles.length - 1 - ev.idx;
    if (age > p.max_age) return R(0, 0, `Last ${ev.kind} is ${age} bars old`, [], { age, kind: ev.kind });
    const d = ev.direction === "bull" ? 1 : -1;
    const strength = (ev.kind === "BOS" ? 1 : 0.8) * (1 - (age / (p.max_age + 1)) * 0.5);
    return R(d, strength, `${ev.direction} ${ev.kind} at ${g(ev.level)} (${age} bars ago)`, [], { kind: ev.kind, level: ev.level, age });
  }, { weight: 1.25 });

register("liquidity_sweep", "Liquidity Sweep", "جاروی نقدینگی", "structure", { ...SWING, lookback: I(3, 1, 20, "Bars to look back for the sweep") },
  (ctx, p) => {
    need(ctx, 40);
    const s = ctx.structure(p.swing_left, p.swing_right);
    const sw = detectSweep(ctx.candles, s.swings, p.swing_right, p.lookback);
    if (!sw) return R(0, 0, "No recent liquidity sweep");
    return R(sw.direction === "bull" ? 1 : -1, 1, `${sw.side} liquidity swept at ${g(sw.level)}`, [], sw);
  });

// ------------------------------------------------------------------ SMC
register("order_block", "Order Block", "اردر بلاک", "smc", { ...SWING, ob_lookback: I(10, 2, 50) },
  (ctx, p) => {
    need(ctx, 40);
    const s = ctx.structure(p.swing_left, p.swing_right);
    const obs = smc.orderBlocks(ctx.candles, s, p.ob_lookback).filter((z) => !z.mitigated);
    const c = ctx.last;
    for (const z of obs.slice().reverse()) {
      if (z.idx >= ctx.candles.length - 1) continue;
      if (smc.touching(z, c)) {
        if (z.direction === "bull" && c.close > z.bottom) return R(1, 1, `Reacting from bullish OB ${g(z.bottom)}-${g(z.top)}`, [], { top: z.top, bottom: z.bottom });
        if (z.direction === "bear" && c.close < z.top) return R(-1, 1, `Reacting from bearish OB ${g(z.bottom)}-${g(z.top)}`, [], { top: z.top, bottom: z.bottom });
      }
    }
    return R(0, 0, `No active order block touched (${obs.length} unmitigated)`, [], { active: obs.length });
  });

register("fvg", "Fair Value Gap", "شکاف ارزش منصفانه FVG", "smc", { min_size_atr: F(0.2, 0, 5, "Minimum gap size in ATR"), lookback: I(40, 5, 300) },
  (ctx, p) => {
    need(ctx, 30);
    const a = needAtr(ctx);
    const zones = smc.fairValueGaps(ctx.candles, p.min_size_atr, a, p.lookback);
    const c = ctx.last, n = ctx.candles.length;
    const fresh = zones.filter((z) => z.idx >= n - 2);
    if (fresh.length) {
      const z = fresh[fresh.length - 1];
      return R(z.direction === "bull" ? 1 : -1, 0.7, `New ${z.direction} FVG (displacement) ${g(z.bottom)}-${g(z.top)}`, [], { top: z.top, bottom: z.bottom });
    }
    for (const z of zones.filter((z) => !z.mitigated && z.idx < n - 1).reverse())
      if (smc.touching(z, c)) return R(z.direction === "bull" ? 1 : -1, 1, `Price retesting ${z.direction} FVG ${g(z.bottom)}-${g(z.top)}`, [], { top: z.top, bottom: z.bottom });
    return R(0, 0, `No FVG interaction (${zones.length} gaps)`);
  });

register("smc", "SMC Premium/Discount", "SMC پریمیوم/دیسکانت", "smc",
  { ...SWING, block_wrong_zone: B(false, "Block LONG in premium and SHORT in discount"), liquidity_tolerance_atr: F(0.15, 0.01, 2, "Equal highs/lows tolerance (ATR)") },
  (ctx, p) => {
    need(ctx, 40);
    const a = needAtr(ctx);
    const s = ctx.structure(p.swing_left, p.swing_right);
    const pdz = smc.premiumDiscount(s, ctx.last.close);
    if (!pdz) throw new NoData("no dealing range yet");
    const pools = smc.liquidityPools(s.swings, p.liquidity_tolerance_atr * a);
    const idm = smc.inducement(s);
    const blocks = p.block_wrong_zone ? (pdz.zone === "premium" ? ["LONG"] : ["SHORT"]) : [];
    const m = { zone: pdz.zone, position: pdz.position, pools: pools.length, inducement: idm ? idm.level : null };
    if (pdz.zone === "discount" && s.trend === "bull") return R(1, 1 - pdz.position, `Bull trend, price in discount (${pct0(pdz.position)})`, blocks, m);
    if (pdz.zone === "premium" && s.trend === "bear") return R(-1, pdz.position, `Bear trend, price in premium (${pct0(pdz.position)})`, blocks, m);
    return R(0, 0, `Price in ${pdz.zone} (${pct0(pdz.position)}), trend ${s.trend}`, blocks, m);
  });

// ------------------------------------------------------------------ price action
register("price_action", "Price Action", "پرایس اکشن", "price_action", { body_ratio: F(0.6, 0.3, 1), range_atr: F(1.2, 0.5, 5) },
  (ctx, p) => {
    need(ctx, 20);
    const a = needAtr(ctx);
    const prev = ctx.candles[ctx.candles.length - 2], c = ctx.last;
    const pat = pa.reversalPattern(prev, c);
    const sc = pa.strongCandle(c, a, p.body_ratio, p.range_atr);
    if (pat) return R(pat[0] === "bull" ? 1 : -1, 0.8 + (sc === pat[0] ? 0.2 : 0), pat[1].replace(/_/g, " "), [], { pattern: pat[1], strong: sc });
    if (sc) return R(sc === "bull" ? 1 : -1, 0.7, `Strong ${sc} candle`, [], { strong: sc });
    return R(0, 0, "No actionable candle");
  });

register("support_resistance", "Support / Resistance", "حمایت و مقاومت", "price_action",
  { ...SWING, tolerance_atr: F(0.3, 0.05, 3), min_touches: I(2, 1, 10), min_room_atr: F(0.75, 0, 10, "Block if the opposing level is closer than this (ATR)") },
  (ctx, p) => {
    need(ctx, 50);
    const a = needAtr(ctx);
    const s = ctx.structure(p.swing_left, p.swing_right);
    const levels = pa.srLevels(s.swings, p.tolerance_atr * a, p.min_touches);
    if (!levels.length) return R(0, 0, "No S/R levels with enough touches");
    const c = ctx.last.close;
    const above = levels.filter((l) => l.level > c).map((l) => l.level), below = levels.filter((l) => l.level < c).map((l) => l.level);
    const blocks = [];
    const roomUp = above.length ? (Math.min(...above) - c) / a : null;
    const roomDn = below.length ? (c - Math.max(...below)) / a : null;
    if (p.min_room_atr) {
      if (roomUp !== null && roomUp < p.min_room_atr) blocks.push("LONG");
      if (roomDn !== null && roomDn < p.min_room_atr) blocks.push("SHORT");
    }
    const it = pa.levelInteraction(ctx.candles, levels, p.tolerance_atr * a);
    const m = { levels: levels.length, room_up_atr: roomUp, room_down_atr: roomDn };
    let note = "";
    if (blocks.includes("LONG")) note += `; resistance only ${f2(roomUp)} ATR above (< ${fstr(p.min_room_atr)}) - LONG blocked`;
    if (blocks.includes("SHORT")) note += `; support only ${f2(roomDn)} ATR below (< ${fstr(p.min_room_atr)}) - SHORT blocked`;
    if (it) return R(it.direction === "bull" ? 1 : -1, Math.min(1, 0.6 + 0.1 * it.touches), `${it.type.replace(/_/g, " ")} @ ${g(it.level)}` + note, blocks, m);
    return R(0, 0, "No level interaction" + note, blocks, m);
  });

// ------------------------------------------------------------------ quant
register("mathematical", "Quant / Mathematical", "فیلتر ریاضی و کمی", "quant",
  { er_period: I(20, 5, 200, "Efficiency ratio period"), min_er: F(0.10, 0, 1, "Block when market is less efficient"), momentum_period: I(10, 2, 100), z_threshold: F(0.8, 0, 5, "Momentum z-score to vote"), hurst_min: F(0.0, 0, 1, "Block when Hurst is below this (0 = off)") },
  (ctx, p) => {
    need(ctx, Math.max(130, p.er_period + 2));
    const er = qt.efficiencyRatio(ctx.closes, p.er_period), mz = qt.momentumZ(ctx.closes, p.momentum_period);
    if (er === null || mz === null) throw new NoData("insufficient history");
    const hurst = qt.hurstRs(ctx.closes.slice(-257));
    const s = ctx.structure();
    const m = { efficiency_ratio: er, momentum_z: mz, hurst, displacement_z: qt.displacementZ(ctx.candles), range_expansion: qt.rangeExpansion(ctx.candles), geometry: (qt.pivotGeometry(s.swings) || {}).shape ?? null, skew: (qt.returnDistribution(ctx.closes) || {}).skew ?? null };
    let blocks = [];
    if (er < p.min_er) blocks = ["LONG", "SHORT"];
    if (p.hurst_min && hurst !== null && hurst < p.hurst_min) blocks = ["LONG", "SHORT"];
    if (Math.abs(mz) >= p.z_threshold)
      return R(mz > 0 ? 1 : -1, Math.min(1, Math.abs(mz) / (2 * Math.max(p.z_threshold, 0.1))) * (0.5 + er / 2), `Momentum z=${f2(mz)}, ER=${f2(er)}`, blocks, m);
    return R(0, 0, `Weak momentum z=${f2(mz)}, ER=${f2(er)}`, blocks, m);
  }, { weight: 1.0 });

register("volatility", "Volatility Regime", "رژیم نوسان", "quant",
  { atr_period: I(14, 2, 100), lookback: I(200, 50, 1000), min_percentile: F(0.10, 0, 1, "Block in dead markets"), max_percentile: F(0.97, 0, 1, "Block in chaotic markets") },
  (ctx, p) => {
    need(ctx, p.atr_period + 40);
    const reg = qt.volatilityRegime(ctx.atrSeries(p.atr_period), p.lookback);
    if (!reg) throw new NoData("not enough ATR history");
    const blocks = !(p.min_percentile <= reg.percentile && reg.percentile <= p.max_percentile) ? ["LONG", "SHORT"] : [];
    return R(0, 0, `ATR percentile ${pct0(reg.percentile)} (${reg.regime})` + (blocks.length ? " - trading blocked" : ""), blocks, reg);
  }, { directional: false });

export const HTF_MAP = { "1m": "5m", "5m": "15m", "15m": "1h", "30m": "2h", "1h": "4h", "2h": "8h", "4h": "1d", "8h": "1d", "12h": "1d", "1d": "1w" };

register("htf", "Higher Timeframe Confirmation", "تأیید تایم‌فریم بالاتر", "structure",
  { timeframe: { type: "choice", default: "auto", choices: ["auto", "5m", "15m", "1h", "2h", "4h", "8h", "1d", "1w"] }, ema_period: I(50, 5, 300), block_counter_trend: B(true, "Block trades against the HTF trend") },
  (ctx, p) => {
    const htf = p.timeframe === "auto" ? HTF_MAP[ctx.timeframe] : p.timeframe;
    if (!htf || tfMs(htf) <= tfMs(ctx.timeframe)) throw new Error(`HTF ${htf} must be higher than ${ctx.timeframe}`);
    ctx.require("htf");
    const raw = (ctx.htfCandles || {})[htf];
    if (!raw || !raw.length) throw new NoData(`no ${htf} candles`);
    const cs = raw.filter((c) => c.ts + tfMs(htf) <= ctx.barCloseMs);
    if (cs.length < p.ema_period + 5) throw new NoData(`need ${p.ema_period + 5} closed ${htf} candles, have ${cs.length}`);
    const closes = cs.map((c) => c.close);
    const e = ind.ema(closes, p.ema_period);
    const e0 = e[e.length - 1], e3 = e[e.length - 4];
    const trend = analyze(cs).trend;
    const last = closes[closes.length - 1];
    const up = last > e0 && e0 > e3, dn = last < e0 && e0 < e3;
    const m = { htf, ema: e0, structure: trend };
    if (up && trend !== "bear") return R(1, trend === "bull" ? 1 : 0.6, `${htf} uptrend (EMA${p.ema_period} rising, ${trend})`, p.block_counter_trend ? ["SHORT"] : [], m);
    if (dn && trend !== "bull") return R(-1, trend === "bear" ? 1 : 0.6, `${htf} downtrend (EMA${p.ema_period} falling, ${trend})`, p.block_counter_trend ? ["LONG"] : [], m);
    return R(0, 0, `${htf} undecided (${trend})`, [], m);
  }, { weight: 1.5 });

// ------------------------------------------------------------------ order flow
function trades(ctx) {
  if (ctx.mode === "backtest") throw new NoData("historical trade tape is not available from KuCoin public REST");
  ctx.require("trades");
  if (!ctx.trades || !ctx.trades.length) throw new NoData("no recent trades");
  return ctx.trades;
}

register("volume_delta", "Volume Delta (taker flow)", "دلتای حجم", "orderflow", { threshold: F(0.15, 0.01, 1, "|buy-sell|/total needed to vote") },
  (ctx, p) => {
    const tr = trades(ctx);
    let buy = 0, sell = 0;
    for (const t of tr) { if (t.side === "buy") buy += Number(t.size); else if (t.side === "sell") sell += Number(t.size); }
    const tot = buy + sell;
    if (tot <= 0) throw new NoData("zero traded size");
    const ratio = (buy - sell) / tot;
    const m = { buy, sell, delta_ratio: ratio, trades: tr.length };
    if (Math.abs(ratio) >= p.threshold) return R(ratio > 0 ? 1 : -1, Math.min(1, Math.abs(ratio) / (2 * p.threshold)), `Taker delta ${signedPct0(ratio)} over last ${tr.length} trades`, [], m);
    return R(0, 0, `Balanced taker flow ${signedPct0(ratio)}`, [], m);
  }, { weight: 0.75 });

register("cvd", "Cumulative Volume Delta", "CVD", "orderflow", { min_trades: I(30, 5, 1000), divergence_block: B(true, "Block when CVD diverges from price") },
  (ctx, p) => {
    const tr = trades(ctx).slice().sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
    if (tr.length < p.min_trades) throw new NoData(`need ${p.min_trades} trades, have ${tr.length}`);
    let cvd = 0;
    const series = [];
    for (const t of tr) { cvd += Number(t.size) * (t.side === "buy" ? 1 : -1); series.push([cvd, Number(t.price)]); }
    const half = Math.floor(series.length / 2);
    const dC = series[series.length - 1][0] - series[half][0], dP = series[series.length - 1][1] - series[half][1];
    const m = { cvd, cvd_change: dC, price_change: dP, trades: tr.length };
    const blocks = p.divergence_block && dP * dC < 0 ? (dP > 0 ? ["LONG"] : ["SHORT"]) : [];
    if (dC > 0) return R(1, 0.7, "CVD rising", blocks, m);
    if (dC < 0) return R(-1, 0.7, "CVD falling", blocks, m);
    return R(0, 0, "CVD flat", blocks, m);
  }, { weight: 0.75 });

register("open_interest", "Open Interest", "اوپن اینترست", "orderflow", { lookback_minutes: I(240, 5, 10080), min_change_pct: F(0.5, 0, 50) },
  (ctx, p) => {
    if (ctx.mode === "backtest") throw new NoData("KuCoin public REST has no open-interest history");
    ctx.require("open_interest");
    const s = ctx.oiSeries || [];
    if (s.length < 2) throw new NoData("collecting OI snapshots (need >= 2)");
    const endTs = s[s.length - 1][0];
    const base = s.filter((x) => x[0] <= endTs - p.lookback_minutes * 60000);
    if (!base.length) throw new NoData(`OI history spans ${fixed((endTs - s[0][0]) / 60000, 0)} min, need ${p.lookback_minutes}`);
    const b = base[base.length - 1];
    if (!b[1]) throw new NoData("zero OI baseline");
    const oiChg = ((s[s.length - 1][1] - b[1]) / b[1]) * 100;
    let pxChg = ctx.closes.length > 1 ? ctx.last.close - ctx.closes[ctx.closes.length - 2] : 0;
    if (b[2]) pxChg = ctx.last.close - Number(b[2]);
    const m = { oi_change_pct: oiChg, price_change: pxChg };
    if (oiChg >= p.min_change_pct) {
      const d = pxChg > 0 ? 1 : -1;
      return R(d, Math.min(1, oiChg / (4 * Math.max(p.min_change_pct, 0.1))), `OI +${f2(oiChg)}% with price ${d > 0 ? "up" : "down"} (new positions)`, [], m);
    }
    return R(0, 0, `OI change ${oiChg >= 0 ? "+" : ""}${f2(oiChg)}% (no conviction)`, [], m);
  }, { weight: 0.75 });

register("funding_rate", "Funding Rate", "نرخ فاندینگ", "orderflow", { extreme: F(0.0005, 0.00001, 0.01, "Absolute funding considered crowded (0.0005 = 0.05%)") },
  (ctx, p) => {
    ctx.require("funding");
    const fr = ctx.fundingRate;
    if (fr === null || fr === undefined) throw new NoData("funding rate unavailable");
    const fp = pct(fr, 4);
    if (fr >= p.extreme) return R(-1, 0.6, `Funding ${fp} crowded longs`, ["LONG"], { funding: fr });
    if (fr <= -p.extreme) return R(1, 0.6, `Funding ${fp} crowded shorts`, ["SHORT"], { funding: fr });
    return R(0, 0, `Funding ${fp} neutral`, [], { funding: fr });
  }, { weight: 0.5 });
