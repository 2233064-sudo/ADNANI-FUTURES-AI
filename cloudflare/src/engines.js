// Port of adnani/engines/{features,rules}.py (last closed bar only) + live shadow bookkeeping.
// Research only: shadow engines never issue signals, never notify, never send orders.
import * as ind from "./indicators.js";
import { tfMs } from "./kucoin.js";
import * as rk from "./risk.js";
import { simulate } from "./sim.js";

export const ENGINES = {
  baseline: { fa: "موتور پایه (فیلترهای فعلی)", family: "baseline" },
  A_math: { fa: "A: پرایس‌اکشن ریاضی", family: "rule" },
  B_smc: { fa: "B: اسمارت‌مانی و نقدینگی", family: "rule" },
  C_quant: { fa: "C: کوانت و آماری", family: "rule" },
  D_orderflow: { fa: "D: اردرفلو و مشتقات (فقط زنده)", family: "rule" },
  E_mtf: { fa: "E: چندتایم‌فریمی", family: "rule" },
  center: { fa: "مرکز تصمیم‌گیری ترکیبی", family: "center" },
};
export const REGIMES = ["ABNORMAL", "BREAKOUT", "REVERSAL", "TRENDING", "CHOPPY", "HIGH_VOLATILITY", "LOW_VOLATILITY", "RANGING"];
export const REGIME_FA = { ABNORMAL: "غیرعادی", BREAKOUT: "شکست", REVERSAL: "بازگشت", TRENDING: "روند", CHOPPY: "پرنوسان بی‌جهت", HIGH_VOLATILITY: "نوسان بالا", LOW_VOLATILITY: "نوسان پایین", RANGING: "رنج", UNKNOWN: "نامشخص" };
export const MTF_KEYS = { "1h": ["4h", "1d"], "15m": ["1h", "4h", "1d"], "5m": ["1h", "4h", "1d"], "4h": ["1d"] };

const sum = (a) => a.reduce((x, y) => x + y, 0);
function autocorr(x) {
  const n = x.length;
  if (n < 10) return 0;
  const m = sum(x) / n;
  let num = 0, den = 0;
  for (let k = 1; k < n; k++) num += (x[k] - m) * (x[k - 1] - m);
  for (const v of x) den += (v - m) ** 2;
  return den > 0 ? num / den : 0;
}
function swings(c, left = 3, right = 3) {
  const hs = [], ls = [];
  for (let j = left; j < c.length - right; j++) {
    const h = c[j].high, lo = c[j].low;
    let isH = true, isL = true;
    for (let k = j - left; k < j; k++) { if (!(h > c[k].high)) isH = false; if (!(lo < c[k].low)) isL = false; }
    for (let k = j + 1; k <= j + right; k++) { if (!(h >= c[k].high)) isH = false; if (!(lo <= c[k].low)) isL = false; }
    if (isH) hs.push([j + right, h]);
    if (isL) ls.push([j + right, lo]);
  }
  return [hs, ls];
}
const bisectRight = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x < a[m]) hi = m; else lo = m + 1; } return lo; };

export function htfBiasSeries(htf) {
  const cl = htf.map((c) => c.close), e20 = ind.ema(cl, 20), e50 = ind.ema(cl, 50);
  return htf.map((_, k) => {
    if (k < 53 || e20[k] == null || e50[k] == null || e20[k - 3] == null) return 0;
    const up = e20[k] > e50[k] && cl[k] > e20[k] && e20[k] > e20[k - 3];
    const dn = e20[k] < e50[k] && cl[k] < e20[k] && e20[k] < e20[k - 3];
    return up ? 1 : dn ? -1 : 0;
  });
}

