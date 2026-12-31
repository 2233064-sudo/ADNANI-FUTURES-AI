// Engines API: live shadow competition statistics and offline OOS research reports.
// Research only: nothing here can issue a signal or place an order. Promotion of an engine to live issuance is NOT
// possible from the dashboard; it requires OOS evidence (ELIGIBLE report), a code change in a reviewed PR and owner approval.
import { ENGINES, REGIMES, REGIME_FA, stats } from "./engines.js";
import { snapshot } from "./store.js";

const RESEARCH_ENGINES = [...Object.keys(ENGINES), "G_lgbm", "G_rf", "G_logit"];
const STATUSES = ["BASELINE", "REJECTED", "INSUFFICIENT_SAMPLE", "NO_TRADES", "ELIGIBLE_FOR_SHADOW_PROMOTION"];
const RESOLVED = ["SL", "TP1", "TP1_BE", "TP1_TP2", "TP2", "EXPIRED", "TP1_EXPIRED"];
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const roundP = (x) => Math.round(x * 10000) / 10000;

function reasonFamily(reason) {
  const value = String(reason || "").trim();
  if (value.startsWith("momentum er")) return "momentum_continuation";
  if (value.startsWith("mean reversion z")) return "mean_reversion";
  if (value.startsWith("HTF ") && value.includes("EMA20 re-cross")) return "mtf_ema20_recross";
  if (value === "order flow aligned") return "orderflow_aligned";
  if (value === "order-flow data missing or conflicting") return "orderflow_data_missing";
  if (value.startsWith("sweep +")) return "liquidity_sweep_confirmed";
  if (value === "higher timeframes not aligned") return "mtf_bias_not_aligned";
  if (value === "no entry trigger") return "mtf_entry_trigger_missing";
  if (value === "no statistical setup") return "quant_setup_not_found";
  return value.slice(0, 80) || "unspecified";
}

async function sha256(text) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Live shadow statistics per engine, per regime and versus the baseline on the same candles. */
export async function liveStats(db, days = 90) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const rows = (await db.prepare("SELECT engine,symbol,timeframe,bar_time,decision,regime,reason,status,result_r FROM af_engine_shadow WHERE created_at>=? ORDER BY id DESC LIMIT 50000").bind(since).all()).results;
  const out = {};
  for (const e of Object.keys(ENGINES)) {
    const mine = rows.filter((r) => r.engine === e);
    const res = mine.filter((r) => RESOLVED.includes(r.status));
    const byReg = {};
    for (const rg of [...REGIMES, "UNKNOWN"]) { const x = res.filter((r) => r.regime === rg); if (x.length) byReg[rg] = stats(x); }
    const pairs = new Map();
    for (const row of mine) {
      const key = [row.symbol, row.timeframe].join("|");
      if (!pairs.has(key)) pairs.set(key, []);
      pairs.get(key).push(row);
    }
    const by_pair = Object.fromEntries([...pairs.entries()].map(([key, rows]) => {
      const settled = rows.filter((r) => RESOLVED.includes(r.status));
      return [key, { symbol: rows[0].symbol, timeframe: rows[0].timeframe, evaluations: rows.length,
        signals: rows.filter((r) => r.decision !== "NO_TRADE").length, ...stats(settled) }];
    }));
    const reasonGroups = new Map();
    for (const row of mine) {
      const reason = String(row.reason || "علت ثبت نشده").slice(0, 160);
      if (!reasonGroups.has(reason)) reasonGroups.set(reason, []);
      reasonGroups.get(reason).push(row);
    }
    const by_reason = Object.fromEntries([...reasonGroups.entries()]
      .sort((a, b) => b[1].length - a[1].length).slice(0, 8)
      .map(([reason, rows]) => [reason, { evaluations: rows.length,
        ...stats(rows.filter((r) => RESOLVED.includes(r.status))) }]));
    const tradeReasonGroups = new Map(), rejectionReasonGroups = new Map();
    for (const row of mine) {
      const family = reasonFamily(row.reason);
      const target = row.decision === "NO_TRADE" ? rejectionReasonGroups : tradeReasonGroups;
      if (!target.has(family)) target.set(family, []);
      target.get(family).push(row);
    }
    const summarizeReasons = (groups) => Object.fromEntries([...groups.entries()]
      .sort((a, b) => b[1].length - a[1].length).slice(0, 8)
      .map(([family, rows]) => [family, { evaluations: rows.length,
        ...stats(rows.filter((r) => RESOLVED.includes(r.status))) }]));
    const by_trade_reason_family = summarizeReasons(tradeReasonGroups);
    const by_rejection_reason_family = summarizeReasons(rejectionReasonGroups);
    out[e] = { evaluations: mine.length, signals: mine.filter((r) => r.decision !== "NO_TRADE").length, open: mine.filter((r) => r.status === "OPEN").length,
      unresolved: mine.filter((r) => r.status === "UNRESOLVED").length, ...stats(res), by_regime: byReg, by_pair, by_reason,
      by_trade_reason_family, by_rejection_reason_family,
      long: stats(res.filter((r) => r.decision === "LONG")), short: stats(res.filter((r) => r.decision === "SHORT")) };
  }
  const b = out.baseline;
  for (const e of Object.keys(out)) {
    const x = out[e];
    x.delta_expectancy_vs_baseline = e === "baseline" || x.expectancy_r === null || b.expectancy_r === null ? null : x.expectancy_r - b.expectancy_r;
    for (const [key, pair] of Object.entries(x.by_pair)) {
      const basePair = b.by_pair[key];
      pair.delta_expectancy_vs_baseline = e === "baseline" || !basePair || pair.expectancy_r === null || basePair.expectancy_r === null
        ? null : pair.expectancy_r - basePair.expectancy_r;
    }
  }
  const regimes = {};
  for (const r of rows) if (r.engine === "baseline") regimes[r.regime || "UNKNOWN"] = (regimes[r.regime || "UNKNOWN"] || 0) + 1;
  return { days, engines: out, regime_counts: regimes, rows: rows.length, window_start: since, as_of: new Date().toISOString(), cohort: "shadow_rows_created_within_window", resolved_statuses: [...RESOLVED] };
}

