"""Risk management (research mode, hypothetical capital).

Hard rules:
  * risk per trade can never exceed 1% of hypothetical equity
  * no signal without a valid stop loss on the correct side of entry
  * costs (fees, slippage, funding) are included in RR and sizing
This module never sends orders.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass

from .exchange.kucoin import Candle

MAX_RISK_PCT = 1.0


class RiskError(ValueError):
    pass


@dataclass
class Levels:
    entry: float
    stop_loss: float
    tp1: float
    tp2: float
    risk_per_unit: float
    sl_atr: float


def structural_levels(direction: str, entry: float, candles: list[Candle], atr: float, s: dict) -> Levels:
    if atr is None or atr <= 0:
        raise RiskError("ATR unavailable - cannot place a stop")
    look = candles[-s["sl_lookback"]:]
    if direction == "LONG":
        sl = min(c.low for c in look) - s["sl_buffer_atr"] * atr
        sl = min(sl, entry - s["sl_min_atr"] * atr)
    elif direction == "SHORT":
        sl = max(c.high for c in look) + s["sl_buffer_atr"] * atr
        sl = max(sl, entry + s["sl_min_atr"] * atr)
    else:
        raise RiskError(f"bad direction {direction}")
    dist = abs(entry - sl)
    if dist / atr > s["sl_max_atr"]:
        raise RiskError(f"structural stop {dist / atr:.2f} ATR away exceeds max {s['sl_max_atr']} ATR")
    sgn = 1 if direction == "LONG" else -1
    tp1 = entry + sgn * s["rr_tp1"] * dist
    tp2 = entry + sgn * s["rr_tp2"] * dist
    validate_levels(direction, entry, sl, tp1)
    return Levels(entry, sl, tp1, tp2, dist, dist / atr)


def validate_levels(direction: str, entry: float, sl: float, tp: float) -> None:
    for v in (entry, sl, tp):
        if not (isinstance(v, (int, float)) and math.isfinite(v) and v > 0):
            raise RiskError("non-positive or non-finite level")
    if direction == "LONG" and not (sl < entry < tp):
        raise RiskError("LONG requires stop < entry < target")
    if direction == "SHORT" and not (tp < entry < sl):
        raise RiskError("SHORT requires target < entry < stop")


def round_trip_cost(entry: float, exit_: float, taker_fee: float, slippage_bps: float) -> float:
    """Cost per unit of base asset for entering and exiting (fees + slippage)."""
    slip = slippage_bps / 10_000
    return (entry + exit_) * (taker_fee + slip)


def net_rr(direction: str, entry: float, sl: float, tp: float, taker_fee: float, slippage_bps: float,
           funding_cost_per_unit: float = 0.0) -> float:
    gross_reward = abs(tp - entry)
    gross_risk = abs(entry - sl)
    if direction not in ("LONG", "SHORT"):
        raise RiskError(f"bad direction {direction}")
    # Positive funding means longs pay and shorts receive; negative funding reverses it.
    signed_funding_cost = funding_cost_per_unit if direction == "LONG" else -funding_cost_per_unit
    reward = gross_reward - round_trip_cost(entry, tp, taker_fee, slippage_bps) - signed_funding_cost
    risk = gross_risk + round_trip_cost(entry, sl, taker_fee, slippage_bps) + signed_funding_cost
    return reward / risk if risk > 0 else 0.0


@dataclass
class PositionPlan:
    equity: float
    risk_pct: float
    risk_amount: float
    qty_base: float          # base asset units
    lots: int                # KuCoin contracts (qty = lots * multiplier)
    notional: float
    leverage_needed: float
    est_fees: float
    est_slippage: float
    est_funding: float
    actual_risk: float       # loss at stop incl. costs with rounded lots
    capped_by_leverage: bool

    def to_dict(self):
        return asdict(self)


def position_size(entry: float, sl: float, equity: float, risk_pct: float, taker_fee: float, slippage_bps: float,
                  multiplier: float = 1.0, lot_size: int = 1, max_leverage: float = 10.0,
                  funding_rate: float = 0.0, holding_hours: float = 0.0) -> PositionPlan:
    if risk_pct <= 0 or risk_pct > MAX_RISK_PCT:
        raise RiskError(f"risk_pct must be in (0, {MAX_RISK_PCT}] - got {risk_pct}")
    if equity <= 0:
        raise RiskError("equity must be positive")
    if multiplier <= 0:
        raise RiskError("contract multiplier must be positive")
    risk_amount = equity * risk_pct / 100
    funding_per_unit = abs(funding_rate) * entry * (holding_hours / 8.0)
    loss_per_unit = abs(entry - sl) + round_trip_cost(entry, sl, taker_fee, slippage_bps) + funding_per_unit
    if loss_per_unit <= 0:
        raise RiskError("zero stop distance")
    qty = risk_amount / loss_per_unit
    capped = False
    max_qty = equity * max_leverage / entry
    if qty > max_qty:
        qty, capped = max_qty, True
    lots = int(math.floor(qty / multiplier / lot_size)) * lot_size
    qty_r = lots * multiplier
    notional = qty_r * entry
    fees = (entry + sl) * qty_r * taker_fee
    slip = (entry + sl) * qty_r * slippage_bps / 10_000
    fund = funding_per_unit * qty_r
    actual = abs(entry - sl) * qty_r + fees + slip + fund
    return PositionPlan(equity, risk_pct, risk_amount, qty_r, lots, notional, notional / equity, fees, slip, fund,
                        actual, capped)


@dataclass
class PortfolioState:
    active: int
    today_r: float
    drawdown_r: float
    peak_r: float
    equity_r: float


def portfolio_state(active_count: int, closed_results: list[tuple[str, float]], today: str) -> PortfolioState:
    """closed_results: list of (closed_at ISO, result_r) in chronological order."""
    eq = peak = dd = 0.0
    today_r = 0.0
    for closed_at, r in closed_results:
        eq += r
        peak = max(peak, eq)
        dd = max(dd, peak - eq)
        if (closed_at or "").startswith(today):
            today_r += r
    return PortfolioState(active_count, today_r, peak - eq, peak, eq)


def portfolio_gate(state: PortfolioState, s: dict) -> str | None:
    """Returns rejection reason or None."""
    if state.active >= s["max_concurrent"]:
        return f"max concurrent signals reached ({state.active}/{s['max_concurrent']})"
    if state.today_r <= -abs(s["max_daily_loss_r"]):
        return f"max daily loss reached ({state.today_r:.2f}R)"
    if state.drawdown_r >= s["max_drawdown_r"]:
        return f"drawdown limit reached ({state.drawdown_r:.2f}R)"
    return None