/** Features of the last candle of `candles` (all closed). Same definitions as adnani/engines/features.py. */
export function features(candles, tf, htf = {}) {
  const n = candles.length, i = n - 1;
  const hi = candles.map((c) => c.high), lo = candles.map((c) => c.low), cl = candles.map((c) => c.close), op = candles.map((c) => c.open);
  const atr = ind.atr(hi, lo, cl, 14), tr = ind.trueRange(hi, lo, cl), e20 = ind.ema(cl, 20);
  const ok = (j) => j >= 210 && atr[j] != null && atr[j] > 0 && atr[j - 1] != null;
  if (!ok(i)) return null;
  const lr = [0];
  for (let k = 1; k < n; k++) lr.push(cl[k - 1] > 0 && cl[k] > 0 ? Math.log(cl[k] / cl[k - 1]) : 0);
  const [hs, ls] = swings(candles);
  const hsC = hs.map((x) => x[0]), lsC = ls.map((x) => x[0]);
  const hhAt = (j) => {
    if (!ok(j)) return 0;
    const kh = bisectRight(hsC, j), kl = bisectRight(lsC, j);
    if (kh < 2 || kl < 2) return 0;
    const h1 = hs[kh - 1][1], h0 = hs[kh - 2][1], l1 = ls[kl - 1][1], l0 = ls[kl - 2][1];
    return h1 > h0 && l1 > l0 ? 1 : h1 < h0 && l1 < l0 ? -1 : 0;
  };
  const a = atr[i];
  const sd = ind.stdev(lr.slice(i - 100, i));
  const ret_z = sd > 0 ? lr[i] / sd : 0;
  const mom = (cl[i] - cl[i - 10]) / (a * Math.sqrt(10));
  let path = 0; for (let k = i - 19; k <= i; k++) path += Math.abs(cl[k] - cl[k - 1]);
  const er = path > 0 ? Math.abs(cl[i] - cl[i - 20]) / path : 0;
  const bodies = []; for (let k = i - 19; k <= i; k++) bodies.push(cl[k] - op[k]);
  const bsum = sum(bodies.map(Math.abs));
  const updown = bsum > 0 ? sum(bodies) / bsum : 0;
  const tr5 = sum(tr.slice(i - 4, i + 1)) / 5, tr50 = sum(tr.slice(i - 49, i + 1)) / 50;
  const p50 = sum(tr.slice(i - 50, i));
  const h20 = Math.max(...hi.slice(i - 20, i)), l20 = Math.min(...lo.slice(i - 20, i));
  const w50 = cl.slice(i - 49, i + 1), m50 = sum(w50) / 50, s50 = ind.stdev(w50);
  const h100 = Math.max(...hi.slice(i - 99, i + 1)), l100 = Math.min(...lo.slice(i - 99, i + 1));
  const ap = []; for (let k = i - 200; k < i; k++) if (atr[k] != null && cl[k] > 0) ap.push(atr[k] / cl[k]);
  const cur = a / cl[i];
  let cross = 0;
  if (e20[i] != null && e20[i - 1] != null) { if (cl[i] > e20[i] && cl[i - 1] <= e20[i - 1]) cross = 1; else if (cl[i] < e20[i] && cl[i - 1] >= e20[i - 1]) cross = -1; }
  const f = {
    i, atr: a, ret_z, mom, er, updown, compression: tr50 > 0 ? tr5 / tr50 : 1,
    compression_prev: p50 > 0 ? (sum(tr.slice(i - 5, i)) / 5) / (p50 / 50) : 1,
    breakout: cl[i] > h20 ? 1 : cl[i] < l20 ? -1 : 0, abnormal: Math.abs(ret_z) > 4 || tr[i] > 4 * atr[i - 1] ? 1 : 0,
    vol_cluster: autocorr(lr.slice(i - 99, i + 1).map(Math.abs)), ac1: autocorr(lr.slice(i - 99, i + 1)),
    z50: s50 > 0 ? (cl[i] - m50) / s50 : 0, hh_hl: hhAt(i), hh_hl_prev: hhAt(i - 5),
    range_pos: h100 > l100 ? (cl[i] - l100) / (h100 - l100) : 0.5,
    atr_pct: ap.length ? ap.filter((x) => x < cur).length / ap.length : 0.5, ema20_cross: cross,
  };
  const closeMs = candles[i].ts + tfMs(tf);
  for (const [k, v] of Object.entries(htf || {})) {
    if (!v || !v.length) { f[`htf:${k}`] = 0; continue; }
    const ts = v.map((c) => c.ts + tfMs(k)), bias = htfBiasSeries(v);
    const j = bisectRight(ts, closeMs) - 1;
    f[`htf:${k}`] = j >= 0 ? bias[j] : 0;
  }
  return f;
}

export function regime(f) {
  if (!f) return "UNKNOWN";
  if (f.abnormal) return "ABNORMAL";
  if (f.breakout !== 0 && f.compression_prev < 0.8) return "BREAKOUT";
  if (f.hh_hl !== 0 && f.hh_hl_prev === -f.hh_hl) return "REVERSAL";
  if (f.er >= 0.35) return "TRENDING";
  if (f.er < 0.12) return "CHOPPY";
  if (f.atr_pct >= 0.8) return "HIGH_VOLATILITY";
  if (f.atr_pct <= 0.2) return "LOW_VOLATILITY";
  return "RANGING";
}
const D = (x) => (x > 0 ? "LONG" : x < 0 ? "SHORT" : null);
export const votes = (results) => Object.fromEntries(results.map((r) => [r.filter_id, r.status === "OK" && r.directional ? r.vote : 0]));

