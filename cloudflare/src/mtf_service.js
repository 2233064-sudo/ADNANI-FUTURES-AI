// Bounded MTF scheduler. It reuses the existing KuCoin public client, D1 lease, risk gates and signal lifecycle.
// Deployment trigger: publish the validated configurable MTF filter support.
import { KuCoin, tfMs, findGaps } from "./kucoin.js";
import { snapshot, kvGet, kvSet, log } from "./store.js";
import { lastClosedBar, selectUniverse, issue, shouldRefreshUniverse } from "./service.js";
import { MTF_PRESETS, DEFAULT_MTF_FILTERS, normalizeMtfFilters, evaluateMtf } from "./mtf_strategy.js";
import { mtfMode } from "./mtf_mode.js";
import { mtfShadowVersion, ensureMtfShadowBaseline } from "./versions.js";
import { simulate } from "./sim.js";

/** Select due symbols by oldest completed MTF bar, with stable tie-breaking and retry cooldowns. */
/** Validate continuity only across the recent 60 closed bars used by the live strategy.
 * Older sparse history is reported separately and cannot permanently block a current clean window.
 */
export function assessMtfCandleContinuity(trendCandles, entryCandles, trendTf, entryTf, windowSize = 60) {
  const trendWindow = (Array.isArray(trendCandles) ? trendCandles : []).slice(-windowSize);
  const entryWindow = (Array.isArray(entryCandles) ? entryCandles : []).slice(-windowSize);
  const trendRecentGapPairs = findGaps(trendWindow, trendTf);
  const entryRecentGapPairs = findGaps(entryWindow, entryTf);
  const trendRecentGaps = trendRecentGapPairs.length;
  const entryRecentGaps = entryRecentGapPairs.length;
  const trendAllGaps = findGaps(Array.isArray(trendCandles) ? trendCandles : [], trendTf).length;
  const entryAllGaps = findGaps(Array.isArray(entryCandles) ? entryCandles : [], entryTf).length;
  return {
    trendWindow, entryWindow,
    recentGaps: trendRecentGaps + entryRecentGaps,
    historicalGaps: Math.max(0, trendAllGaps - trendRecentGaps) + Math.max(0, entryAllGaps - entryRecentGaps),
    trendRecentGaps, entryRecentGaps, trendRecentGapSamples: trendRecentGapPairs.slice(0, 5),
    entryRecentGapSamples: entryRecentGapPairs.slice(0, 5), windowSize,
  };
}

/** Back off on persistent candle gaps; do not spend D1 writes retrying the same broken window every 5m. */
export function mtfRetryDelayMs({ stale = false, gaps = 0 } = {}) {
  if (Number(gaps) > 0) return 30 * 60 * 1000;
  if (stale) return 60 * 1000;
  return 5 * 60 * 1000;
}

export function selectMtfBatch(symbols, { lastBars = {}, retryAfter = {}, expectedBar, maxSymbols = 10, cursor = 0, now = Date.now() } = {}) {
  const stable = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === "string" && s))].sort();
  if (!stable.length) return { batch: [], dueCount: 0, stableSymbols: stable };
  const expected = Number(expectedBar), n = stable.length;
  const start = ((Math.floor(Number(cursor) || 0) % n) + n) % n;
  const pending = stable.map((symbol, index) => {
    const raw = Number(lastBars[symbol]);
    const lastDone = Number.isFinite(raw) && raw >= 0 && raw <= expected ? raw : 0;
    const retryAt = Number(retryAfter[symbol]) || 0;
    return { symbol, lastDone, retryAt, rank: (index - start + n) % n };
  }).filter((item) => item.lastDone !== expected);
  const coolingDownCount = pending.filter((item) => item.retryAt > now).length;
  const due = pending.filter((item) => item.retryAt <= now)
    .sort((a, b) => a.lastDone - b.lastDone || a.rank - b.rank || a.symbol.localeCompare(b.symbol));
  const limit = Math.max(1, Math.min(n, Math.floor(Number(maxSymbols) || 10)));
  return { batch: due.slice(0, limit).map((item) => item.symbol), dueCount: due.length, coolingDownCount, stableSymbols: stable };
}

