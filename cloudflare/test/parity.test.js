// The JS engine must reproduce the Python reference implementation bar-by-bar on real KuCoin data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MarketContext } from "../src/context.js";
import { computeResults, decide } from "../src/engine.js";
import { simulate } from "../src/sim.js";

const root = new URL("../../", import.meta.url);
const fx = JSON.parse(readFileSync(new URL("tests/fixtures/xbtusdtm_real.json", root)));
const exp = JSON.parse(readFileSync(new URL("cloudflare/test/expected.json", root)));
const C = (rows) => rows.map((r) => ({ ts: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], turnover: r[6] || 0 }));
const c1 = C(fx["1h"]), c4 = C(fx["4h"]);
const tape = (i) => c1.slice(Math.max(0, i - 40), i + 1).map((c, j) => ({ ts: c.ts + j, side: c.close >= c.open ? "buy" : "sell", size: c.volume / 1000, price: c.close }));
const oi = (i) => c1.slice(Math.max(0, i - 30), i + 1).map((c, k) => [c.ts, 1e6 + ((k * 37) % 101) * 1000 + c.close, c.close]);
const close = (a, b) => a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));

test("JS engine matches Python reference on real XBTUSDTM data", () => {
  let n = 0, ms = 0, mismatches = [];
  for (const cs of exp.cases) {
    const i = cs.i, mode = cs.case === "default_backtest" ? "backtest" : "live";
    const filters = mode === "backtest" ? exp.base_filters : exp.variant;
    const kw = { symbol: "XBTUSDTM", timeframe: "1h", candles: c1.slice(Math.max(0, i - 399), i + 1), htfCandles: { "4h": c4, "1d": [] }, fundingRate: 0.0001 * ((i % 7) - 3), mode };
    if (mode === "live") { kw.trades = tape(i); kw.oiSeries = oi(i); if (i % 11 === 0) kw.dataErrors = { funding: "HTTP 500" }; }
    const t0 = performance.now();
    const ctx = new MarketContext(kw);
    const d = decide(ctx, computeResults(ctx, filters), exp.settings);
    ms += performance.now() - t0; n++;
    const where = `${cs.case}@${i}`;
    for (const [k, v] of [["decision", d.decision], ["quality", d.quality], ["agree", d.agree], ["oppose", d.oppose]]) if (v !== cs[k]) mismatches.push(`${where} ${k}: js=${v} py=${cs[k]}`);
    if (!close(d.setup_score, cs.setup_score)) mismatches.push(`${where} score js=${d.setup_score} py=${cs.setup_score}`);
    if (!close(d.net_rr, cs.net_rr)) mismatches.push(`${where} net_rr js=${d.net_rr} py=${cs.net_rr}`);
    if (JSON.stringify(d.rejections) !== JSON.stringify(cs.rejections)) mismatches.push(`${where} rejections\n js=${JSON.stringify(d.rejections)}\n py=${JSON.stringify(cs.rejections)}`);
    if (JSON.stringify(d.reasons) !== JSON.stringify(cs.reasons)) mismatches.push(`${where} reasons\n js=${JSON.stringify(d.reasons)}\n py=${JSON.stringify(cs.reasons)}`);
    cs.results.forEach((pr, k) => {
      const jr = d.results[k];
      if (jr.filter_id !== pr.filter_id || jr.status !== pr.status || jr.vote !== pr.vote || !close(jr.strength, pr.strength) || jr.reason !== pr.reason || JSON.stringify(jr.blocks) !== JSON.stringify(pr.blocks) || !close(jr.contribution, pr.contribution))
        mismatches.push(`${where} filter ${pr.filter_id}\n js=${JSON.stringify([jr.status, jr.vote, jr.strength, jr.reason, jr.blocks, jr.contribution])}\n py=${JSON.stringify([pr.status, pr.vote, pr.strength, pr.reason, pr.blocks, pr.contribution])}`);
    });
    if (cs.levels) for (const k of Object.keys(cs.levels)) if (!close(d.levels[k], cs.levels[k])) mismatches.push(`${where} level ${k}`);
    if (cs.sim) {
      const dir = d.decision !== "NO_TRADE" ? d.decision : d.raw_score > 0 ? "LONG" : "SHORT", lv = d.levels;
      const s = simulate(dir, lv.entry, lv.stop_loss, lv.tp1, lv.tp2, c1[i].ts, c1.slice(i + 1), exp.settings.signal_expiry_bars, { fee: exp.settings.taker_fee, slipBps: exp.settings.slippage_bps, funding: [[c1[i].ts + 3600000 * 5, 0.0001], [c1[i].ts + 3600000 * 13, -0.0002]] });
      for (const k of ["status", "exit_ts", "result_r", "bars_held"]) if (!close(s[k], cs.sim[k])) mismatches.push(`${where} sim ${k} js=${s[k]} py=${cs.sim[k]}`);
    }
  }
  console.log(`parity: ${n} evaluations, avg ${(ms / n).toFixed(2)} ms/eval, mismatches ${mismatches.length}`);
  assert.equal(mismatches.length, 0, mismatches.slice(0, 15).join("\n"));
});