export function engineA(f) {
  if (!f || f.abnormal) return [null, 0, "no data / abnormal"];
  const d = f.hh_hl;
  if (d === 0 || f.mom * d <= 0.5 || f.updown * d <= 0) return [null, 0, "structure/momentum not aligned"];
  return [D(d), Math.min(1, Math.abs(f.mom) / 3), `structure ${d > 0 ? "+" : "-"}1, mom ${f.mom.toFixed(2)}`];
}
export function engineB(f, v) {
  const sw = v.liquidity_sweep || 0;
  if (sw === 0) return [null, 0, "no liquidity sweep"];
  const conf = ["bos_choch", "fvg", "order_block"].filter((k) => (v[k] || 0) === sw);
  if (!conf.length || (v.smc || 0) === -sw) return [null, 0, "sweep without confirmation or against premium/discount"];
  return [D(sw), conf.length / 3, "sweep + " + conf.join(",")];
}
export function engineC(f) {
  if (!f || f.abnormal) return [null, 0, "no data / abnormal"];
  if (f.er >= 0.3 && Math.abs(f.mom) > 1) return [D(f.mom > 0 ? 1 : -1), Math.min(1, Math.abs(f.mom) / 3), `momentum er ${f.er.toFixed(2)}`];
  if (f.er < 0.2 && Math.abs(f.z50) > 2 && f.ac1 < 0) return [D(f.z50 > 0 ? -1 : 1), Math.min(1, Math.abs(f.z50) / 4), `mean reversion z ${f.z50.toFixed(2)}`];
  return [null, 0, "no statistical setup"];
}
export function engineD(f, v) {
  const nz = ["volume_delta", "cvd", "open_interest", "funding_rate"].map((k) => v[k] || 0).filter((x) => x);
  if (nz.length < 2 || new Set(nz).size > 1) return [null, 0, "order-flow data missing or conflicting"];
  return [D(nz[0]), nz.length / 4, "order flow aligned"];
}
export function htfBias(f, keys) {
  if (!f) return 0;
  const b = keys.map((k) => f[`htf:${k}`] || 0);
  if (b.length && b.every((x) => x === 1)) return 1;
  if (b.length && b.every((x) => x === -1)) return -1;
  return 0;
}
export function engineE(f, v, keys) {
  const b = htfBias(f, keys);
  if (b === 0) return [null, 0, "higher timeframes not aligned"];
  if (f.abnormal || f.ema20_cross !== b) return [null, 0, "no entry trigger"];
  return [D(b), 0.5, `HTF ${keys.join("/")} ${b > 0 ? "+" : "-"}1, EMA20 re-cross`];
}
export function decisionCenter(f, v, baselineDir, keys) {
  if (!f) return [null, 0, "no data"];
  const rg = regime(f);
  if (rg === "CHOPPY" || rg === "ABNORMAL") return [null, 0, `regime ${rg}`];
  const b = htfBias(f, keys);
  if (b === 0) return [null, 0, "no HTF direction"];
  const want = D(b);
  const ds = [engineA(f)[0], engineB(f, v)[0], engineC(f)[0], baselineDir];
  const agree = ds.filter((x) => x === want).length, oppose = ds.filter((x) => x && x !== want).length;
  if (agree < 2 || oppose) return [null, 0, `consensus ${agree} agree / ${oppose} oppose`];
  return [want, agree / 4, `HTF ${b > 0 ? "+" : "-"}1, ${agree}/4 engines agree, regime ${rg}`];
}

/** All engine opinions for one bar. `baselineDir` = production decision (after its own gates). */
export function opinions(f, results, baselineDir, tf) {
  const v = votes(results), keys = MTF_KEYS[tf] || ["4h", "1d"];
  return {
    baseline: [baselineDir, baselineDir ? 1 : 0, "production engine"],
    A_math: engineA(f), B_smc: engineB(f, v), C_quant: engineC(f), D_orderflow: engineD(f, v),
    E_mtf: engineE(f, v, keys), center: decisionCenter(f, v, baselineDir, keys),
  };
}

/** Levels + net-RR gate identical to engine.decide / harness.levels_for. */
export function levelsFor(ctx, dir, s) {
  const lv = rk.structuralLevels(dir, ctx.last.close, ctx.candles, ctx.atr(14), s);
  const holdH = (s.signal_expiry_bars * (ctx.barCloseMs - ctx.last.ts)) / 3600000 / 2;
  const fund = (ctx.fundingRate || 0) * lv.entry * holdH / 8;
  const nrr = rk.netRr(dir, lv.entry, lv.stop_loss, (lv.tp1 + lv.tp2) / 2, s.taker_fee, s.slippage_bps, fund);
  if (nrr < s.min_net_rr) throw new rk.RiskError(`net RR ${nrr.toFixed(2)} < ${s.min_net_rr}`);
  return { ...lv, net_rr: nrr };
}

