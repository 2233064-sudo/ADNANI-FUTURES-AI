"""Experimental, non-production market-regime diagnostics.

These helpers are deliberately not wired into the live signal engine. They
operate only on the closed candles supplied by MarketContext/backtest callers.
ADX measures trend strength, not direction; Bollinger width measures volatility
expansion/contraction, not direction.
"""
from __future__ import annotations

import math
from typing import Sequence

from .. import indicators as ind


def _wilder(values: Sequence[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        raise ValueError("period must be > 0")
    if len(values) < period:
        return out
    prev = sum(values[:period]) / period
    out[period - 1] = prev
    for i in range(period, len(values)):
        prev = (prev * (period - 1) + values[i]) / period
        out[i] = prev
    return out


def adx(highs: Sequence[float], lows: Sequence[float], closes: Sequence[float],
        period: int = 14) -> tuple[list[float | None], list[float | None], list[float | None]]:
    """Return (+DI, -DI, ADX), aligned to candles, using Wilder smoothing."""
    if period <= 0:
        raise ValueError("period must be > 0")
    if not (len(highs) == len(lows) == len(closes)):
        raise ValueError("highs, lows and closes must have equal lengths")
    n = len(closes)
    if n == 0:
        return [], [], []
    tr = ind.true_range(highs, lows, closes)
    plus_dm = [0.0] * n
    minus_dm = [0.0] * n
    for i in range(1, n):
        up = highs[i] - highs[i - 1]
        down = lows[i - 1] - lows[i]
        plus_dm[i] = up if up > down and up > 0 else 0.0
        minus_dm[i] = down if down > up and down > 0 else 0.0

    atr_s = _wilder(tr, period)
    plus_s = _wilder(plus_dm, period)
    minus_s = _wilder(minus_dm, period)
    plus_di: list[float | None] = [None] * n
    minus_di: list[float | None] = [None] * n
    dx: list[float | None] = [None] * n
    for i in range(n):
        if atr_s[i] is None or atr_s[i] <= 0:
            continue
        plus_di[i] = 100.0 * (plus_s[i] or 0.0) / atr_s[i]
        minus_di[i] = 100.0 * (minus_s[i] or 0.0) / atr_s[i]
        total = plus_di[i] + minus_di[i]
        dx[i] = 100.0 * abs(plus_di[i] - minus_di[i]) / total if total > 0 else 0.0

    out: list[float | None] = [None] * n
    first = next((i for i, value in enumerate(dx) if value is not None), None)
    if first is None or n - first < period:
        return plus_di, minus_di, out
    seed_index = first + period - 1
    prev = sum(value for value in dx[first:seed_index + 1] if value is not None) / period
    out[seed_index] = prev
    for i in range(seed_index + 1, n):
        value = dx[i]
        if value is not None:
            prev = (prev * (period - 1) + value) / period
            out[i] = prev
    return plus_di, minus_di, out


def bollinger_width(closes: Sequence[float], period: int = 20,
                    deviations: float = 2.0) -> list[float | None]:
    """Return normalized Bollinger width (upper-lower)/middle, as a ratio."""
    if period <= 1:
        raise ValueError("period must be > 1")
    if not math.isfinite(deviations) or deviations <= 0:
        raise ValueError("deviations must be finite and > 0")
    out: list[float | None] = [None] * len(closes)
    for i in range(period - 1, len(closes)):
        window = closes[i - period + 1:i + 1]
        middle = sum(window) / period
        if not math.isfinite(middle) or middle <= 0:
            continue
        variance = sum((value - middle) ** 2 for value in window) / period
        sigma = math.sqrt(max(0.0, variance))
        out[i] = (2.0 * deviations * sigma) / middle
    return out


def rsi_slope(closes: Sequence[float], period: int = 14,
              lookback: int = 1) -> list[float | None]:
    """Return RSI-point change over lookback closed candles, aligned to input."""
    if lookback <= 0:
        raise ValueError("lookback must be > 0")
    values = ind.rsi(closes, period)
    out: list[float | None] = [None] * len(values)
    for i in range(lookback, len(values)):
        current, previous = values[i], values[i - lookback]
        if current is not None and previous is not None:
            out[i] = current - previous
    return out


def classify_regime(adx_value: float | None, range_below: float = 20.0,
                    trend_above: float = 25.0) -> str:
    """Classify strength only; the 20-25 band is intentionally transitional."""
    if not (math.isfinite(range_below) and math.isfinite(trend_above)) or range_below >= trend_above:
        raise ValueError("range_below must be finite and less than trend_above")
    if adx_value is None or not math.isfinite(adx_value):
        return "unknown"
    if adx_value < range_below:
        return "range"
    if adx_value > trend_above:
        return "trend"
    return "transition"
