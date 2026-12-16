// Browser Web Worker: downloads real closed KuCoin candles through the dashboard proxy and runs the
// parity-tested engine (backtest or walk-forward). Never touches the exchange with credentials.
import { backtest, walkForward, precompute } from "/assets/engine/backtest.js";
import { parseKline, tfMs, findGaps } from "/assets/engine/kucoin.js";
import { HTF_MAP } from "/assets/engine/filters.js";

const prog = (p, text) => postMessage({ type: "progress", p, text });
// KuCoin public quota is per egress IP and Cloudflare IPs are shared, so pace requests and honour reset hints.
let nextAt = 0;
async function getJson(url) {
  for (let a = 0; a < 10; a++) {
    const gap = nextAt - Date.now(); if (gap > 0) await sleep(gap);
    nextAt = Date.now() + 350;
    const r = await fetch(url, { credentials: "same-origin" });
    if (r.status === 429 || r.status >= 500) {
      const reset = Number(r.headers.get("x-gw-ratelimit-reset")), ra = Number(r.headers.get("x-retry-after"));
      const wait = Math.min(30000, Math.max(2000 * (a + 1), Number.isFinite(ra) && ra > 0 ? ra * 1000 : 0, Number.isFinite(reset) && reset > 0 ? reset + 300 : 0));
      prog(null, `محدودیت نرخ KuCoin؛ ${Math.round(wait / 1000)} ثانیه صبر... (تلاش ${a + 1})`);
      await sleep(wait); continue;
    }
    const j = await r.json();
    if (String(j.code) !== "200000") throw new Error(j.error || j.msg || `KuCoin error ${j.code}`);
    return j.data;
  }
  throw new Error("KuCoin rate limit persisted - try again in a few minutes");
}
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
async function klines(sym, tf, start, end, label, p0, p1) {
  const step = tfMs(tf), out = new Map();
  let t = start, pages = Math.ceil((end - start) / step / 200) || 1, k = 0;
  while (t <= end) {
    const e = Math.min(t + step * 200, end);
    const rows = (await getJson(`/api/market/klines?symbol=${sym}&tf=${tf}&from=${t}&to=${e}`)) || [];
    let last = null;
    for (const row of rows) { const c = parseKline(row); if (c && c.ts >= start && c.ts <= end) out.set(c.ts, c); const x = Number(row[0]); if (last === null || x > last) last = x; }
    t = last !== null && last >= t ? last + step : e + step;
    prog(p0 + ((p1 - p0) * ++k) / pages, `${label}: ${out.size} کندل`);
  }
  const now = Date.now();
  return [...out.keys()].sort((a, b) => a - b).map((x) => out.get(x)).filter((c) => c.ts + step <= now);
}
async function sha256(obj) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(obj))); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""); }

onmessage = async (ev) => {
  const { symbol, tf, days, mode, folds, snapshot } = ev.data;
  const t0 = performance.now();
  try {
    const step = tfMs(tf), now = Date.now();
    const end = Math.floor(now / step) * step - step, warm = 300;
    const start = end - Math.round((days * 86400000) / step) * step - warm * step;
    const candles = await klines(symbol, tf, start, end, `${symbol} ${tf}`, 0, 0.35);
    if (candles.length < 400) throw new Error(`کندل کافی نیست (${candles.length})`);
    const htf = {};
    const hp = snapshot.filters.htf;
    if (hp && hp.enabled) {
      const htfTf = hp.params.timeframe === "auto" ? HTF_MAP[tf] : hp.params.timeframe;
      if (htfTf) htf[htfTf] = await klines(symbol, htfTf, start - 400 * tfMs(htfTf), end, `HTF ${htfTf}`, 0.35, 0.45);
    }
    const funding = new Map();
    for (let t = start; t < end; t += 30 * 86400000) {
      const rows = (await getJson(`/api/market/funding?symbol=${symbol}&from=${t}&to=${Math.min(t + 30 * 86400000, end)}`)) || [];
      for (const r of rows) funding.set(Number(r.timepoint), Number(r.fundingRate));
    }
    const fund = [...funding.entries()].sort((a, b) => a[0] - b[0]);
    prog(0.5, `${fund.length} نرخ فاندینگ؛ اجرای موتور روی ${candles.length} کندل...`);
    const progress = (i, n) => prog(0.5 + 0.45 * (i / n), `ارزیابی کندل ${i}/${n}`);
    let result;
    if (mode === "walkforward") {
      const bars = precompute(symbol, tf, candles, htf, fund, snapshot.filters, { window: 300, progress, start: warm });
      prog(0.96, "بهینه‌سازی درون‌نمونه و آزمون برون‌نمونه...");
      result = walkForward(symbol, tf, candles, htf, fund, snapshot, { folds, bars });
      result.metrics.bars_evaluated = bars.length;
    } else {
      result = backtest(symbol, tf, candles, htf, fund, snapshot, { window: 300, progress, start: warm });
    }
    const startMs = candles[warm] ? candles[warm].ts : candles[0].ts;
    const endMs = candles[candles.length - 1].ts;
    const candleRows = candles.map((c) => [c.ts, c.open, c.high, c.low, c.close, c.volume, c.turnover || 0]);
    const digest = await sha256(candleRows);
    const evaluationDigest = await sha256(candleRows.slice(warm));
    const dataset = {
      format: "adnani-backtest-dataset-v1",
      hash_algorithm: "SHA-256",
      dataset_hash_scope: "JSON.stringify of all dataset fields except dataset_sha256",
      symbol, timeframe: tf, start_ms: startMs, end_ms: endMs,
      run_mode: mode,
      folds: mode === "walkforward" ? folds : null,
      run_result: result,
      requested_days: days,
      requested_start_ms: start + warm * step,
      requested_end_ms: end,
      data_start_ms: candles[0].ts,
      data_end_ms: endMs,
      evaluation_start_ms: startMs,
      evaluation_end_ms: endMs,
      warmup_bars: warm,
      data_candle_count: candleRows.length,
      evaluation_candle_count: Math.max(0, candleRows.length - warm),
      candles: candleRows,
      htf: Object.fromEntries(Object.entries(htf).map(([key, rows]) => [key, rows.map((c) => [c.ts, c.open, c.high, c.low, c.close, c.volume, c.turnover || 0])])),
      funding: fund,
      settings: snapshot.settings,
      filters: snapshot.filters,
      candles_sha256: digest,
      evaluation_candles_sha256: evaluationDigest
    };
    dataset.dataset_sha256 = await sha256(dataset);
    postMessage({ type: "done", result, candles: candles.length, gaps: findGaps(candles, tf).length, start_ms: startMs, end_ms: endMs, bars: result.metrics.bars_evaluated, sha256: digest, dataset, seconds: (performance.now() - t0) / 1000 });
  } catch (e) { postMessage({ type: "error", error: e.message || String(e) }); }
};