function compactDiagnosticGroups(groups, limit = 12) {
  if (!groups || typeof groups !== "object" || Array.isArray(groups)) return {};
  return Object.fromEntries(Object.entries(groups).slice(0, limit).map(([label, metric]) => [String(label).slice(0, 100), {
    trades: num(metric?.total_trades ?? metric?.trades),
    win_rate: num(metric?.win_rate),
    profit_factor: num(metric?.profit_factor),
    expectancy_r: num(metric?.expectancy_r),
    net_r: num(metric?.net_r),
  }]));
}

/** Validate an uploaded `python -m adnani compete` JSON and return one row per engine. Status is re-derived server-side. */
export function parseReport(rep) {
  if (!rep || typeof rep !== "object") throw new Error("invalid report: expected the JSON written by python -m adnani compete");
  const sym = String(rep.symbol || ""), tf = String(rep.timeframe || ""), days = Number(rep.days);
  if (!/^[A-Z0-9]{2,20}USDTM$/.test(sym)) throw new Error("invalid report: symbol");
  if (!/^(1m|5m|15m|30m|1h|2h|4h|8h|12h|1d)$/.test(tf)) throw new Error("invalid report: timeframe");
  if (!Number.isInteger(days) || days < 7 || days > 2000) throw new Error("invalid report: days");
  if (!rep.engines || typeof rep.engines !== "object") throw new Error("invalid report: engines missing");
  const out = [];
  for (const [e, v] of Object.entries(rep.engines)) {
    if (!RESEARCH_ENGINES.includes(e)) throw new Error(`invalid report: unknown engine ${e}`);
    const o = v && v.oos ? v.oos : {}, vd = v && v.verdict ? v.verdict : {};
    let status = e === "baseline" ? "BASELINE" : String(vd.status || "");
    if (!STATUSES.includes(status)) throw new Error(`invalid report: status of ${e}`);
    const oos = { trades: num(o.total_trades), win_rate: num(o.win_rate), pf: num(o.profit_factor), expectancy_r: num(o.expectancy_r), net_r: num(o.net_r), max_dd_r: num(o.max_dd_r ?? o.max_drawdown_r),
      sharpe: num(o.sharpe), sortino: num(o.sortino), max_consec_losses: num(o.max_consecutive_losses), sample: o.sample_status || null,
      folds: Array.isArray(v.folds) ? v.folds.map((f) => (f && f.oos ? num(f.oos.expectancy_r) : null)) : [],
      expectancy_ci95: o.expectancy_ci95 && Number.isFinite(Number(o.expectancy_ci95.lower)) && Number.isFinite(Number(o.expectancy_ci95.upper))
        ? { lower: num(o.expectancy_ci95.lower), upper: num(o.expectancy_ci95.upper), n: num(o.expectancy_ci95.n), method: String(o.expectancy_ci95.method || "") } : null,
      monte_carlo: v.monte_carlo || null,
      diagnostics: {
        by_direction: compactDiagnosticGroups(v.by_direction, 4),
        by_regime: compactDiagnosticGroups(v.by_regime, 10),
        by_reason_family: compactDiagnosticGroups(v.by_reason_family, 10),
      } };
    // Baseline is the only autonomous issuance lane. Derive its OOS status from
    // the report itself; the Python baseline verdict intentionally has no promotion
    // status because it is the reference engine, not a challenger.
    if (e === "baseline") {
      const p = num(vd.bootstrap_p);
      const ciPass = oos.expectancy_ci95 !== null && oos.expectancy_ci95.lower > 0;
      const stableFolds = oos.folds.length >= 3 && oos.folds.every((x) => x !== null && x > 0);
      status = (oos.trades || 0) >= 30 && (oos.pf || 0) > 1 && (oos.expectancy_r || 0) > 0 &&
        stableFolds && ciPass && p !== null && p <= 0.05 ? "ELIGIBLE_FOR_SHADOW_PROMOTION" :
        (oos.trades || 0) < 30 ? "INSUFFICIENT_SAMPLE" : "REJECTED";
    }
    // Never trust an uploaded challenger "eligible": it must be consistent with
    // the evidence in the same file. Baseline uses the stricter OOS gate above.
    const pairedCi = vd.paired_vs_baseline?.ci95;
    const ci = oos.expectancy_ci95;
    const verdictCi = vd.expectancy_ci95;
    const rawP = num(vd.bootstrap_p);
    const adjustedP = num(vd.bootstrap_p_adjusted);
    const correctionTests = num(vd.multiple_testing_tests);
    const expectedAdjustedP = rawP === null || correctionTests === null ? null : roundP(Math.min(1, rawP * correctionTests));
    const correctionConsistent = expectedAdjustedP !== null && adjustedP !== null &&
      Math.abs(expectedAdjustedP - adjustedP) <= 0.0002;
    const consistent = vd.edge_proven === true && (oos.trades || 0) >= 30 && (oos.pf || 0) > 1 &&
      (oos.expectancy_r || 0) > 0 && ci && Number(ci.lower) > 0 && verdictCi && Number(verdictCi.lower) > 0 &&
      adjustedP !== null && adjustedP <= 0.05 && correctionTests !== null && correctionTests >= 1 &&
      correctionConsistent && Array.isArray(pairedCi) && Number(pairedCi[0]) > 0;
    if (e !== "baseline" && status === "ELIGIBLE_FOR_SHADOW_PROMOTION" && !consistent) status = "REJECTED";
    out.push({ engine: e, symbol: sym, timeframe: tf, days, status, oos, verdict: {
      edge_proven: vd.edge_proven === true, reasons: Array.isArray(vd.reasons) ? vd.reasons.map(String).slice(0, 10) : [],
      bootstrap_p: num(vd.bootstrap_p), bootstrap_p_adjusted: adjustedP, multiple_testing_tests: correctionTests,
      expectancy_ci95: ci || null, paired_vs_baseline: vd.paired_vs_baseline || null,
      vs_baseline: vd.vs_baseline || null, ml: v.ml || null } });
  }
  if (!out.length) throw new Error("invalid report: no engines");
  return out;
}

