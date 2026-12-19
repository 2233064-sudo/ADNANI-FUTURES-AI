import { round } from "./pyfmt.js";
// Port of adnani/backtest/sim.py. Backtests retain bounded expiry; live tracking opts into resumable no-expiry mode.
const r4 = (x) => round(x, 4);
export function simulate(dir, entry, sl, tp1, tp2, entryTs, future, expiryBars, { fee = 0.0006, slipBps = 0, funding = [], finalize = true, disableExpiry = false, state = null } = {}) {
  const sg = dir === "LONG" ? 1 : -1, slip = slipBps / 10000;
  const fillEntry = state?.fillEntry ?? entry * (1 + sg * slip);
  const riskUnit = state?.riskUnit ?? (Math.abs(fillEntry - sl) + fillEntry * fee);
  if (riskUnit <= 0) throw new Error("invalid risk");
  let remaining = state?.remaining ?? 1, realized = state?.realized ?? 0, fees = state?.fees ?? fillEntry * fee;
  let stop = state?.stop ?? sl, tp1Done = state?.tp1Done ?? false, fundingPaid = state?.fundingPaid ?? 0;
  let pxW = state?.pxW ?? 0, lastTs = state?.lastTs ?? entryTs, barsHeld = state?.barsHeld ?? 0;
  const events = [...(state?.events || [])];
  const fund = [...funding].sort((a, b) => a[0] - b[0]);
  const close = (part, px, ts, why) => {
    const fill = px * (1 - sg * slip);
    realized += part * sg * (fill - fillEntry); fees += part * fill * fee; pxW += part * fill; remaining -= part;
    events.push({ ts, event: why, price: fill, part });
  };
  const res = (status, ts, bars) => ({ status, exit_ts: ts, exit_price: pxW, result_r: r4((realized - fees - fundingPaid) / riskUnit), bars_held: bars, events, fees, funding: fundingPaid, funding_price_basis: fund.length ? "candle_open_proxy" : "not_applicable" });
  const n = disableExpiry ? future.length : Math.min(future.length, expiryBars);
  for (let i = 0; i < n; i++) {
    const c = future[i];
    for (const [ft, rate] of fund) if (lastTs < ft && ft <= c.ts) fundingPaid += remaining * sg * rate * c.open;
    lastTs = c.ts;
    barsHeld++;
    const hitStop = sg > 0 ? c.low <= stop : c.high >= stop;
    const hitTp1 = sg > 0 ? c.high >= tp1 : c.low <= tp1;
    const hitTp2 = tp2 !== null && tp2 !== undefined && (sg > 0 ? c.high >= tp2 : c.low <= tp2);
    if (hitStop) {
      // Stop-market fills can gap through the trigger. Use the worse of stop and candle open.
      const stopFill = sg > 0 ? Math.min(stop, c.open) : Math.max(stop, c.open);
      close(remaining, stopFill, c.ts, tp1Done ? "BREAKEVEN" : "STOP");
      return res(tp1Done ? "TP1_BE" : "SL", c.ts, barsHeld);
    }
    if (!tp1Done && hitTp1) {
      if (tp2 === null || tp2 === undefined) { close(remaining, tp1, c.ts, "TP1"); return res("TP1", c.ts, barsHeld); }
      close(0.5, tp1, c.ts, "TP1"); tp1Done = true; stop = fillEntry;
      if (hitTp2) { close(remaining, tp2, c.ts, "TP2"); return res("TP1_TP2", c.ts, barsHeld); }
      continue;
    }
    if (tp1Done && hitTp2) { close(remaining, tp2, c.ts, "TP2"); return res("TP1_TP2", c.ts, barsHeld); }
  }
  if (!disableExpiry && n >= expiryBars && finalize && n > 0) {
    const c = future[expiryBars - 1];
    close(remaining, c.close, c.ts, "EXPIRY");
    return res(tp1Done ? "TP1_EXPIRED" : "EXPIRED", c.ts, n);
  }
  return {
    status: tp1Done ? "TP1_OPEN" : "OPEN", exit_ts: null, exit_price: null, result_r: null,
    bars_held: barsHeld, events, fees, funding: fundingPaid,
    funding_price_basis: fund.length ? "candle_open_proxy" : "not_applicable",
    state: { fillEntry, riskUnit, remaining, realized, fees, stop, tp1Done, fundingPaid, pxW, lastTs, barsHeld, events },
  };
}
