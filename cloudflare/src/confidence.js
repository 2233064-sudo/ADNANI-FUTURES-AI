// Port of adnani/engine/confidence.py - empirical confidence ONLY from recorded validation results.
import { pct, fixed } from "./pyfmt.js";
export const MIN_SAMPLE = 30;
export function wilsonLower(p, n, z = 1.96) {
  if (n === 0) return 0;
  const den = 1 + (z * z) / n, centre = p + (z * z) / (2 * n);
  const adj = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return Math.max(0, (centre - adj) / den);
}
const stats = (res) => { const n = res.length, w = res.filter((r) => r > 0).length; return { n, win_rate: n ? w / n : null, expectancy_r: n ? res.reduce((a, b) => a + b, 0) / n : null }; };
/** sources: [[name, results[]], ...] best first */
export function confidenceFrom(sources) {
  for (const [name, res] of sources) {
    if (res.length >= MIN_SAMPLE) {
      const st = stats(res);
      st.win_rate_lower95 = wilsonLower(st.win_rate, st.n);
      return { ...st, source: name, validated: true, label: `${pct(st.win_rate)} win / ${st.expectancy_r >= 0 ? "+" : ""}${fixed(st.expectancy_r, 2)}R exp. (n=${st.n}, ${name})` };
    }
  }
  const best = sources.reduce((b, x) => (x[1].length > b[1].length ? x : b), ["none", []]);
  return { validated: false, source: best[0], n: best[1].length, win_rate: null, expectancy_r: null, label: `Not validated (n=${best[1].length} < ${MIN_SAMPLE})` };
}
export async function confidence(db, symbol, tf, direction, quality) {
  const fw = (await db.prepare("SELECT result_r FROM af_signals WHERE symbol=? AND timeframe=? AND result_r IS NOT NULL").bind(symbol, tf).all()).results.map((r) => r.result_r);
  const sources = [["forward", fw]];
  for (const kind of ["walkforward", "backtest"]) {
    const row = await db.prepare("SELECT trades FROM af_backtest_runs WHERE symbol=? AND timeframe=? AND kind=? ORDER BY id DESC LIMIT 1").bind(symbol, tf, kind).first();
    if (!row) continue;
    let trades = JSON.parse(row.trades || "[]");
    if (kind === "walkforward") trades = trades.filter((t) => t.oos);
    sources.push([`${kind}:${direction}:${quality}`, trades.filter((t) => t.result_r !== null && t.direction === direction && t.quality === quality).map((t) => t.result_r)]);
    sources.push([kind, trades.filter((t) => t.result_r !== null).map((t) => t.result_r)]);
  }
  return confidenceFrom(sources);
}
