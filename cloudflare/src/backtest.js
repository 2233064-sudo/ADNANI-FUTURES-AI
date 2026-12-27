// Port of adnani/backtest/engine.py - event-driven backtest, walk-forward OOS validation,
// grid optimisation and overfitting detection. Runs in Node, in the Worker and in the browser.
// No look-ahead: bar i sees candles[..i] only, HTF candles closed by bar i's close, the last
// published funding rate, and trades are simulated on candles[i+1..] only.
import { MarketContext } from "./context.js";
import { MIN_BARS, computeResults, decide } from "./engine.js";
import { tfMs } from "./kucoin.js";
import { metrics } from "./metrics.js";
import { simulate } from "./sim.js";
import { round } from "./pyfmt.js";

const bisectRight = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x < a[m]) hi = m; else lo = m + 1; } return lo; };
export const day = (ms) => new Date(ms).toISOString().slice(0, 10);
export const barsPerYear = (tf) => (365 * 24 * 3600000) / tfMs(tf);

export function precompute(symbol, tf, candles, htf, funding, filtersCfg, { window = 300, start = null, end = null, progress = null } = {}) {
  const step = tfMs(tf), fTs = funding.map((f) => f[0]);
  const htfTs = Object.fromEntries(Object.entries(htf).map(([k, v]) => [k, v.map((c) => c.ts + tfMs(k))]));
  const first = Math.max(MIN_BARS, start === null || start === undefined ? window : start);
  const last = Math.min(candles.length - 2, end !== null && end !== undefined ? end : candles.length - 2);
  const out = [];
  for (let i = first; i <= last; i++) {
    const closeMs = candles[i].ts + step;
    const h = {};
    for (const [k, v] of Object.entries(htf)) { const j = bisectRight(htfTs[k], closeMs); h[k] = v.slice(Math.max(0, j - 400), j); }
    const fi = bisectRight(fTs, closeMs) - 1;
    const ctx = new MarketContext({ symbol, timeframe: tf, candles: candles.slice(Math.max(0, i - window + 1), i + 1), htfCandles: h, fundingRate: fi >= 0 ? funding[fi][1] : null, mode: "backtest" });
    const results = computeResults(ctx, filtersCfg);
    const atr14 = ctx.atr(14);
    const lite = new MarketContext({ symbol, timeframe: tf, candles: ctx.candles.slice(-100), fundingRate: ctx.fundingRate, mode: "backtest" });
    lite._c.set("atr14", [atr14]);
    out.push({ i, ctx: lite, results });
    if (progress && (i - first) % 50 === 0) progress(i - first, last - first + 1);
  }
  return out;
}

export function simulateRun(candles, bars, s, funding, tf, endIndexExclusive = candles.length) {
  const trades = [], dayR = {}, step = tfMs(tf);
  let busyUntil = -1;
  for (const b of bars) {
    if (b.i <= busyUntil) continue;
    if ((dayR[day(candles[b.i].ts)] || 0) <= -Math.abs(s.max_daily_loss_r)) continue;
    const d = decide(b.ctx, b.results, s);
    if (d.decision === "NO_TRADE") continue;
    const lv = d.levels;
    const r = simulate(d.decision, lv.entry, lv.stop_loss, lv.tp1, lv.tp2, candles[b.i].ts + step, candles.slice(b.i + 1, endIndexExclusive), s.signal_expiry_bars, { fee: s.taker_fee, slipBps: s.slippage_bps, funding });
    if (r.result_r === null) break; // ran out of data - not counted
    trades.push({ entry_ts: candles[b.i].ts + step, exit_ts: r.exit_ts, direction: d.decision, entry: lv.entry, stop_loss: lv.stop_loss, tp1: lv.tp1, tp2: lv.tp2, status: r.status, result_r: r.result_r, funding_paid: r.funding, funding_price_basis: r.funding_price_basis, bars: r.bars_held, score: d.setup_score, quality: d.quality, bar_index: b.i, agree: d.agree });
    const ed = day(r.exit_ts);
    dayR[ed] = (dayR[ed] || 0) + r.result_r;
    busyUntil = b.i + r.bars_held + s.cooldown_bars;
  }
  return trades;
}

export function backtest(symbol, tf, candles, htf, funding, snapshot, opts = {}) {
  const bars = precompute(symbol, tf, candles, htf, funding, snapshot.filters, opts);
  const s = snapshot.settings;
  const trades = simulateRun(candles, bars, s, funding, tf);
  const m = metrics(trades, s.account_equity, s.risk_pct, barsPerYear(tf), bars.length);
  m.bars_evaluated = bars.length;
  m.filter_status_counts = bars.length ? Object.fromEntries(bars[bars.length - 1].results.map((r) => [r.filter_id, r.status])) : {};
  return { metrics: m, trades };
}

export const DEFAULT_GRID = { min_score: [30.0, 40.0, 50.0], min_agree: [3, 4], rr_tp1: [1.5, 2.0] };
function product(lists) { return lists.reduce((acc, l) => acc.flatMap((a) => l.map((x) => [...a, x])), [[]]); }

