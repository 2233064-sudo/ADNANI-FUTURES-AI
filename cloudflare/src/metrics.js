// Port of adnani/backtest/metrics.py - performance metrics from trade results in R.
import { round, fstr, g } from "./pyfmt.js";
const sum = (a) => a.reduce((x, y) => x + y, 0);
// Below this many resolved trades no statistic is treated as evidence of an edge.
export const MIN_SAMPLE_TRADES = 30;
export function metrics(trades, equity = 10000, riskPct = 1, barsPerYear = null, spanBars = null) {
  const res = trades.filter((t) => t.result_r !== null && t.result_r !== undefined).map((t) => t.result_r);
  const n = res.length, wins = res.filter((r) => r > 0), losses = res.filter((r) => r <= 0);
  const gw = sum(wins), gl = -sum(losses);
  let eq = 0, peak = 0, mdd = 0;
  for (const r of res) { eq += r; peak = Math.max(peak, eq); mdd = Math.max(mdd, peak - eq); }
  const mean = n ? sum(res) / n : 0;
  const sd = n > 1 ? Math.sqrt(sum(res.map((r) => (r - mean) ** 2)) / (n - 1)) : 0;
  let sharpe = null;
  if (sd > 0 && n > 1) { const pt = mean / sd; sharpe = barsPerYear && spanBars ? pt * Math.sqrt((n / spanBars) * barsPerYear) : pt * Math.sqrt(n); }
  // Sortino: downside deviation against a 0R target over all trades; annualised like Sharpe.
  const dd = n > 1 ? Math.sqrt(sum(res.map((r) => Math.min(r, 0) ** 2)) / n) : 0;
  let sortino = null;
  if (dd > 0) sortino = (mean / dd) * (barsPerYear && spanBars ? Math.sqrt((n / spanBars) * barsPerYear) : Math.sqrt(n));
  let streak = 0, maxStreak = 0;
  for (const r of res) { streak = r <= 0 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak); }
  const riskAmt = (equity * riskPct) / 100;
  const side = (name) => {
    const rs = trades.filter((t) => t.direction === name && t.result_r !== null && t.result_r !== undefined).map((t) => t.result_r);
    const w = rs.filter((r) => r > 0);
    return { trades: rs.length, win_rate: rs.length ? w.length / rs.length : null, net_r: round(sum(rs), 3), expectancy_r: rs.length ? round(sum(rs) / rs.length, 4) : null };
  };
  return {
    total_trades: n, winning_trades: wins.length, losing_trades: losses.length,
    win_rate: n ? round(wins.length / n, 4) : null,
    profit_factor: gl > 0 ? round(gw / gl, 3) : null,
    net_r: round(sum(res), 3), net_profit_usdt: round(sum(res) * riskAmt, 2),
    max_drawdown_r: round(mdd, 3), max_drawdown_usdt: round(mdd * riskAmt, 2),
    expectancy_r: n ? round(mean, 4) : null,
    avg_win_r: wins.length ? round(gw / wins.length, 4) : null,
    avg_loss_r: losses.length ? round(-gl / losses.length, 4) : null,
    sharpe: sharpe !== null ? round(sharpe, 3) : null,
    recovery_factor: mdd > 0 ? round(sum(res) / mdd, 3) : null,
    sortino: sortino !== null ? round(sortino, 3) : null,
    max_consecutive_losses: maxStreak,
    sample_status: n >= MIN_SAMPLE_TRADES ? "OK" : "INSUFFICIENT_TRADES",
    min_sample_trades: MIN_SAMPLE_TRADES,
    long: side("LONG"), short: side("SHORT"),
    assumption: `fixed fractional risk ${fstr(riskPct)}% of ${g(equity)} USDT per trade, non-compounded`,
  };
}