/** Statements that record shadow opinions (hypothetical, no portfolio gates) and resolve older open ones on the same candles. */
export async function shadowStatements(db, ctx, d, results, s, enabled, blocked, htf = null) {
  const tf = ctx.timeframe, sym = ctx.symbol, step = tfMs(tf), stmts = [];
  // 1) resolve open shadow trades of this pair on the candles already loaded (no extra subrequests)
  const open = (await db.prepare("SELECT id,engine,decision,bar_time,entry,stop_loss,tp1,tp2,expiry_bars FROM af_engine_shadow WHERE symbol=? AND timeframe=? AND status='OPEN' AND bar_time<? ORDER BY bar_time LIMIT 100").bind(sym, tf, d.bar_time).all()).results;
  const stillOpen = new Set();
  for (const o of open) {
    const fut = ctx.candles.filter((c) => c.ts > o.bar_time);
    if (!fut.length || fut[0].ts !== o.bar_time + step) {
      // the candle right after the shadow entry is no longer in the loaded window -> cannot be measured honestly
      if (ctx.candles.length && ctx.candles[0].ts > o.bar_time + step) stmts.push(db.prepare("UPDATE af_engine_shadow SET status='UNRESOLVED',resolved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='OPEN'").bind(o.id));
      else stillOpen.add(o.engine);
      continue;
    }
    const r = simulate(o.decision, o.entry, o.stop_loss, o.tp1, o.tp2, o.bar_time + step, fut, o.expiry_bars, { fee: s.taker_fee, slipBps: s.slippage_bps, finalize: fut.length >= o.expiry_bars });
    if (r.result_r === null || r.result_r === undefined || r.status === "OPEN" || r.status === "TP1_OPEN") { stillOpen.add(o.engine); continue; }
    stmts.push(db.prepare("UPDATE af_engine_shadow SET status=?,result_r=?,resolved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='OPEN'").bind(r.status, r.result_r, o.id));
  }
  // 2) every enabled engine's opinion on this closed candle (one open shadow trade per engine and pair, as in the backtest)
  let f = null;
  try { f = features(ctx.candles, tf, htf || ctx.htfCandles || {}); } catch { f = null; }
  const ops = opinions(f, results, d.decision === "LONG" || d.decision === "SHORT" ? d.decision : null, tf);
  const rg = regime(f);
  for (const [eng, [dir, score, why]] of Object.entries(ops)) {
    if (!enabled.includes(eng)) continue;
    let row = { decision: "NO_TRADE", why, lv: null };
    if (blocked) row = { decision: "NO_TRADE", why: `data: ${blocked}`, lv: null };
    else if (dir && stillOpen.has(eng)) row = { decision: "NO_TRADE", why: `busy: previous ${eng} shadow trade still open (${dir} ignored)`, lv: null };
    else if (dir) { try { row = { decision: dir, why, lv: levelsFor(ctx, dir, s) }; } catch (e) { row = { decision: "NO_TRADE", why: `risk: ${e.message}`, lv: null }; } }
    const lv = row.lv;
    stmts.push(db.prepare("INSERT OR IGNORE INTO af_engine_shadow(engine,symbol,timeframe,bar_time,decision,score,regime,reason,entry,stop_loss,tp1,tp2,expiry_bars,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(eng, sym, tf, d.bar_time, row.decision, Math.round(score * 1000) / 10, rg, String(row.why).slice(0, 300), lv ? lv.entry : null, lv ? lv.stop_loss : null, lv ? lv.tp1 : null, lv ? lv.tp2 : null, s.signal_expiry_bars, lv ? "OPEN" : "NONE"));
  }
  return { stmts, features: f, regime: rg, opinions: ops };
}

export function stats(rows) {
  // unresolved rows (result_r null) are excluded - Number(null) would silently become a 0R trade
  const rs = rows.filter((r) => r.result_r !== null && r.result_r !== undefined).map((r) => Number(r.result_r)).filter(Number.isFinite);
  const wins = rs.filter((x) => x > 0), losses = rs.filter((x) => x <= 0);
  const gw = sum(wins), gl = -sum(losses);
  return { trades: rs.length, win_rate: rs.length ? wins.length / rs.length : null, profit_factor: gl > 0 ? gw / gl : null,
    expectancy_r: rs.length ? sum(rs) / rs.length : null, net_r: sum(rs), sample_ok: rs.length >= 30 };
}
