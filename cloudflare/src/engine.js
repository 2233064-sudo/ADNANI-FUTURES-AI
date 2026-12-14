// Port of adnani/engine/signal_engine.py - deterministic LONG / SHORT / NO_TRADE decision.
import { REGISTRY, validateParams, NoData, DataFetchError, OK, NO_DATA, ERROR, DISABLED } from "./filters.js";
import * as rk from "./risk.js";

export const MIN_BARS = 60;
import { round, fixed, fstr } from "./pyfmt.js";

export function runFilter(fid, cfg, ctx) {
  const spec = REGISTRY[fid];
  const params = validateParams(spec, (cfg && cfg.params) || {}, false);
  const base = { filter_id: fid, name: spec.name, name_fa: spec.nameFa, weight: Number(params.weight), required: !!params.required, directional: spec.directional, vote: 0, strength: 0, reason: "", blocks: [], metrics: {}, contribution: 0 };
  if (!cfg || !cfg.enabled) return { ...base, status: DISABLED, reason: "disabled" };
  try {
    const r = spec.fn(ctx, params);
    const out = { ...base, ...r, status: OK };
    if (!spec.directional) { out.vote = 0; out.strength = 0; }
    return out;
  } catch (e) {
    if (e instanceof NoData) return { ...base, status: NO_DATA, reason: e.message };
    if (e instanceof DataFetchError) return { ...base, status: ERROR, reason: `data fetch failed: ${e.message}` };
    return { ...base, status: ERROR, reason: `${e.name || "Error"}: ${e.message}` };
  }
}

export const computeResults = (ctx, filtersCfg) => Object.keys(REGISTRY).map((fid) => runFilter(fid, filtersCfg[fid] || { enabled: false }, ctx));

export function qualityLabel(score, agree) {
  if (score >= 65 && agree >= 5) return "A";
  if (score >= 50 && agree >= 4) return "B";
  return "C";
}

function blank(ctx) {
  return { decision: "NO_TRADE", symbol: ctx.symbol, timeframe: ctx.timeframe, bar_time: ctx.candles.length ? ctx.last.ts : 0, raw_score: 0, setup_score: 0, quality: "-", results: [], reasons: [], rejections: [], levels: null, net_rr: null, agree: 0, oppose: 0, active_directional: 0 };
}

export function evaluate(ctx, snapshot) {
  if (ctx.candles.length < MIN_BARS) { const d = blank(ctx); d.rejections.push(`insufficient data: ${ctx.candles.length} closed candles (need ${MIN_BARS})`); return d; }
  return decide(ctx, computeResults(ctx, snapshot.filters), snapshot.settings);
}

export function decide(ctx, results, s) {
  const d = blank(ctx);
  d.results = results.map((r) => ({ ...r, contribution: 0 }));
  const dirs = d.results.filter((r) => r.status === OK && r.directional && r.weight > 0);
  d.active_directional = dirs.length;
  if (dirs.length < s.min_active_directional) { d.rejections.push(`only ${dirs.length} directional filters with valid data (need ${s.min_active_directional})`); return d; }
  const wsum = dirs.reduce((a, r) => a + r.weight, 0);
  const raw = dirs.reduce((a, r) => a + r.weight * r.vote * r.strength, 0) / wsum;
  for (const r of dirs) r.contribution = round((100 * r.weight * r.vote * r.strength) / wsum, 3);
  d.raw_score = raw; d.setup_score = round(Math.abs(raw) * 100, 2);
  if (raw === 0) { d.rejections.push("no directional bias"); return d; }
  const direction = raw > 0 ? "LONG" : "SHORT", dv = raw > 0 ? 1 : -1;
  d.agree = dirs.filter((r) => r.vote === dv).length;
  d.oppose = dirs.filter((r) => r.vote === -dv).length;
  d.reasons = dirs.slice().sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).filter((r) => r.vote === dv).map((r) => `${r.name}: ${r.reason}`);
  const rej = d.rejections;
  if (d.setup_score < s.min_score) rej.push(`setup score ${fixed(d.setup_score, 1)} < minimum ${fstr(s.min_score)}`);
  if (d.agree < s.min_agree) rej.push(`${d.agree} confirming filters < minimum ${s.min_agree}`);
  if (d.oppose > s.max_opposing) rej.push(`${d.oppose} opposing filters > maximum ${s.max_opposing}`);
  for (const r of d.results) {
    if (r.status === OK && r.blocks.includes(direction)) rej.push(`blocked by ${r.name}: ${r.reason}`);
    if (r.required && r.status !== DISABLED && (r.status !== OK || (r.directional && r.vote !== dv))) rej.push(`required filter ${r.name} did not confirm (${r.status}: ${r.reason})`);
  }
  const atr = ctx.atr(14);
  try {
    const lv = rk.structuralLevels(direction, ctx.last.close, ctx.candles, atr, s);
    d.levels = lv;
    const holdH = (s.signal_expiry_bars * (ctx.barCloseMs - ctx.last.ts)) / 3600000 / 2;
    const fund = (Math.abs(ctx.fundingRate || 0) * lv.entry * holdH) / 8;
    d.net_rr = round(rk.netRr(direction, lv.entry, lv.stop_loss, (lv.tp1 + lv.tp2) / 2, s.taker_fee, s.slippage_bps, fund), 3);
    if (d.net_rr < s.min_net_rr) rej.push(`net RR ${fixed(d.net_rr, 2)} after costs < minimum ${fstr(s.min_net_rr)}`);
  } catch (e) {
    if (e instanceof rk.RiskError) rej.push(`risk: ${e.message}`); else throw e;
  }
  d.quality = qualityLabel(d.setup_score, d.agree);
  if (!rej.length) d.decision = direction;
  return d;
}
export { OK, NO_DATA, ERROR, DISABLED };
