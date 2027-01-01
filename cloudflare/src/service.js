// Live research-signal service: data gathering, evaluation, issuance gates, outcome tracking.
// NEVER places orders. Only KuCoin public market-data endpoints are used.
import { KuCoin, tfMs, findGaps } from "./kucoin.js";
import { MarketContext } from "./context.js";
import { evaluate, MIN_BARS } from "./engine.js";
import { HTF_MAP } from "./filters.js";
import * as rk from "./risk.js";
import { simulate } from "./sim.js";
import { confidence } from "./confidence.js";
import { round } from "./pyfmt.js";
import { snapshot, log, kvGet, kvSet } from "./store.js";
import { shadowVersion } from "./versions.js";
import { shadowStatements, MTF_KEYS } from "./engines.js";
import { runCandidateCouncil } from "./candidate_council.js";

export async function sha1Hex(s) {
  const b = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
export async function makeSignalId(symbol, tf, barTime, direction) {
  const d = new Date(barTime).toISOString();
  const stamp = d.slice(2, 4) + d.slice(5, 7) + d.slice(8, 10) + d.slice(11, 13) + d.slice(14, 16);
  const h = (await sha1Hex(`${symbol}|${tf}|${barTime}|${direction}`)).slice(0, 4).toUpperCase();
  return `ADN-${symbol.replace("USDTM", "")}-${tf.toUpperCase()}-${stamp}-${direction[0]}${h}`;
}
export const lastClosedBar = (tf, now = Date.now()) => Math.floor(now / tfMs(tf)) * tfMs(tf) - tfMs(tf);
export const pairs = (s) => s.symbols.flatMap((sym) => s.timeframes.map((tf) => [sym, tf]));

/**
 * Keep configured symbols first, then fill the research universe with the 35 most liquid
 * currently tradable KuCoin USDT-M perpetual contracts. Never add pre-market, expired,
 * non-crypto, non-USDT, closed, or zero-turnover contracts.
 */
export function selectUniverse(contracts, preferred = [], limit = 50) {
  if (!Array.isArray(contracts)) throw new Error("KuCoin active-contract response is not an array");
  const eligible = new Map();
  for (const c of contracts) {
    const symbol = String(c?.symbol || "").toUpperCase();
    const reportedTurnover = Number(c?.turnoverOf24h);
    const volume = Number(c?.volumeOf24h), mark = Number(c?.markPrice);
    const turnover = Number.isFinite(reportedTurnover) && reportedTurnover > 0
      ? reportedTurnover
      : (Number.isFinite(volume) && volume > 0 && Number.isFinite(mark) && mark > 0 ? volume * mark : 0);
    if (!/^[A-Z0-9]{2,26}USDTM$/.test(symbol) || (c?.status != null && c.status !== "Open") ||
        c?.quoteCurrency !== "USDT" || c?.settleCurrency !== "USDT" ||
        c?.marketType !== "CRYPTO" || c?.marketStage !== "NORMAL" ||
        c?.expireDate != null || !Number.isFinite(turnover) || turnover <= 0) continue;
    eligible.set(symbol, { symbol, turnover });
  }
  const chosen = [];
  const seen = new Set();
  for (const raw of preferred) {
    const symbol = String(raw || "").toUpperCase();
    if (eligible.has(symbol) && !seen.has(symbol)) { chosen.push(symbol); seen.add(symbol); }
  }
  const ranked = [...eligible.values()].sort((a, b) => b.turnover - a.turnover || a.symbol.localeCompare(b.symbol));
  for (const c of ranked) {
    if (chosen.length >= limit) break;
    if (!seen.has(c.symbol)) { chosen.push(c.symbol); seen.add(c.symbol); }
  }
  return chosen.slice(0, limit);
}

/** Avoid rewriting an unchanged active universe on every cron tick. */
export function shouldRefreshUniverse(current, symbols, now = Date.now(), minAgeMs = 5 * 60 * 1000) {
  const previous = Array.isArray(current?.symbols) ? current.symbols : [];
  const previousSet = new Set(previous);
  const same = previous.length === symbols.length && symbols.every((symbol) => previousSet.has(symbol));
  const rawUpdatedAt = current?.updated_at;
  const numericUpdatedAt = Number(rawUpdatedAt);
  const updatedAt = Number.isFinite(numericUpdatedAt) && numericUpdatedAt > 0
    ? numericUpdatedAt
    : Date.parse(rawUpdatedAt || "");
  return !same || !Number.isFinite(updatedAt) || now - updatedAt >= minAgeMs;
}

export async function effectiveScanSettings(db, kc, settings, requestOptions = {}) {
  try {
    const contracts = Object.keys(requestOptions).length
      ? await kc.activeContracts(requestOptions.retries, requestOptions.timeoutMs)
      : await kc.activeContracts();
    const mtfModeModule = await import("./mtf_mode.js");
    const mtfActive = (await mtfModeModule.mtfMode(db)).active;
    const target = mtfActive ? 75 : 50;
    const symbols = selectUniverse(contracts, settings.symbols, target);
    if (!symbols.length) throw new Error("KuCoin returned no eligible active USDT-M contracts");
    if (symbols.length < target) await log(db, "WARN", "universe", `only ${symbols.length}/${target} eligible active USDT-M contracts returned`);
    const current = await kvGet(db, "universe:active", null);
    if (shouldRefreshUniverse(current, symbols, Date.now())) {
      await kvSet(db, "universe:active", { symbols, updated_at: Date.now(), source: "kucoin-active-contracts" });
    }
    return { ...settings, symbols };
  } catch (e) {
    await log(db, "WARN", "universe", `dynamic discovery failed; using configured symbols only: ${e.message}`);
    const current = await kvGet(db, "universe:active", null);
    if (current?.source !== "configured-fallback" || shouldRefreshUniverse(current, settings.symbols, Date.now())) {
      await kvSet(db, "universe:active", { symbols: settings.symbols, updated_at: Date.now(), source: "configured-fallback", error: String(e.message || e).slice(0, 240) });
    }
    return settings;
  }
}

// Pattern analysis is an additional engine, not a replacement for the primary 1h/4h scanner.
export function scannerRunPlan(patternActive, paused, mtfActive = false, autonomousBaseline = false) {
  // MTF remains the selected research engine. Only the explicit autonomous council
  // gate may keep the separately-qualified baseline engine scanning alongside it.
  return { runPattern: Boolean(patternActive) && !mtfActive, runLegacy: !paused && (!mtfActive || Boolean(autonomousBaseline)) };
}

export const DEFAULT_CRON_PAIR_BUDGET = 7;
/** Keep each cron invocation below the Free-plan subrequest budget while meeting the 15-minute signal freshness window. */
export function cronPairBudget(patternActive, mtfActive, autonomousBaseline, requested = DEFAULT_CRON_PAIR_BUDGET) {
  if (mtfActive && autonomousBaseline) return Math.min(requested, 2);
  if (patternActive) return Math.min(requested, 4);
  return requested;
}

/** Loads everything the filters may need for a set of pairs, sharing requests between pairs. */
export class DataLoader {
  constructor(kc, db, s, now = Date.now(), requestOptions = {}) { this.kc = kc; this.db = db; this.s = s; this.now = now; this.requestOptions = requestOptions; this.cache = new Map(); }
  once(key, fn) { if (!this.cache.has(key)) this.cache.set(key, fn().then((v) => ({ v }), (e) => ({ e }))); return this.cache.get(key).then((r) => { if (r.e) throw r.e; return r.v; }); }
  candles(sym, tf, bars) {
    return this.once(`k:${sym}:${tf}:${bars}`, () => { const end = lastClosedBar(tf, this.now); return this.kc.klines(sym, tf, end - (bars - 1) * tfMs(tf), end, { nowMs: this.now, ...this.requestOptions }); });
  }
  async candlesAny(sym, tf, minBars) { // reuse a longer series if it was already loaded
    const n = Math.max(minBars, this.s.timeframes.includes(tf) ? this.s.history_bars : minBars);
    return this.candles(sym, tf, n);
  }
  trades(sym) { return this.once(`t:${sym}`, () => Object.keys(this.requestOptions).length ? this.kc.recentTrades(sym, this.requestOptions.retries, this.requestOptions.timeoutMs) : this.kc.recentTrades(sym)); }
  contract(sym) { return this.once(`c:${sym}`, () => Object.keys(this.requestOptions).length ? this.kc.contract(sym, this.requestOptions.retries, this.requestOptions.timeoutMs) : this.kc.contract(sym)); }
  funding(sym) { return this.once(`f:${sym}`, () => Object.keys(this.requestOptions).length ? this.kc.fundingCurrent(sym, this.requestOptions.retries, this.requestOptions.timeoutMs) : this.kc.fundingCurrent(sym)); }
  async oi(sym) {
    return this.once(`oi:${sym}`, async () => {
      const r = await this.db.prepare("SELECT ts,open_interest,mark_price FROM af_oi_snapshots WHERE symbol=? AND ts>=? ORDER BY ts").bind(sym, this.now - 8 * 86400000).all();
      return r.results.map((x) => [x.ts, x.open_interest, x.mark_price]);
    });
  }
  async context(sym, tf, filters) {
    const errors = {}, enabled = (id) => filters[id] && filters[id].enabled;
    const candles = await this.candles(sym, tf, this.s.history_bars); // primary data: failure propagates
    const htfTf = enabled("htf") ? (filters.htf.params.timeframe === "auto" ? HTF_MAP[tf] : filters.htf.params.timeframe) : null;
    const [htf, trades, contract, funding, oi] = await Promise.all([
      htfTf ? this.candlesAny(sym, htfTf, 200).catch((e) => { errors.htf = e.message; return null; }) : null,
      enabled("volume_delta") || enabled("cvd") ? this.trades(sym).catch((e) => { errors.trades = e.message; return null; }) : null,
      this.contract(sym).catch((e) => { errors.contract = e.message; return null; }),
      this.funding(sym).catch((e) => { errors.funding = e.message; return null; }),
      enabled("open_interest") ? this.oi(sym).catch((e) => { errors.open_interest = e.message; return null; }) : null,
    ]);
    const fr = funding && Number.isFinite(Number(funding.value)) ? Number(funding.value) : null;
    const ctx = new MarketContext({ symbol: sym, timeframe: tf, candles, htfCandles: htf ? { [htfTf]: htf } : {}, trades, oiSeries: oi, fundingRate: fr, dataErrors: errors, mode: "live" });
    return { ctx, contract, gaps: findGaps(candles, tf) };
  }
}

/**
 * Open signals. By default administratively CANCELLED / INVALIDATED signals are excluded (they leave every active
 * list, gate and delivery). The outcome tracker passes { tracking: true }: it keeps measuring them so cancelling a
 * signal can never remove its real result from performance statistics.
 */
export async function activeSignals(db, sym = null, tf = null, { tracking = false } = {}) {
  let q = "SELECT s.* FROM af_signals s WHERE s.status IN ('ACTIVE','TP1_OPEN')" + (tracking ? "" : " AND s.admin_state IS NULL"); const a = [];
  if (sym) { q += " AND symbol=?"; a.push(sym); }
  if (tf) { q += " AND timeframe=?"; a.push(tf); }
  return (await db.prepare(q + " ORDER BY created_at DESC").bind(...a).all()).results.map(rowOut);
}
export function rowOut(r) { const d = { ...r }; for (const k of ["confidence", "reasons", "filters", "risk"]) if (d[k]) { try { d[k] = JSON.parse(d[k]); } catch { /* keep */ } } return d; }
export async function getSignal(db, id) { const r = await db.prepare("SELECT s.* FROM af_signals s WHERE s.id=? AND (s.status IN ('ACTIVE','TP1_OPEN') OR NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id))").bind(id).first(); return r ? rowOut(r) : null; }

export async function portfolio(db) {
  const rows = (await db.prepare("SELECT direction, COUNT(*) AS n FROM af_signals WHERE status IN ('ACTIVE','TP1_OPEN') AND admin_state IS NULL GROUP BY direction").all()).results;
  const active = rows.reduce((a, r) => a + Number(r.n), 0);
  const closed = (await db.prepare("SELECT closed_at,result_r FROM af_signals WHERE result_r IS NOT NULL ORDER BY closed_at").all()).results.map((r) => [r.closed_at, r.result_r]);
  const st = rk.portfolioState(active, closed, new Date().toISOString().slice(0, 10));
  st.active_long = Number((rows.find((r) => r.direction === "LONG") || {}).n || 0);
  st.active_short = Number((rows.find((r) => r.direction === "SHORT") || {}).n || 0);
  return st;
}

export async function ownerPauseActive(db, snapshotPaused = false) {
  try {
    const row = await db.prepare("SELECT value FROM af_settings WHERE key='paused'").first();
    if (!row) return Boolean(snapshotPaused);
    const value = JSON.parse(row.value);
    return Boolean(snapshotPaused || value);
  } catch {
    // A failed read must never weaken the owner's emergency stop.
    return true;
  }
}

/** Persist a signal only if every lifecycle gate passes. Returns [signal|null, message]. */
/** AI takeover is opt-in at both layers. When the owner switches AI off, the legacy engine resumes unchanged. */
export function councilTakeoverActive(env, state) {
  return String(env?.AI_COUNCIL_AUTONOMOUS_ISSUANCE || "false").toLowerCase() === "true" && state?.enabled === true;
}

export async function issue(db, d, s, contract, fundingRate, options = {}) {
  if (d.decision === "NO_TRADE" || !d.levels) return [null, "not a signal"];
  if (s.paused || await ownerPauseActive(db, s.paused)) return [null, "scanner paused: owner safety stop has priority"];
  if (String(options.env?.AI_COUNCIL_AUTONOMOUS_ISSUANCE || "false").toLowerCase() === "true") {
    // A disabled/missing takeover state means the pre-existing engine is in control.
    // A database read failure is different: fail closed rather than silently bypassing an enabled AI gate.
    let takeoverState;
    try {
      const row = await db.prepare("SELECT value FROM af_kv WHERE key='ai:council:state'").first();
      takeoverState = row?.value ? JSON.parse(row.value) : null;
    } catch (error) {
      await log(db, "WARN", "ai-candidate-council", `control state unavailable: ${error.message}`);
      return [null, "AI control state unavailable; candidate issuance safely paused"];
    }
    if (councilTakeoverActive(options.env, takeoverState)) {
      const council = await runCandidateCouncil(options.env, db, { ...d, engine_id: options.engine || "baseline" }, options.evidence, options.now || Date.now());
      if (!council.allowed) {
        await log(db, "INFO", "ai-candidate-council", `${d.symbol} ${d.timeframe} ${d.decision}: ${council.reason}`);
        return [null, `AI council veto: ${council.reason}`];
      }
      if (await ownerPauseActive(db, false)) return [null, "scanner paused during AI review: owner safety stop has priority"];
      d.council_adjudication = council.adjudication;
    }
  }
  const act = await activeSignals(db, d.symbol, d.timeframe);
  if (act.length) {
    const same = act.filter((a) => a.direction === d.decision);
    return [null, same.length ? `duplicate: ${same[0].id} still active` : `conflict: opposite ${act[0].direction} ${act[0].id} still active - not issuing`];
  }
  const step = tfMs(d.timeframe);
  const expiryBars = Math.max(1, Math.trunc(Number(s.signal_expiry_bars) || 24));
  const validUntil = d.bar_time + (expiryBars + 1) * step;
  const last = await db.prepare("SELECT bar_time FROM af_signals WHERE symbol=? AND timeframe=? ORDER BY bar_time DESC LIMIT 1").bind(d.symbol, d.timeframe).first();
  if (last && s.cooldown_bars && d.bar_time - last.bar_time < step * s.cooldown_bars) return [null, `cooldown: last signal ${Math.trunc((d.bar_time - last.bar_time) / step)} bars ago`];
  const gate = rk.portfolioGate(await portfolio(db), s, { direction: d.decision });
  if (gate) return [null, `risk gate: ${gate}`];
  const lv = d.levels, c = contract || {};
  let plan;
  try {
    plan = rk.positionSize(lv.entry, lv.stop_loss, s.account_equity, s.risk_pct, s.taker_fee, s.slippage_bps, { multiplier: Number(c.multiplier) || 1, lotSize: Number(c.lotSize) || 1, maxLeverage: s.max_leverage, fundingRate: fundingRate || 0, holdingHours: (expiryBars * step) / 3600000 / 2 });
  } catch (e) { if (e instanceof rk.RiskError) return [null, `risk: ${e.message}`]; throw e; }
  if (plan.lots < 1) return [null, "risk: position below one contract at 1% risk"];
  const conf = await confidence(db, d.symbol, d.timeframe, d.decision, d.quality);
  const id = await makeSignalId(d.symbol, d.timeframe, d.bar_time, d.decision);
  const rr = round(Math.abs(lv.tp1 - lv.entry) / lv.risk_per_unit, 3);
  const filters = d.results.filter((r) => r.status !== "DISABLED").map(({ metrics, ...r }) => r);
  const risk = { ...plan, net_rr_blended: d.net_rr, sl_atr: round(lv.sl_atr, 3), rr_tp2: round(Math.abs(lv.tp2 - lv.entry) / lv.risk_per_unit, 3), equity: s.account_equity, expiry_bars: expiryBars, valid_until: validUntil };
  try {
    const inserted = await db.batch([
      db.prepare("INSERT INTO af_signals(id,symbol,timeframe,direction,entry,stop_loss,tp1,tp2,rr,setup_score,confidence,quality,reasons,filters,risk,bar_time,expiry_bars,valid_until,status,last_tracked_bar) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ACTIVE',? WHERE COALESCE((SELECT value FROM af_settings WHERE key='paused'), 'true')='false'")
        .bind(id, d.symbol, d.timeframe, d.decision, lv.entry, lv.stop_loss, lv.tp1, lv.tp2, rr, d.setup_score, JSON.stringify(conf), d.quality, JSON.stringify(d.reasons), JSON.stringify(filters), JSON.stringify(risk), d.bar_time, expiryBars, validUntil, d.bar_time),
      db.prepare("INSERT INTO af_signal_events(signal_id,event,details,event_uid,price,reason,actor) SELECT ?, 'ISSUED', ?, ?, ?, ?, 'engine' WHERE EXISTS (SELECT 1 FROM af_signals WHERE id=?)").bind(id, JSON.stringify({ entry: lv.entry, stop_loss: lv.stop_loss, tp1: lv.tp1, tp2: lv.tp2, expiry_bars: expiryBars, valid_until: validUntil }), `${id}:ISSUED`, lv.entry, `engine ${d.decision} score ${d.setup_score} quality ${d.quality}`, id),
    ]);
    if (!inserted?.[0]?.meta?.changes) return [null, "scanner paused at atomic issuance gate: owner safety stop has priority"];
  } catch (e) { return [null, `duplicate: ${e.message}`]; }
  return [await getSignal(db, id), "issued"];
}

/** Update outcomes of active signals for a pair with closed candles after the signal bar. Levels are never touched. */
/** Oldest unprocessed signal first; keeps the bounded tracker fair under load. */
export function prioritizeTrackingSignals(signals) {
  return [...signals].sort((a, b) => {
    const cursorA = Number(a.last_tracked_bar) || Number(a.bar_time) || 0;
    const cursorB = Number(b.last_tracked_bar) || Number(b.bar_time) || 0;
    if (cursorA !== cursorB) return cursorA - cursorB;
    const createdA = Date.parse(a.created_at || "") || 0;
    const createdB = Date.parse(b.created_at || "") || 0;
    return createdA - createdB || String(a.id || "").localeCompare(String(b.id || ""));
  });
}

const EVENT_REASON = { TP1_OPEN: "TP1 reached; 50% closed, stop moved to break-even", SL: "stop loss hit", TP1_BE: "TP1 then break-even stop", TP1_TP2: "TP1 and TP2 reached", EXPIRED: "expiry reached without TP1 or SL", TP1_EXPIRED: "TP1 reached, remainder expired" };
export async function track(db, kc, sym, tf, s, now = Date.now(), requestOptions = {}) {
  const act = await activeSignals(db, sym, tf, { tracking: true });
  if (!act.length) return [];
  const step = tfMs(tf), end = lastClosedBar(tf, now);
  // Persist the simulator's state so an open position can be advanced incrementally forever.
  // Legacy signals without state are replayed from their entry bar once, then become incremental.
  const states = await Promise.all(act.map((a) => kvGet(db, `tracker:${a.id}`, null)));
  const cursors = act.map((a, i) => {
    const stateTs = Number(states[i]?.lastTs);
    if (states[i] && Number.isFinite(stateTs)) return Math.max(a.bar_time, Number(a.last_tracked_bar) || a.bar_time, stateTs);
    return a.bar_time;
  });
  const oldest = Math.min(...cursors);
  // Bounded page reads now advance from each signal's last processed candle, not its original entry.
  const maxPages = Number.isInteger(requestOptions.maxPages) ? requestOptions.maxPages : 50;
  const candles = await kc.klines(sym, tf, oldest + step, end, { nowMs: now, maxPages, ...requestOptions });
  const candleEnd = candles.length ? candles[candles.length - 1].ts : oldest;
  const changed = [];
  let funding = [];
  if (candleEnd > oldest) {
    try { funding = Object.keys(requestOptions).length
      ? await kc.fundingHistory(sym, oldest, candleEnd, requestOptions)
      : await kc.fundingHistory(sym, oldest, candleEnd); }
    catch (e) {
      await log(db, "WARN", "track", `${sym} ${tf}: funding history unavailable; outcome postponed: ${e.message}`);
      return changed;
    }
  }
  for (let i = 0; i < act.length; i++) {
    const a = act[i], cursor = cursors[i], state = states[i];
    const future = candles.filter((c) => c.ts > cursor);
    if (!future.length) continue;
    // Continuity check: never evaluate an outcome across missing bars.
    if (future[0].ts !== cursor + step || findGaps(future, tf).length) {
      await log(db, "WARN", "track", `${a.id}: gap in candles, outcome postponed`);
      continue;
    }
    const expiryBars = Math.max(1, Math.trunc(Number(a.expiry_bars || s.signal_expiry_bars) || 24));
    const r = simulate(a.direction, a.entry, a.stop_loss, a.tp1, a.tp2, a.bar_time + step, future, expiryBars, {
      fee: s.taker_fee, slipBps: s.slippage_bps, funding, expire: false, state, returnState: true,
    });
    const st = r.status === "OPEN" ? "ACTIVE" : r.status;
    const lastBar = r.exit_ts || r.tracker_state.lastTs;
    if (st === a.status) {
      await kvSet(db, `tracker:${a.id}`, r.tracker_state);
      await db.prepare("UPDATE af_signals SET last_tracked_bar=? WHERE id=?").bind(lastBar, a.id).run();
      continue;
    }
    const closed = r.result_r !== null ? new Date(r.exit_ts).toISOString().replace(/\.\d+Z$/, "Z") : null;
    await db.batch([
      db.prepare("UPDATE af_signals SET status=?,status_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),closed_at=?,exit_price=?,result_r=?,last_tracked_bar=? WHERE id=?").bind(st, closed, r.result_r !== null ? r.exit_price : null, r.result_r, lastBar, a.id),
      db.prepare("INSERT INTO af_signal_events(signal_id,event,details,event_uid,price,reason,actor) VALUES (?,?,?,?,?,?,'tracker')").bind(a.id, st, JSON.stringify({ result_r: r.result_r, exit_price: r.exit_price, fees: r.fees, funding_paid: r.funding, funding_price_basis: r.funding_price_basis, bars_held: r.bars_held, events: r.events }),
        `${a.id}:${st}`, r.result_r !== null ? r.exit_price : st === "TP1_OPEN" ? a.tp1 : null, EVENT_REASON[st] || st),
    ]);
    if (r.tracker_state) await kvSet(db, `tracker:${a.id}`, r.tracker_state);
    // cancelled / invalidated signals are still measured, but never announced again
    if (!a.admin_state) changed.push(await getSignal(db, a.id));
  }
  return changed;
}

function compactDecision(d) {
  return { decision: d.decision, setup_score: d.setup_score, quality: d.quality, agree: d.agree, oppose: d.oppose, active_directional: d.active_directional, net_rr: d.net_rr, levels: d.levels, reasons: d.reasons, rejections: d.rejections,
    results: d.results.map((r) => ({ id: r.filter_id, st: r.status, v: r.vote, s: Math.round(r.strength * 1000) / 1000, c: r.contribution, r: r.reason, b: r.blocks })) };
}

/** Evaluate one pair at its latest closed bar, log it, issue a signal if all gates pass. */
export const MAX_SIGNAL_DELAY_MIN = 15;
/** Filters whose data must be loaded: live ones plus those the shadow version enables (shadow never changes live data use). */
export function loadFilters(snap, shadow) {
  if (!shadow) return snap.filters;
  const out = {};
  for (const [id, f] of Object.entries(snap.filters)) out[id] = { ...f, enabled: !!(f.enabled || (shadow.snap.filters[id] && shadow.snap.filters[id].enabled)) };
  return out;
}

export async function scanPair(env, loader, snap, sym, tf, source = "cron", shadow = null) {
  const db = env.DB, s = snap.settings, t0 = Date.now();
  let res;
  try { res = await loader.context(sym, tf, loadFilters(snap, shadow)); }
  catch (e) {
    await db.prepare("INSERT INTO af_pair_state(symbol,timeframe,last_error,last_eval_at) VALUES (?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(symbol,timeframe) DO UPDATE SET last_error=excluded.last_error,last_eval_at=excluded.last_eval_at").bind(sym, tf, String(e.message).slice(0, 300)).run();
    await log(db, "ERROR", "scan", `${sym} ${tf}: market data unavailable: ${e.message}`);
    return { symbol: sym, timeframe: tf, error: e.message };
  }
  const { ctx, contract, gaps } = res;
  const expected = lastClosedBar(tf, loader.now);
  const c0 = performance.now();
  const d = evaluate(ctx, snap);
  d.elapsed_ms = Math.round((performance.now() - c0) * 100) / 100;
  if (ctx.candles.length && ctx.last.ts !== expected) d.rejections.push(`latest closed candle missing (have ${new Date(ctx.last.ts).toISOString()}, expected ${new Date(expected).toISOString()})`);
  if (gaps.length) d.rejections.push(`data gaps in candles: ${gaps.length}`);
  // never issue a signal long after the candle closed (e.g. after repeated exchange rate limits): entry would be stale
  const lateMin = (loader.now - (expected + tfMs(tf))) / 60000;
  const maxDelay = Number(s.max_signal_delay_min) || MAX_SIGNAL_DELAY_MIN;
  if (lateMin > maxDelay) d.rejections.push(`stale: evaluated ${Math.round(lateMin)} min after candle close (> ${maxDelay})`);
  if (d.rejections.length && d.decision !== "NO_TRADE") d.decision = "NO_TRADE";
  let signal = null, msg = "no trade";
  if (d.decision !== "NO_TRADE") { [signal, msg] = await issue(db, d, s, contract, ctx.fundingRate, { env, evidence: ctx.candles, now: loader.now }); if (!signal) d.rejections.push(`not issued: ${msg}`); }
  const det = compactDecision(d); det.source = source; det.issue = msg; det.data_errors = ctx.dataErrors; det.bars = ctx.candles.length;
  // SHADOW: the candidate configuration is evaluated on the very same candles; it is only logged, never issued or sent.
  let shadowStmt = null;
  if (shadow && shadow.snap) {
    try {
      const sd = evaluate(ctx, { settings: { ...s, ...shadow.snap.settings }, filters: shadow.snap.filters });
      const blocked = d.rejections.filter((r) => /^(latest closed candle missing|data gaps|stale)/.test(r));
      const sdec = blocked.length || sd.rejections.length ? "NO_TRADE" : sd.decision;
      shadowStmt = db.prepare("INSERT OR IGNORE INTO af_shadow_log(version_id,symbol,timeframe,bar_time,decision,live_decision,score,details) VALUES (?,?,?,?,?,?,?,?)")
        .bind(shadow.id, sym, tf, d.bar_time, sdec, signal ? d.decision : "NO_TRADE", sd.setup_score, JSON.stringify({ rejections: [...blocked, ...sd.rejections].slice(0, 20), quality: sd.quality || null }));
    } catch (e) { await log(db, "WARN", "shadow", `${sym} ${tf}: ${e.message}`); }
  }
  // ENGINE COMPETITION (shadow): every enabled engine gives its opinion on the same closed candles; hypothetical only.
  let engineStmts = [];
  const enabledEngines = Array.isArray(s.shadow_engines) ? s.shadow_engines : [];
  if (enabledEngines.length) {
    try {
      const keys = MTF_KEYS[tf] || ["1d"], htf = {};
      await Promise.all(keys.map(async (k) => { htf[k] = await loader.candlesAny(sym, k, 200).catch(() => []); }));
      const blocked = d.rejections.filter((r) => /^(latest closed candle missing|data gaps|stale)/.test(r)).join("; ");
      const sh = await shadowStatements(db, ctx, d, d.results || [], s, enabledEngines, blocked || null, htf);
      engineStmts = sh.stmts;
      det.regime = sh.regime;
      det.engines = Object.fromEntries(Object.entries(sh.opinions).map(([k, v]) => [k, v[0] || "NO_TRADE"]));
    } catch (e) { await log(db, "WARN", "engines", `${sym} ${tf}: ${e.message}`); }
  }
  await db.batch([
    ...(shadowStmt ? [shadowStmt] : []),
    ...engineStmts,
    db.prepare("INSERT INTO af_scan_log(symbol,timeframe,bar_time,decision,score,details,elapsed_ms) VALUES (?,?,?,?,?,?,?)").bind(sym, tf, d.bar_time, signal ? d.decision : "NO_TRADE", d.setup_score, JSON.stringify(det), d.elapsed_ms),
    db.prepare("INSERT INTO af_pair_state(symbol,timeframe,last_bar,last_eval_at,last_decision,last_error) VALUES (?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?,NULL) ON CONFLICT(symbol,timeframe) DO UPDATE SET last_bar=excluded.last_bar,last_eval_at=excluded.last_eval_at,last_decision=excluded.last_decision,last_error=NULL")
      .bind(sym, tf, ctx.candles.length && ctx.last.ts === expected ? expected : null, signal ? d.decision : "NO_TRADE"),
  ]);
  return { symbol: sym, timeframe: tf, decision: d, signal, issue: msg, ms: Date.now() - t0 };
}

export async function snapshotOI(db, kc, sym, requestOptions = {}) {
  const c = Object.keys(requestOptions).length
    ? await kc.contract(sym, requestOptions.retries, requestOptions.timeoutMs)
    : await kc.contract(sym);
  const oi = Number(c.openInterest);
  if (!Number.isFinite(oi) || oi <= 0) throw new Error("open interest missing in contract data");
  const ts = Math.floor(Date.now() / 60000) * 60000;
  await db.prepare("INSERT OR IGNORE INTO af_oi_snapshots(symbol,ts,open_interest,mark_price) VALUES (?,?,?,?)").bind(sym, ts, oi, Number(c.markPrice) || null).run();
  return oi;
}

/** Shared D1 lease serializes cron and Telegram manual scans, so portfolio read/check/insert cannot race. */
export async function acquireScanLease(db, { ttl = 170000, token = crypto.randomUUID() } = {}) {
  // Use D1's clock for both expiry comparison and new lease creation. Worker
  // wall clocks can drift between colo/runtime and D1; a skewed client clock
  // must not leave an expired scan lease permanently unclaimable.
  const nowMs = "CAST(strftime('%s','now') AS INTEGER) * 1000";
  const sql = `INSERT INTO af_kv(key,value,updated_at)
    VALUES ('lock:tick', json_object('until', ${nowMs} + ?, 'token', ?), strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET
      value=json_object('until', ${nowMs} + ?, 'token', ?),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE CAST(json_extract(af_kv.value,'$.until') AS INTEGER) < ${nowMs}`;
  const r = await db.prepare(sql).bind(ttl, token, ttl, token).run();
  return r.meta.changes ? token : null;
}
export async function releaseScanLease(db, token) {
  await db.prepare("UPDATE af_kv SET value=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key='lock:tick' AND json_extract(value,'$.token')=?")
    .bind(JSON.stringify({ until: 0 }), token).run();
}

/** One cron tick. Work is bounded so a single invocation stays small (Cloudflare Free plan). */
export async function tick(env, { kc = new KuCoin(), now = Date.now(), maxPairs = DEFAULT_CRON_PAIR_BUDGET, notify = async () => {} } = {}) {
  const db = env.DB;
  const out = { scanned: [], tracked: 0, oi: null };
  const cronRequestOptions = { retries: 0, timeoutMs: 5000, maxPages: 10 };
  // Persist only operational milestones to protect the D1 Free row-write budget.
  const progress = async (phase, details = {}) => {
    try { await kvSet(db, "heartbeat:cron:progress", { at: Date.now(), scheduled_at: now, phase, ...details }); } catch {}
  };
  await progress("lease-attempt");
  const leaseToken = await acquireScanLease(db);
  if (!leaseToken) {
    const lock = await kvGet(db, "lock:tick", null);
    await progress("skipped-lock", { lock_until: Number(lock?.until || 0) });
    return { skipped: "locked", lock_until: Number(lock?.until || 0) };
  }
  await progress("started");
  try {
    const snap = await snapshot(db);
    const s = snap.settings;
    const scanSettings = await effectiveScanSettings(db, kc, s, cronRequestOptions);
    const scanSnap = { ...snap, settings: scanSettings };
    const minute = Math.floor(now / 60000);
    // 1) open-interest snapshots (round-robin, one symbol per minute) - builds the OI history KuCoin REST lacks
    if (snap.filters.open_interest.enabled) {
      const sym = scanSettings.symbols[minute % scanSettings.symbols.length];
      try { out.oi = [sym, await snapshotOI(db, kc, sym, cronRequestOptions)]; } catch (e) { await log(db, "WARN", "oi", `${sym}: ${e.message}`); }
    }
    // 2) outcome tracking for active signals whose pair has a newly closed bar
    const act = prioritizeTrackingSignals(await activeSignals(db, null, null, { tracking: true }));
    const seen = new Set();
    for (const a of act) {
      const key = `${a.symbol}|${a.timeframe}`;
      if (seen.has(key) || (a.last_tracked_bar || a.bar_time) >= lastClosedBar(a.timeframe, now)) continue;
      seen.add(key);
      try { const ch = await track(db, kc, a.symbol, a.timeframe, s, now, cronRequestOptions); out.tracked += ch.length; for (const c of ch) await notify("update", c); }
      catch (e) { await log(db, "WARN", "track", `${key}: ${e.message}`); }
      if (seen.size >= 2) break;
    }
    // Resolve pattern mode defensively. A mode/config read failure must not stop the primary scanner.
    let patternActive = false;
    try {
      const patternModeModule = await import("./pattern_mode.js");
      patternActive = (await patternModeModule.patternMode(db)).active;
    } catch (e) {
      out.pattern_mode_error = e.message;
      await log(db, "WARN", "pattern-mode", `mode lookup failed; primary scanner continues: ${e.message}`);
    }
    const mtfModeModule = await import("./mtf_mode.js");
    const mtfActive = (await mtfModeModule.mtfMode(db)).active;
    // Keep MTF research running while allowing the statistically-qualified baseline
    // to find autonomous candidates. The candidate council vetoes every unqualified engine.
    let autonomousBaseline = false;
    if (!s.paused && String(env?.AI_COUNCIL_AUTONOMOUS_ISSUANCE || "false").toLowerCase() === "true") {
      const councilRow = await db.prepare("SELECT value FROM af_kv WHERE key='ai:council:state'").first();
      try { autonomousBaseline = JSON.parse(councilRow?.value || "null")?.enabled === true; } catch {}
    }
    const runPlan = scannerRunPlan(patternActive, s.paused, mtfActive, autonomousBaseline);
    out.autonomous_baseline_lane = Boolean(autonomousBaseline && mtfActive);
    if (mtfActive) {
      await progress("mtf-start", { max_symbols: 6 });
      try { const mtfService = await import("./mtf_service.js"); out.mtf = await mtfService.tickMtf(env, { kc, now, notify, maxSymbols: 6 }); }
      catch (e) { out.mtf = { active: true, error: e.message }; await log(db, "ERROR", "mtf-cron", e.message); }
      await progress("mtf-complete", { scanned: out.mtf?.scanned || 0, errors: out.mtf?.errors?.length || (out.mtf?.error ? 1 : 0) });
    }

    // Run the primary 1h/4h scanner first so pattern bootstrapping/rate limits cannot starve it.
    // Each engine is isolated: an exception in one is recorded without suppressing the other.
    if (runPlan.runLegacy) {
      try {
        const st = Object.fromEntries((await db.prepare("SELECT * FROM af_pair_state").all()).results.map((r) => [`${r.symbol}|${r.timeframe}`, r]));
        const due = pairs(scanSettings).filter(([sym, tf]) => { const p = st[`${sym}|${tf}`]; const lc = lastClosedBar(tf, now); return !p || !p.last_bar || p.last_bar < lc; })
          // wait ~20s after the close so KuCoin has published the candle; retry each minute if missing
          .filter(([, tf]) => now - (lastClosedBar(tf, now) + tfMs(tf)) > 20000)
          .sort((a, b) => ((st[a.join("|")]?.last_bar) || 0) - ((st[b.join("|")]?.last_bar) || 0))
          .slice(0, cronPairBudget(patternActive, mtfActive, autonomousBaseline, maxPairs));
        const loader = new DataLoader(kc, db, scanSettings, now, cronRequestOptions);
        const shadow = due.length ? await shadowVersion(db).catch(() => null) : null;
        for (const [sym, tf] of due) {
          const r = await scanPair(env, loader, scanSnap, sym, tf, "cron", shadow);
          out.scanned.push({ pair: `${sym} ${tf}`, decision: r.decision ? r.decision.decision : "ERROR", issue: r.issue || r.error });
          if (r.signal) await notify("signal", r.signal);
        }
      } catch (e) {
        out.scanner_error = e.message;
        await log(db, "ERROR", "scan-cron", `primary scanner failed; pattern engine continues: ${e.message}`);
      }
    }

    if (runPlan.runPattern && !mtfActive) {
      try {
        const patternService = await import("./pattern_service.js");
        out.pattern = await patternService.tickPattern(env, { kc, now, notify, symbols: scanSettings.symbols });
      } catch (e) {
        out.pattern = { active: true, error: e.message };
        await log(db, "ERROR", "pattern-cron", `pattern engine failed; primary scanner result preserved: ${e.message}`);
      }
    }
    // Walk-forward jobs also progress while the legacy strategy mode is selected.
    if (!out.pattern && !mtfActive) {
      try {
        const job = await import("./pattern_backtest_job.js");
        const status = await job.patternBacktestStatus(db);
        if (status.active) {
          out.pattern_backtest = await job.processPatternBacktest(db, kc, now, scanSettings.symbols);
          if (out.pattern_backtest.completed) await notify("pattern_backtest", { text: job.formatPatternBacktest(out.pattern_backtest.job) });
        }
      } catch (e) { await log(db, "WARN", "pattern-backtest", e.message); }
    }
    if (minute % 30 === 0) await import("./store.js").then((m) => m.prune(db));
    await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES ('heartbeat:cron',?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
      .bind(JSON.stringify({ at: now, ...out, kucoin_calls: kc.calls, kucoin_429: kc.rateLimited || 0 })).run();
    await progress("completed", { scanned_pairs: out.scanned.length, mtf_scanned: out.mtf?.scanned || 0 });
    return out;
  } finally {
    await releaseScanLease(db, leaseToken);
  }
}

export function manualScanLockResult(patternActive, timeframe = "1m", symbols = 50) {
  if (!patternActive) return null;
  return [{
    symbol: "ALL",
    timeframe,
    pattern: { active: true, pending: true, locked: true, scanned: 0, symbols, candidates: 0, issued: null, issue: "scan lease is busy; scheduled pattern scan is already running" },
  }];
}

/**
 * Manual scan. A pair already evaluated on its latest closed candle is not re-fetched (same closed data -> same result);
 * its stored decision is reported. Stale pairs are evaluated now, at most `budget` per request (Free plan: 50
 * subrequests / invocation); the rest are reported as queued for the cron, which evaluates up to 7 pairs/min normally, 4 in pattern mode, or 2 alongside MTF.
 */
export async function scanAll(env, { kc = new KuCoin(), now = Date.now(), notify = async () => {}, source = "manual", budget = 6 } = {}) {
  const db = env.DB, snap = await snapshot(db);
  const patternModeModule = await import("./pattern_mode.js");
  const modeAtRequest = await patternModeModule.patternMode(db);
  const mtfModeModule = await import("./mtf_mode.js");
  const mtfAtRequest = await mtfModeModule.mtfMode(db);
  const leaseToken = await acquireScanLease(db);
  if (!leaseToken) {
    // A busy cron lease must never make an active pattern-mode request look like
    // a legacy 1h/4h scan. The scheduled invocation already owns the scan slot.
    if (mtfAtRequest.active) {
      const p = (await import("./mtf_strategy.js")).MTF_PRESETS[mtfAtRequest.profile] || (await import("./mtf_strategy.js")).MTF_PRESETS.scalp;
      const universe = await kvGet(db, "universe:active", null);
      const symbolCount = Array.isArray(universe?.symbols) ? universe.symbols.length : 0;
      return [{ symbol: "ALL", timeframe: p.entryTf, pending: true, locked: true, mtf: { active: true, profile: mtfAtRequest.profile, scanned: 0, symbols: symbolCount, waiting: 0, issued: [], errors: [] } }];
    }
    if (modeAtRequest.active) {
      const config = await patternModeModule.patternConfig(db);
      const universe = await kvGet(db, "universe:active", null);
      const symbolCount = Array.isArray(universe?.symbols) && universe.symbols.length ? universe.symbols.length : 50;
      return manualScanLockResult(true, config.timeframe, symbolCount);
    }
    return pairs(snap.settings).map(([symbol, timeframe]) => ({ symbol, timeframe, pending: true, locked: true }));
  }
  try {
  if ((await mtfModeModule.mtfMode(db)).active) {
    const mtfService = await import("./mtf_service.js");
    const result = await mtfService.tickMtf(env, { kc, now, notify, maxSymbols: 10 });
    const preset = (await import("./mtf_strategy.js")).MTF_PRESETS[result.profile] || (await import("./mtf_strategy.js")).MTF_PRESETS.scalp;
    return [{ symbol: "ALL", timeframe: preset.entryTf, mtf: result }];
  }
  if ((await patternModeModule.patternMode(db)).active) {
    const patternService = await import("./pattern_service.js");
    const patternSettings = await effectiveScanSettings(db, kc, snap.settings);
    const result = await patternService.tickPattern(env, { kc, now, notify, symbols: patternSettings.symbols });
    return [{ symbol: "ALL", timeframe: (await patternModeModule.patternConfig(db)).timeframe, pattern: result, signal: result.issued ? { id: result.issued } : null }];
  }
  const scanSettings = await effectiveScanSettings(db, kc, snap.settings);
  const scanSnap = { ...snap, settings: scanSettings };
  const loader = new DataLoader(kc, db, scanSettings, now);
  const st = Object.fromEntries((await db.prepare("SELECT * FROM af_pair_state").all()).results.map((r) => [`${r.symbol}|${r.timeframe}`, r]));
  const out = [];
  const shadow = await shadowVersion(db).catch(() => null);
  for (const [sym, tf] of pairs(scanSettings)) {
    const lc = lastClosedBar(tf, now), p = st[`${sym}|${tf}`];
    if (p && p.last_bar === lc && !p.last_error) {
      const log = await db.prepare("SELECT decision,score,details FROM af_scan_log WHERE symbol=? AND timeframe=? AND bar_time=? ORDER BY id DESC LIMIT 1").bind(sym, tf, lc).first();
      const sig = await db.prepare("SELECT * FROM af_signals WHERE symbol=? AND timeframe=? AND bar_time=? LIMIT 1").bind(sym, tf, lc).first();
      const det = log ? JSON.parse(log.details) : {};
      out.push({ symbol: sym, timeframe: tf, cached: true, signal: sig ? rowOut(sig) : null, decision: { decision: log ? log.decision : p.last_decision, setup_score: log ? log.score || 0 : 0, rejections: det.rejections || [], bar_time: lc } });
      continue;
    }
    if (budget <= 0 || now - (lc + tfMs(tf)) < 20000) { out.push({ symbol: sym, timeframe: tf, pending: true }); continue; }
    budget--;
    const r = await scanPair(env, loader, scanSnap, sym, tf, source, shadow);
    out.push(r);
    if (r.signal) await notify("signal", r.signal);
  }
  return out;
  } finally {
    await releaseScanLease(db, leaseToken);
  }
}
export { MIN_BARS };

/**
 * Live (on-demand) view of a signal: current KuCoin price, floating R, distances, MFE/MAE since entry and a provisional
 * status from the same exit model, including the still-forming candle. The official outcome is still only recorded
 * by the cron on closed candles (no look-ahead, no intrabar guessing).
 */
/** Confirmed swing structure from closed candles only; forming candles never define a pivot. */
export function deriveMarketStructure(candles, timeframe, now = Date.now()) {
  const step = tfMs(timeframe);
  const closed = (candles || []).filter((c) => Number.isFinite(Number(c.ts)) && Number(c.ts) + step <= now);
  const highs = [], lows = [];
  for (let i = 2; i < closed.length - 2; i++) {
    const c = closed[i], around = closed.slice(i - 2, i + 3).filter((_, j) => j !== 2);
    if (around.every((x) => c.high > x.high)) highs.push({ ts: c.ts, price: c.high });
    if (around.every((x) => c.low < x.low)) lows.push({ ts: c.ts, price: c.low });
  }
  if (highs.length < 2 || lows.length < 2) return null;
  const h = highs.slice(-2), l = lows.slice(-2);
  const highTag = h[1].price > h[0].price ? "HH" : h[1].price < h[0].price ? "LH" : "EQ";
  const lowTag = l[1].price > l[0].price ? "HL" : l[1].price < l[0].price ? "LL" : "EQ";
  let bias = "RANGE";
  if (highTag === "HH" && lowTag === "HL") bias = "BULLISH";
  else if (highTag === "LH" && lowTag === "LL") bias = "BEARISH";
  else if (highTag === "HH" && lowTag === "LL") bias = "EXPANDING";
  else if (highTag === "LH" && lowTag === "HL") bias = "CONTRACTING";
  return { timeframe, bias, highTag, lowTag, lastHigh: h[1], previousHigh: h[0], lastLow: l[1], previousLow: l[0], closedBars: closed.length };
}

export async function liveView(db, sigId, { kc = new KuCoin(), now = Date.now() } = {}) {
  const sg0 = await getSignal(db, sigId);
  if (!sg0) return null;
  const s = (await snapshot(db)).settings;
  const a = sg0, step = tfMs(a.timeframe), dir = a.direction === "LONG" ? 1 : -1;
  const closed = !["ACTIVE", "TP1_OPEN"].includes(a.status);
  if (closed) return { signal: a, closed: true, now };
  const expiryValue = Number(a.expiry_bars);
  const expiryBars = Number.isInteger(expiryValue) && expiryValue > 0
    ? expiryValue : Math.max(1, Math.trunc(Number(s.signal_expiry_bars) || 24));
  const [tk, mk] = await Promise.all([kc.ticker(a.symbol), kc.markPrice(a.symbol).catch(() => null)]);
  const price = Number(tk.price), mark = mk ? Number(mk.value) : null;
  if (!Number.isFinite(price) || price <= 0) throw new Error("invalid ticker price");
  const start = a.bar_time + step, end = now;
  const bars = start <= now ? await kc.klines(a.symbol, a.timeframe, start, end, { closedOnly: false, nowMs: now, maxPages: 50 }) : [];
  const risk = Math.abs(a.entry - a.stop_loss);
  const rOf = (px) => (dir * (px - a.entry)) / risk;
  let mfe = rOf(price), mae = rOf(price);
  for (const c of bars) { const fav = dir > 0 ? c.high : c.low, adv = dir > 0 ? c.low : c.high; mfe = Math.max(mfe, rOf(fav)); mae = Math.min(mae, rOf(adv)); }
  // provisional outcome (same exit model as tracking/backtest) on candles incl. the forming one
  let prov = null;
  if (bars.length) { try { prov = simulate(a.direction, a.entry, a.stop_loss, a.tp1, a.tp2, start, bars, expiryBars, { fee: s.taker_fee, slipBps: s.slippage_bps, finalize: false, expire: false }); } catch { prov = null; } }
  const tp1Done = a.status === "TP1_OPEN" || (prov && /TP1/.test(prov.status));
  const stopNow = tp1Done ? a.entry : a.stop_loss;
  // A live ticker crossing the active stop is enough to warn immediately, even if the
  // forming candle has not arrived yet. Official closure remains the closed-candle tracker's job.
  const liveStopTouched = dir > 0 ? price <= stopNow : price >= stopNow;
  let provisionalStatus = prov ? prov.status : null;
  if (liveStopTouched && (!provisionalStatus || provisionalStatus === "OPEN" || provisionalStatus === "TP1_OPEN")) {
    provisionalStatus = tp1Done ? "TP1_BE" : "SL";
  }
  // floating result: half closed at TP1 (+rr*0.5) once TP1 was hit, the rest marked to the current price (before costs)
  const floating = tp1Done ? 0.5 * Math.abs(a.tp1 - a.entry) / risk + 0.5 * rOf(price) : rOf(price);
  const barsHeld = Math.max(0, Math.floor((now - start) / step));
  return {
    signal: a, closed: false, now, price, mark, bid: Number(tk.bestBidPrice) || null, ask: Number(tk.bestAskPrice) || null, priceTs: Number(tk.ts) ? Math.floor(Number(tk.ts) / 1e6) : now,
    r_now: rOf(price), floating_r: floating, mfe_r: mfe, mae_r: mae, tp1_done: tp1Done, stop_now: stopNow,
    dist: { sl: dir * (price - stopNow) / price, tp1: dir * (a.tp1 - price) / price, tp2: a.tp2 ? dir * (a.tp2 - price) / price : null },
    provisional: provisionalStatus, bars_held: barsHeld, bars_left: null, expiry_disabled_after_entry: true,
    risk_amount: a.risk && a.risk.risk_amount ? a.risk.risk_amount : null,
    structure: deriveMarketStructure(bars, a.timeframe, now),
  };
}
