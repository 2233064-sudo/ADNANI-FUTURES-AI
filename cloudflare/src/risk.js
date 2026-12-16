import { fixed, fstr } from "./pyfmt.js";
// Port of adnani/risk.py. Research mode only - never sends orders.
export const MAX_RISK_PCT = 1.0;
export class RiskError extends Error {}

export function validateLevels(dir, entry, sl, tp) {
  for (const v of [entry, sl, tp]) if (!(typeof v === "number" && Number.isFinite(v) && v > 0)) throw new RiskError("non-positive or non-finite level");
  if (dir === "LONG" && !(sl < entry && entry < tp)) throw new RiskError("LONG requires stop < entry < target");
  if (dir === "SHORT" && !(tp < entry && entry < sl)) throw new RiskError("SHORT requires target < entry < stop");
}

export function structuralLevels(dir, entry, candles, atr, s) {
  if (atr === null || atr === undefined || atr <= 0) throw new RiskError("ATR unavailable - cannot place a stop");
  const look = candles.slice(-s.sl_lookback);
  let sl;
  if (dir === "LONG") { sl = Math.min(...look.map((c) => c.low)) - s.sl_buffer_atr * atr; sl = Math.min(sl, entry - s.sl_min_atr * atr); }
  else if (dir === "SHORT") { sl = Math.max(...look.map((c) => c.high)) + s.sl_buffer_atr * atr; sl = Math.max(sl, entry + s.sl_min_atr * atr); }
  else throw new RiskError(`bad direction ${dir}`);
  const dist = Math.abs(entry - sl);
  if (dist / atr > s.sl_max_atr) throw new RiskError(`structural stop ${fixed(dist / atr, 2)} ATR away exceeds max ${fstr(s.sl_max_atr)} ATR`);
  const sg = dir === "LONG" ? 1 : -1;
  const tp1 = entry + sg * s.rr_tp1 * dist, tp2 = entry + sg * s.rr_tp2 * dist;
  validateLevels(dir, entry, sl, tp1);
  return { entry, stop_loss: sl, tp1, tp2, risk_per_unit: dist, sl_atr: dist / atr };
}

export const roundTripCost = (entry, exit, fee, slipBps) => (entry + exit) * (fee + slipBps / 10000);
export function netRr(dir, entry, sl, tp, fee, slipBps, fundingPerUnit = 0) {
  if (dir !== "LONG" && dir !== "SHORT") throw new RiskError(`bad direction ${dir}`);
  // Positive funding means longs pay and shorts receive; negative funding reverses it.
  const signedFundingCost = dir === "LONG" ? fundingPerUnit : -fundingPerUnit;
  const reward = Math.abs(tp - entry) - roundTripCost(entry, tp, fee, slipBps) - signedFundingCost;
  const risk = Math.abs(entry - sl) + roundTripCost(entry, sl, fee, slipBps) + signedFundingCost;
  return risk > 0 ? reward / risk : 0;
}

export function positionSize(entry, sl, equity, riskPct, fee, slipBps, { multiplier = 1, lotSize = 1, maxLeverage = 10, fundingRate = 0, holdingHours = 0 } = {}) {
  if (riskPct <= 0 || riskPct > MAX_RISK_PCT) throw new RiskError(`risk_pct must be in (0, ${fstr(MAX_RISK_PCT)}] - got ${fstr(riskPct)}`);
  if (equity <= 0) throw new RiskError("equity must be positive");
  if (multiplier <= 0) throw new RiskError("contract multiplier must be positive");
  const riskAmount = (equity * riskPct) / 100;
  const fpu = Math.abs(fundingRate) * entry * (holdingHours / 8);
  const lpu = Math.abs(entry - sl) + roundTripCost(entry, sl, fee, slipBps) + fpu;
  if (lpu <= 0) throw new RiskError("zero stop distance");
  let qty = riskAmount / lpu, capped = false;
  const maxQty = (equity * maxLeverage) / entry;
  if (qty > maxQty) { qty = maxQty; capped = true; }
  const lots = Math.floor(qty / multiplier / lotSize) * lotSize;
  const q = lots * multiplier, notional = q * entry;
  const fees = (entry + sl) * q * fee, slip = ((entry + sl) * q * slipBps) / 10000, fund = fpu * q;
  return { equity, risk_pct: riskPct, risk_amount: riskAmount, qty_base: q, lots, notional, leverage_needed: notional / equity, est_fees: fees, est_slippage: slip, est_funding: fund, actual_risk: Math.abs(entry - sl) * q + fees + slip + fund, capped_by_leverage: capped };
}

export function portfolioState(active, closed, today) {
  // Several symbols can close on the same candle. Their relative order is unknowable,
  // so aggregate same-timestamp outcomes before computing equity, drawdown, or streaks.
  const byClose = new Map();
  for (const [at, r] of closed) {
    if (!at || !Number.isFinite(Number(r))) continue;
    byClose.set(at, (byClose.get(at) || 0) + Number(r));
  }
  const groups = [...byClose.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  let eq = 0, peak = 0, todayR = 0;
  for (const [at, r] of groups) {
    eq += r;
    peak = Math.max(peak, eq);
    if (at.startsWith(today)) todayR += r;
  }
  let lossStreak = 0;
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i][1] < 0) lossStreak++;
    else break;
  }
  const lastClosed = groups.length ? groups[groups.length - 1][0] : null;
  return { active, today_r: todayR, drawdown_r: peak - eq, peak_r: peak, equity_r: eq, loss_streak: lossStreak, last_closed_at: lastClosed };
}
/**
 * Portfolio-level issuance gate. `candidate` is optional so existing callers keep the old behaviour.
 * Crypto USDT-M pairs are highly correlated, so counting positions alone understates one macro bet;
 * the same-direction cap and losing-streak cooldown come from the portfolio/exposure and
 * drawdown-circuit-breaker playbooks.
 */
export function portfolioGate(st, s, candidate = null, nowMs = Date.now()) {
  if (st.active >= s.max_concurrent) return `max concurrent signals reached (${st.active}/${s.max_concurrent})`;
  if (st.today_r <= -Math.abs(s.max_daily_loss_r)) return `max daily loss reached (${fixed(st.today_r, 2)}R)`;
  if (st.drawdown_r >= s.max_drawdown_r) return `drawdown limit reached (${fixed(st.drawdown_r, 2)}R)`;
  if (candidate && s.max_same_direction > 0) {
    const same = candidate.direction === "LONG" ? Number(st.active_long || 0) : Number(st.active_short || 0);
    if (same >= s.max_same_direction) return `same-direction exposure cap reached (${candidate.direction} ${same}/${s.max_same_direction})`;
  }
  if (candidate && s.max_consecutive_losses > 0 && st.loss_streak >= s.max_consecutive_losses) {
    const ageH = st.last_closed_at ? (nowMs - Date.parse(st.last_closed_at)) / 3600000 : Infinity;
    if (ageH < s.loss_streak_cooldown_hours) return `loss-streak cooldown: ${st.loss_streak} consecutive losses, ${fixed(ageH, 1)}h of ${fstr(s.loss_streak_cooldown_hours)}h elapsed`;
  }
  return null;
}
