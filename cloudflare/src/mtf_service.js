// Bounded MTF scheduler. It reuses the existing KuCoin public client, D1 lease, risk gates and signal lifecycle.
// Deployment trigger: publish the validated configurable MTF filter support.
import { KuCoin, tfMs, findGaps } from "./kucoin.js";
import { snapshot, kvGet, kvSet, log } from "./store.js";
import { lastClosedBar, selectUniverse, issue } from "./service.js";
import { MTF_PRESETS, DEFAULT_MTF_FILTERS, normalizeMtfFilters, evaluateMtf } from "./mtf_strategy.js";
import { mtfMode } from "./mtf_mode.js";

export async function tickMtf(env, { kc = new KuCoin(), now = Date.now(), maxSymbols = 10, notify = async () => {} } = {}) {
  const db = env.DB, mode = await mtfMode(db);
  if (!mode.active) return { active: false, scanned: 0, symbols: 0 };
  const profile = mode.profile || "scalp", preset = MTF_PRESETS[profile] || MTF_PRESETS.scalp;
  const storedFilterConfig = await kvGet(db, "mtf:filters", null);
  const filterConfig = normalizeMtfFilters(storedFilterConfig || DEFAULT_MTF_FILTERS);
  if (!storedFilterConfig) await kvSet(db, "mtf:filters", filterConfig);
  const snap = await snapshot(db), s = snap.settings;
  if (s.paused) return { active: true, paused: true, scanned: 0, symbols: 0 };
  const contracts = await kc.activeContracts();
  // Keep the 5m MTF scan responsive while retaining a broad, liquidity-ranked universe.
  // Ten symbols per cron tick across 75 symbols yields an ~8-minute full cycle.
  const symbols = selectUniverse(contracts, s.symbols, 75);
  if (!symbols.length) throw new Error("هیچ قرارداد فعال USDT-M برای اسکن معتبر نیست.");
  await kvSet(db, "universe:active", { symbols, updated_at: now, source: "kucoin-active-contracts-mtf" });
  const cursor = Number(await kvGet(db, "mtf:cursor", 0)) || 0;
  const batch = Array.from({ length: Math.min(maxSymbols, symbols.length) }, (_, i) => symbols[(cursor + i) % symbols.length]);
  const out = { active: true, profile, symbols: symbols.length, scanned: 0, waiting: 0, issued: [], errors: [], estimated_cycle_minutes: Math.ceil(symbols.length / Math.max(1, maxSymbols)) };
  for (const symbol of batch) {
    try {
      const [trendCandles, entryCandles] = await Promise.all([
        kc.klines(symbol, preset.trendTf, lastClosedBar(preset.trendTf, now) - 179 * tfMs(preset.trendTf), lastClosedBar(preset.trendTf, now), { nowMs: now }),
        kc.klines(symbol, preset.entryTf, lastClosedBar(preset.entryTf, now) - 179 * tfMs(preset.entryTf), lastClosedBar(preset.entryTf, now), { nowMs: now }),
      ]);
      const trendEnd = lastClosedBar(preset.trendTf, now), entryEnd = lastClosedBar(preset.entryTf, now);
      const lastDone = await kvGet(db, `mtf:lastbar:${profile}:${symbol}`, null);
      if (lastDone === entryEnd) { out.waiting++; continue; }
      const gaps = findGaps(trendCandles, preset.trendTf).length + findGaps(entryCandles, preset.entryTf).length;
      const lateMin = (now - (entryEnd + tfMs(preset.entryTf))) / 60000;
      const staleLimit = Math.max(1, Number(s.max_signal_delay_min) || 15);
      let d = gaps ? { decision: "WAIT", reason: "شکاف در داده کندل؛ تحلیل متوقف شد." } :
        lateMin > staleLimit ? { decision: "WAIT", reason: `کندل ورود ${Math.round(lateMin)} دقیقه قدیمی است.` } :
        evaluateMtf({ symbol, profile, trendCandles, entryCandles, now, fee: s.taker_fee, slippageBps: s.slippage_bps, filters: filterConfig });
      const stale = !entryCandles.length || entryCandles.at(-1)?.ts !== entryEnd || !trendCandles.length || trendCandles.at(-1)?.ts !== trendEnd;
      if (stale) { d.decision = "WAIT"; d.reason = "کندل بسته‌شده مورد انتظار دریافت نشد؛ داده قدیمی است."; }
      let signal = null, issueReason = d.reason || "بدون تریگر";
      let completeEvaluation = !stale && !gaps;
      if (d.decision === "LONG" || d.decision === "SHORT") {
        const [contract, funding] = await Promise.all([
          kc.contract(symbol).catch(() => null),
          kc.fundingCurrent(symbol).catch(() => null),
        ]);
        if (!contract || !funding || !Number.isFinite(Number(funding.value))) {
          d.decision = "WAIT";
          d.reason = "اطلاعات قرارداد یا نرخ فاندینگ برای محاسبه ریسک/هزینه کامل نیست.";
          issueReason = d.reason;
          completeEvaluation = false;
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
      if (completeEvaluation) await kvSet(db, `mtf:lastbar:${profile}:${symbol}`, entryEnd);
      await db.prepare("INSERT INTO af_scan_log(symbol,timeframe,bar_time,decision,score,details,elapsed_ms) VALUES (?,?,?,?,?,?,?)")
        .bind(symbol, preset.entryTf, entryEnd, signal ? d.decision : "NO_TRADE", Number(d.setup_score) || 0,
          JSON.stringify({ source: "mtf", profile, trend_timeframe: preset.trendTf, decision: d.decision, reason: d.reason || null, issue: issueReason, trend_structure: d.trendStructure || null, entry_structure: d.entryStructure || null, net_rr: d.net_rr || null, gaps }),
          0).run();
      out.scanned++;
    } catch (e) {
      out.errors.push({ symbol, error: String(e.message || e).slice(0, 180) });
      await log(db, "WARN", "mtf-scan", `${symbol} ${preset.trendTf}/${preset.entryTf}: ${e.message}`);
    }
  }
  await kvSet(db, "mtf:cursor", (cursor + batch.length) % symbols.length);
  out.nextCursor = (cursor + batch.length) % symbols.length;
  out.completedCycle = out.nextCursor === 0;
  return out;
}