/** Record and resolve the isolated MTF strategy candidate for a selected config version. */
export async function recordMtfShadow(db, { versionId, profile, symbol, timeframe, barTime, candles, decision,
  fee = 0.0006, slippageBps = 3, expiryBars = 48, dataValid = true }) {
  const step = tfMs(timeframe);
  const open = (await db.prepare("SELECT id,decision,bar_time,entry,stop_loss,tp1,tp2,expiry_bars FROM af_mtf_shadow WHERE version_id=? AND profile=? AND symbol=? AND timeframe=? AND status IN ('OPEN','TP1_OPEN') AND bar_time<? ORDER BY bar_time LIMIT 20")
    .bind(Number(versionId), profile, symbol, timeframe, Number(barTime)).all()).results;
  for (const row of open) {
    const future = (candles || []).filter((c) => c.ts > row.bar_time);
    const expected = row.bar_time + step;
    const contiguous = future.length > 0 && future[0].ts === expected && future.every((c, i) => i === 0 || c.ts === future[i - 1].ts + step);
    if (!contiguous) {
      if (future.length) await db.prepare("UPDATE af_mtf_shadow SET status='UNRESOLVED',resolved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status IN ('OPEN','TP1_OPEN')").bind(row.id).run();
      continue;
    }
    const limit = Number(row.expiry_bars) || expiryBars;
    const result = simulate(row.decision, row.entry, row.stop_loss, row.tp1, row.tp2, expected, future, limit,
      { fee, slipBps: slippageBps, finalize: future.length >= limit });
    const stillOpen = result.status === "OPEN" || result.status === "TP1_OPEN";
    await db.prepare("UPDATE af_mtf_shadow SET status=?,result_r=?,resolved_at=? WHERE id=? AND status IN ('OPEN','TP1_OPEN')")
      .bind(result.status, result.result_r ?? null, stillOpen ? null : new Date().toISOString(), row.id).run();
  }
  const d = dataValid ? decision : { decision: "WAIT", reason: "داده ناقص، کهنه یا دارای شکاف است." };
  let dir = ["LONG", "SHORT"].includes(d?.decision) ? d.decision : "NO_TRADE";
  let reason = String(d?.reason || (dir === "NO_TRADE" ? "بدون تریگر" : "تریگر MTF")).slice(0, 300);
  if (dir !== "NO_TRADE") {
    const busy = await db.prepare("SELECT 1 AS yes FROM af_mtf_shadow WHERE version_id=? AND profile=? AND symbol=? AND timeframe=? AND status IN ('OPEN','TP1_OPEN') LIMIT 1")
      .bind(Number(versionId), profile, symbol, timeframe).first();
    if (busy) { dir = "NO_TRADE"; reason = "busy: معامله Shadow قبلی هنوز باز است."; }
  }
  // The full evaluation remains in af_scan_log. Persist only directional candidates
  // in af_mtf_shadow, where rows exist to track hypothetical outcomes.
  if (dir === "NO_TRADE") return { decision: dir, reason, persisted: false };
  const lv = d;
  await db.prepare("INSERT OR IGNORE INTO af_mtf_shadow(version_id,profile,symbol,timeframe,bar_time,decision,score,reason,entry,stop_loss,tp1,tp2,expiry_bars,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(Number(versionId), profile, symbol, timeframe, Number(barTime), dir, Number.isFinite(Number(d?.setup_score)) ? Number(d.setup_score) : null, reason,
      lv?.entry ?? null, lv?.stop_loss ?? null, lv?.tp1 ?? null, lv?.tp2 ?? null, Math.max(1, Number(expiryBars) || 48), lv ? "OPEN" : "NONE").run();
  return { decision: dir, reason };
}
export async function tickMtf(env, { kc = new KuCoin(), now = Date.now(), maxSymbols = 10, notify = async () => {} } = {}) {
  const db = env.DB, mode = await mtfMode(db);
  if (!mode.active) return { active: false, scanned: 0, symbols: 0 };
  const profile = mode.profile || "scalp", preset = MTF_PRESETS[profile] || MTF_PRESETS.scalp;
  const storedFilterConfig = await kvGet(db, "mtf:filters", null);
  const filterConfig = normalizeMtfFilters(storedFilterConfig || DEFAULT_MTF_FILTERS);
  if (!storedFilterConfig) await kvSet(db, "mtf:filters", filterConfig);
  const snap = await snapshot(db), s = snap.settings;
  if (s.paused) return { active: true, paused: true, scanned: 0, symbols: 0 };
  const contracts = await kc.activeContracts(0, 5000);
  // Keep the broad liquidity-ranked universe, but schedule oldest due bars first.
  // Stable tie-breaking prevents turnover-rank reordering from starving lower-ranked symbols.
  const symbols = selectUniverse(contracts, s.symbols, 75);
  if (!symbols.length) throw new Error("هیچ قرارداد فعال USDT-M برای اسکن معتبر نیست.");
  const activeUniverse = await kvGet(db, "universe:active", null);
  if (shouldRefreshUniverse(activeUniverse, symbols, now, 5 * 60 * 1000)) {
    await kvSet(db, "universe:active", { symbols, updated_at: now, source: "kucoin-active-contracts-mtf" });
  }
  let shadow = await mtfShadowVersion(db).catch(() => null);
  if (!shadow) { try { shadow = await ensureMtfShadowBaseline(db, "system:mtf-shadow"); } catch (e) { await log(db, "WARN", "mtf-shadow", "baseline snapshot: " + e.message); } }
  const cursor = Number(await kvGet(db, "mtf:cursor", 0)) || 0;
  const entryEndForSchedule = lastClosedBar(preset.entryTf, now);
  const prefixes = { last: `mtf:lastbar:${profile}:`, retry: `mtf:retry-after:${profile}:` };
  const markerRows = await db.prepare("SELECT key,value FROM af_kv WHERE key LIKE ? OR key LIKE ?")
    .bind(`${prefixes.last}%`, `${prefixes.retry}%`).all();
  const lastBars = {}, retryAfter = {};
  for (const row of markerRows.results || []) {
    const key = String(row.key), value = Number(row.value);
    if (key.startsWith(prefixes.last)) lastBars[key.slice(prefixes.last.length)] = value;
    else if (key.startsWith(prefixes.retry)) retryAfter[key.slice(prefixes.retry.length)] = value;
  }
  const schedule = selectMtfBatch(symbols, { lastBars, retryAfter, expectedBar: entryEndForSchedule, maxSymbols, cursor, now });
  const batch = schedule.batch;
  const shadowFilters = shadow?.snap && Object.hasOwn(shadow.snap, "mtf_filters") ? shadow.snap.mtf_filters : null;
  const out = { active: true, profile, symbols: symbols.length, due: schedule.dueCount, cooling_down: schedule.coolingDownCount, scanned: 0, waiting: 0, issued: [], errors: [], shadow_version_id: shadowFilters ? shadow.id : null, shadow_evaluated: 0, estimated_cycle_minutes: Math.ceil(symbols.length / Math.max(1, maxSymbols)) };
  for (const symbol of batch) {
    try {
      const [trendCandles, entryCandles] = await Promise.all([
        kc.klines(symbol, preset.trendTf, lastClosedBar(preset.trendTf, now) - 179 * tfMs(preset.trendTf), lastClosedBar(preset.trendTf, now), { nowMs: now, retries: 0, timeoutMs: 5000 }),
        kc.klines(symbol, preset.entryTf, lastClosedBar(preset.entryTf, now) - 179 * tfMs(preset.entryTf), lastClosedBar(preset.entryTf, now), { nowMs: now, retries: 0, timeoutMs: 5000 }),
      ]);
      const trendEnd = lastClosedBar(preset.trendTf, now), entryEnd = lastClosedBar(preset.entryTf, now);
      const continuity = assessMtfCandleContinuity(trendCandles, entryCandles, preset.trendTf, preset.entryTf, 60);
      const { trendWindow, entryWindow, recentGaps: gaps, historicalGaps } = continuity;
      const lateMin = (now - (entryEnd + tfMs(preset.entryTf))) / 60000;
      const staleLimit = Math.max(1, Number(s.max_signal_delay_min) || 15);
      let d = gaps ? { decision: "WAIT", reason: "شکاف در پنجرهٔ اخیر کندل‌ها؛ تحلیل متوقف شد." } :
        lateMin > staleLimit ? { decision: "WAIT", reason: `کندل ورود ${Math.round(lateMin)} دقیقه قدیمی است.` } :
        evaluateMtf({ symbol, profile, trendCandles: trendWindow, entryCandles: entryWindow, now, fee: s.taker_fee, slippageBps: s.slippage_bps, filters: filterConfig });
      const stale = !entryCandles.length || entryCandles.at(-1)?.ts !== entryEnd || !trendCandles.length || trendCandles.at(-1)?.ts !== trendEnd;
      if (stale) { d.decision = "WAIT"; d.reason = "کندل بسته‌شده مورد انتظار دریافت نشد؛ داده قدیمی است."; }
      if (shadowFilters && entryCandles.length && entryCandles.at(-1)?.ts === entryEnd) {
        try {
          const shadowDecision = gaps || stale || lateMin > staleLimit
            ? { decision: "WAIT", reason: gaps ? "شکاف در پنجرهٔ اخیر کندل‌ها." : "کندل ورود کهنه یا ناقص است." }
            : evaluateMtf({ symbol, profile, trendCandles: trendWindow, entryCandles: entryWindow, now, fee: s.taker_fee, slippageBps: s.slippage_bps, filters: shadowFilters });
          await recordMtfShadow(db, { versionId: shadow.id, profile, symbol, timeframe: preset.entryTf, barTime: entryEnd,
            candles: entryCandles, decision: shadowDecision, fee: s.taker_fee, slippageBps: s.slippage_bps,
            expiryBars: s.signal_expiry_bars, dataValid: !gaps && !stale && lateMin <= staleLimit });
          out.shadow_evaluated++;
        } catch (e) { out.errors.push({ symbol, shadow_error: String(e.message || e).slice(0, 180) }); await log(db, "WARN", "mtf-shadow", symbol + ": " + e.message); }
      }
      let signal = null, issueReason = d.reason || "بدون تریگر";
      let completeEvaluation = !stale && !gaps;
      let retryDelayMs = mtfRetryDelayMs({ stale, gaps });
      if (d.decision === "LONG" || d.decision === "SHORT") {
        const [contract, funding] = await Promise.all([
          kc.contract(symbol, 0, 5000).catch(() => null),
          kc.fundingCurrent(symbol, 0, 5000).catch(() => null),
        ]);
        if (!contract || !funding || !Number.isFinite(Number(funding.value))) {
          d.decision = "WAIT";
          d.reason = "اطلاعات قرارداد یا نرخ فاندینگ برای محاسبه ریسک/هزینه کامل نیست.";
          issueReason = d.reason;
          completeEvaluation = false;
          retryDelayMs = 60 * 1000;
          out.waiting++;
        } else {
        const draft = {
          decision: d.decision, symbol, timeframe: preset.entryTf, bar_time: d.bar_time, setup_score: d.setup_score,
          quality: d.quality, reasons: d.reasons, results: [], net_rr: d.net_rr,
          levels: { entry: d.entry, stop_loss: d.stop_loss, tp1: d.tp1, tp2: d.tp2, risk_per_unit: d.risk_per_unit, sl_atr: d.sl_atr },
        };
        [signal, issueReason] = await issue(db, draft, s, contract, Number(funding.value), { env, evidence: entryCandles, now, engine: "E_mtf" });
        if (signal) { out.issued.push(signal.id); await notify("signal", signal); }
        }
      } else out.waiting++;
      if (completeEvaluation) {
        await kvSet(db, `mtf:lastbar:${profile}:${symbol}`, entryEnd);
        // Avoid a redundant D1 row write when this symbol was never cooling down.
        if (Number(retryAfter[symbol]) > 0) await kvSet(db, `mtf:retry-after:${profile}:${symbol}`, 0);
      } else {
        await kvSet(db, `mtf:retry-after:${profile}:${symbol}`, now + retryDelayMs);
      }
      await db.prepare("INSERT INTO af_scan_log(symbol,timeframe,bar_time,decision,score,details,elapsed_ms) VALUES (?,?,?,?,?,?,?)")
        .bind(symbol, preset.entryTf, entryEnd, signal ? d.decision : "NO_TRADE", Number(d.setup_score) || 0,
          JSON.stringify({ source: "mtf", profile, trend_timeframe: preset.trendTf, decision: d.decision, reason: d.reason || null, issue: issueReason, trend_structure: d.trendStructure || null, entry_structure: d.entryStructure || null, net_rr: d.net_rr || null, gaps, historical_gaps: historicalGaps, validation_bars: continuity.windowSize, trend_recent_gaps: continuity.trendRecentGaps, entry_recent_gaps: continuity.entryRecentGaps, trend_gap_samples: continuity.trendRecentGapSamples, entry_gap_samples: continuity.entryRecentGapSamples, latest_trend_bar: trendCandles.at(-1)?.ts ?? null, expected_trend_bar: trendEnd, latest_entry_bar: entryCandles.at(-1)?.ts ?? null, expected_entry_bar: entryEnd, stale, late_minutes: Math.round(lateMin * 10) / 10, retry_delay_ms: completeEvaluation ? 0 : retryDelayMs }),
          0).run();
      out.scanned++;
    } catch (e) {
      out.errors.push({ symbol, error: String(e.message || e).slice(0, 180) });
      await kvSet(db, `mtf:retry-after:${profile}:${symbol}`, now + 60 * 1000);
      await log(db, "WARN", "mtf-scan", `${symbol} ${preset.trendTf}/${preset.entryTf}: ${e.message}`);
    }
  }
  const nextCursor = (cursor + batch.length) % symbols.length;
  if (nextCursor !== cursor) await kvSet(db, "mtf:cursor", nextCursor);
  out.nextCursor = nextCursor;
  out.completedCycle = batch.length === schedule.dueCount && schedule.coolingDownCount === 0;
  out.dueRemaining = Math.max(0, schedule.dueCount - batch.length) + schedule.coolingDownCount;
  return out;
}