export async function handleEngines({ db, path, method, need, readBody, actor, J, url }) {
  if (path === "engines/regime" && method === "GET") {
    need("read.basic");
    const q = url ? url.searchParams : new URLSearchParams();
    const r = await db.prepare("SELECT regime FROM af_engine_shadow WHERE engine='baseline' AND symbol=? AND timeframe=? AND bar_time=?").bind(String(q.get("symbol") || ""), String(q.get("tf") || ""), Number(q.get("bar")) || 0).first();
    return J({ ok: true, regime: r ? r.regime : null, regime_fa: r ? REGIME_FA[r.regime] || r.regime : null });
  }
  if (path === "engines" && method === "GET") {
    need("read");
    const s = (await snapshot(db)).settings;
    const live = await liveStats(db);
    const reports = (await db.prepare("SELECT r.* FROM af_engine_reports r JOIN (SELECT MAX(id) AS id FROM af_engine_reports GROUP BY engine,symbol,timeframe) m ON m.id=r.id ORDER BY r.symbol,r.timeframe,r.engine").all()).results
      .map((r) => ({ ...r, oos: JSON.parse(r.oos), verdict: r.verdict ? JSON.parse(r.verdict) : null }));
    const recent = (await db.prepare("SELECT engine,symbol,timeframe,bar_time,decision,score,regime,reason,status,result_r FROM af_engine_shadow WHERE decision!='NO_TRADE' ORDER BY id DESC LIMIT 40").all()).results;
    return J({ ok: true, registry: ENGINES, research_engines: RESEARCH_ENGINES, regimes_fa: REGIME_FA, enabled: s.shadow_engines, live_engine: "baseline", live, reports, recent,
      eligible: reports.filter((r) => r.status === "ELIGIBLE_FOR_SHADOW_PROMOTION").map((r) => `${r.engine} ${r.symbol} ${r.timeframe}`),
      note: "Shadow results are hypothetical (no portfolio gates, funding excluded live). Scores are quality scores, not win probabilities. Live issuance always uses the baseline engine." });
  }
  if (path === "engines/reports" && method === "POST") {
    need("settings.write");
    const b = await readBody();
    const rows = parseReport(b.report);
    const sha = await sha256(JSON.stringify(b.report));
    const dup = await db.prepare("SELECT COUNT(*) AS n FROM af_engine_reports WHERE source_sha=?").bind(sha).first();
    if (dup && dup.n) throw new Error("invalid report: this exact file was already uploaded");
    await db.batch(rows.map((r) => db.prepare("INSERT INTO af_engine_reports(engine,symbol,timeframe,days,status,oos,verdict,source_sha,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(r.engine, r.symbol, r.timeframe, r.days, r.status, JSON.stringify(r.oos), JSON.stringify(r.verdict), sha, actor)));
    return J({ ok: true, inserted: rows.length, sha256: sha, statuses: Object.fromEntries(rows.map((r) => [r.engine, r.status])) });
  }
  return null;
}