export function optimise(candles, bars, settings, funding, tf, grid = DEFAULT_GRID, minTrades = 10, endIndexExclusive = candles.length) {
  const keys = Object.keys(grid);
  let best = null;
  const tried = [];
  for (const combo of product(keys.map((k) => grid[k]))) {
    const params = Object.fromEntries(keys.map((k, j) => [k, combo[j]]));
    const s = { ...settings, ...params };
    const m = metrics(simulateRun(candles, bars, s, funding, tf, endIndexExclusive), s.account_equity, s.risk_pct);
    const score = m.total_trades >= minTrades && m.expectancy_r !== null ? m.expectancy_r : -Infinity;
    tried.push({ params, trades: m.total_trades, expectancy_r: m.expectancy_r, profit_factor: m.profit_factor });
    if (Number.isFinite(score) && (best === null || score > best[0])) best = [score, params, m];
  }
  return [best, tried];
}

const short = (m) => Object.fromEntries(["total_trades", "win_rate", "profit_factor", "net_r", "expectancy_r", "max_drawdown_r"].map((k) => [k, m[k]]));

export function walkForward(symbol, tf, candles, htf, funding, snapshot, { folds = 4, isRatio = 0.7, window = 300, grid = DEFAULT_GRID, progress = null, bars = null, start = null } = {}) {
  const all = bars || precompute(symbol, tf, candles, htf, funding, snapshot.filters, { window, start, progress });
  if (all.length < folds * 50) throw new Error(`not enough bars for ${folds} folds (${all.length})`);
  const seg = Math.floor(all.length / folds), base = snapshot.settings;
  const report = [], oosTrades = [], isExp = [], oosExp = [];
  for (let k = 0; k < folds; k++) {
    const chunk = k < folds - 1 ? all.slice(k * seg, (k + 1) * seg) : all.slice(k * seg);
    const cut = Math.trunc(chunk.length * isRatio);
    const isB = chunk.slice(0, cut), oosB = chunk.slice(cut);
    const foldEndExclusive = k < folds - 1 ? all[(k + 1) * seg].i : candles.length;
    const isEndExclusive = oosB.length ? oosB[0].i : foldEndExclusive;
    const [best, tried] = optimise(candles, isB, base, funding, tf, grid, 5, isEndExclusive);
    const params = best ? best[1] : {};
    const s = best ? { ...base, ...params } : { ...base };
    const mIs = best ? best[2] : metrics(simulateRun(candles, isB, s, funding, tf, isEndExclusive), s.account_equity, s.risk_pct);
    const optimizationStatus = best ? "OPTIMIZED" : "INSUFFICIENT_TRADES";
    const tOos = simulateRun(candles, oosB, s, funding, tf, foldEndExclusive);
    for (const t of tOos) { t.oos = true; t.fold = k; }
    const mOos = metrics(tOos, s.account_equity, s.risk_pct);
    report.push({ fold: k, is_bars: isB.length, oos_bars: oosB.length, best_params: best ? params : null, optimization_status: optimizationStatus, is: short(mIs), oos: short(mOos), combos_tested: tried.length });
    oosTrades.push(...tOos);
    if (mIs.expectancy_r !== null) isExp.push(mIs.expectancy_r);
    if (mOos.expectancy_r !== null) oosExp.push(mOos.expectancy_r);
  }
  const oosSpanBars = report.reduce((n, f) => n + f.oos_bars, 0);
  const agg = metrics(oosTrades, base.account_equity, base.risk_pct, barsPerYear(tf), oosSpanBars);
  // Folds are independent test windows with reset portfolio state. A single
  // concatenated drawdown would falsely imply one continuous OOS equity curve.
  const worstFoldDd = Math.max(0, ...report.map((f) => f.oos.max_drawdown_r || 0));
  const riskAmt = base.account_equity * base.risk_pct / 100;
  agg.max_drawdown_r = round(worstFoldDd, 3);
  agg.max_drawdown_usdt = round(worstFoldDd * riskAmt, 2);
  agg.recovery_factor = worstFoldDd > 0 ? round(agg.net_r / worstFoldDd, 3) : null;
  agg.oos_bars_evaluated = oosSpanBars;
  agg.max_drawdown_scope = "worst_single_oos_fold";
  agg.sharpe_scope = "aggregate_oos_trades_across_disjoint_folds";
  const mis = isExp.length ? isExp.reduce((a, b) => a + b, 0) / isExp.length : null;
  const moos = oosExp.length ? oosExp.reduce((a, b) => a + b, 0) / oosExp.length : null;
  const flags = [];
  if (mis !== null && moos !== null) {
    if (mis > 0 && moos <= 0) flags.push("OVERFIT: in-sample positive but out-of-sample expectancy <= 0");
    else if (mis > 0 && moos < 0.5 * mis) flags.push("DEGRADATION: OOS expectancy < 50% of in-sample");
  }
  if (report.some((f) => f.optimization_status === "INSUFFICIENT_TRADES")) flags.push("INSUFFICIENT IS SAMPLE: one or more folds had no eligible optimizer candidate; baseline parameters used");
  if (agg.total_trades < 30) flags.push(`LOW SAMPLE: only ${agg.total_trades} OOS trades - not statistically meaningful`);
  if (new Set(report.map((f) => JSON.stringify(f.best_params))).size === folds && folds > 2) flags.push("UNSTABLE PARAMS: best parameters differ in every fold");
  return { metrics: agg, trades: oosTrades, folds: report, overfitting: { mean_is_expectancy: mis, mean_oos_expectancy: moos, flags } };
}
