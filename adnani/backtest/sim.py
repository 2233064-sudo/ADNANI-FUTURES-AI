"""Trade outcome simulation shared by the backtester and the live signal tracker.

Exit model (identical in backtest and forward test):
  * 50% closed at TP1, stop moved to break-even, remaining 50% targets TP2
  * if a candle touches both stop and target, the STOP is assumed first (conservative)
  * unresolved trades are closed at the close of the expiry bar
Costs: taker fee + slippage on every fill, funding applied every 8h held.
Results are expressed in R (multiples of initial risk incl. entry costs).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from ..exchange.kucoin import Candle

FUNDING_INTERVAL_MS = 8 * 3_600_000


@dataclass
class SimResult:
    status: str                 # SL, TP1_BE, TP1_TP2, TP2, EXPIRED, OPEN, TP1_OPEN
    exit_ts: int | None
    exit_price: float | None    # volume-weighted average exit
    result_r: float | None
    bars_held: int
    events: list[dict] = field(default_factory=list)
    fees: float = 0.0
    funding: float = 0.0
    funding_price_basis: str = "not_applicable"  # "candle_open_proxy" when funding history was supplied


def simulate(direction: str, entry: float, sl: float, tp1: float, tp2: float | None, entry_ts: int,
             future: list[Candle], expiry_bars: int, taker_fee: float = 0.0006, slippage_bps: float = 0.0,
             funding: list[tuple[int, float]] | None = None, finalize: bool = True) -> SimResult:
    """`future` = candles strictly after the entry. Entry is assumed at `entry` (+slippage)."""
    sgn = 1 if direction == "LONG" else -1
    slip = slippage_bps / 10_000
    fill_entry = entry * (1 + sgn * slip)
    risk_unit = abs(fill_entry - sl) + fill_entry * taker_fee
    if risk_unit <= 0:
        raise ValueError("invalid risk")
    remaining, realized, fees = 1.0, 0.0, fill_entry * taker_fee
    stop = sl
    tp1_done = False
    events: list[dict] = []
    funding_paid = 0.0
    fund_iter = sorted(funding or [])
    basis = "candle_open_proxy" if fund_iter else "not_applicable"
    exit_px_weighted = 0.0
    last_ts = entry_ts

    def close(part: float, px: float, ts: int, why: str):
        nonlocal remaining, realized, fees, exit_px_weighted
        fill = px * (1 - sgn * slip)
        realized += part * sgn * (fill - fill_entry)
        fees += part * fill * taker_fee
        exit_px_weighted += part * fill
        remaining -= part
        events.append({"ts": ts, "event": why, "price": fill, "part": part})

    for i, c in enumerate(future[:expiry_bars]):
        # funding settlements that happen inside this candle while position open
        for ft, rate in fund_iter:
            if last_ts < ft <= c.ts:
                funding_paid += remaining * sgn * rate * c.open  # longs pay positive funding
        last_ts = c.ts
        hit_stop = (c.low <= stop) if sgn > 0 else (c.high >= stop)
        hit_tp1 = (c.high >= tp1) if sgn > 0 else (c.low <= tp1)
        hit_tp2 = tp2 is not None and ((c.high >= tp2) if sgn > 0 else (c.low <= tp2))
        if hit_stop:
            # A stop-market order can gap through its trigger. Fill at the worse of
            # the stop and candle open; never assume the stop price after a gap.
            stop_fill = min(stop, c.open) if sgn > 0 else max(stop, c.open)
            close(remaining, stop_fill, c.ts, "STOP" if not tp1_done else "BREAKEVEN")
            status = "SL" if not tp1_done else "TP1_BE"
            return _res(status, c.ts, exit_px_weighted, realized, fees, funding_paid, risk_unit, i + 1, events, basis)
        if not tp1_done and hit_tp1:
            if tp2 is None:
                close(remaining, tp1, c.ts, "TP1")
                return _res("TP1", c.ts, exit_px_weighted, realized, fees, funding_paid, risk_unit, i + 1, events, basis)
            close(0.5, tp1, c.ts, "TP1")
            tp1_done, stop = True, fill_entry
            if hit_tp2:
                close(remaining, tp2, c.ts, "TP2")
                return _res("TP1_TP2", c.ts, exit_px_weighted, realized, fees, funding_paid, risk_unit, i + 1, events, basis)
            continue
        if tp1_done and hit_tp2:
            close(remaining, tp2, c.ts, "TP2")
            return _res("TP1_TP2", c.ts, exit_px_weighted, realized, fees, funding_paid, risk_unit, i + 1, events, basis)
    held = min(len(future), expiry_bars)
    if held >= expiry_bars and finalize and held > 0:
        c = future[expiry_bars - 1]
        close(remaining, c.close, c.ts, "EXPIRY")
        return _res("EXPIRED" if not tp1_done else "TP1_EXPIRED", c.ts, exit_px_weighted, realized, fees, funding_paid, risk_unit, held, events, basis)
    return SimResult("TP1_OPEN" if tp1_done else "OPEN", None, None, None, held, events, fees, funding_paid, basis)


def _res(status, ts, px_w, realized, fees, funding_paid, risk_unit, bars, events, basis="not_applicable") -> SimResult:
    pnl = realized - fees - funding_paid
    return SimResult(status, ts, px_w, round(pnl / risk_unit, 4), bars, events, fees, funding_paid, basis)
