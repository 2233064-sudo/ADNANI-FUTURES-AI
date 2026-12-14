"""Pure-Python technical indicators (dependency-free reference implementation).

All functions return lists aligned with the input; values that are not yet
defined (warm-up period) are None. Nothing here ever looks forward.
"""
from __future__ import annotations

from typing import Sequence

Num = float | None


def sma(values: Sequence[float], period: int) -> list[Num]:
    out: list[Num] = [None] * len(values)
    if period <= 0:
        raise ValueError("period must be > 0")
    s = 0.0
    for i, v in enumerate(values):
        s += v
        if i >= period:
            s -= values[i - period]
        if i >= period - 1:
            out[i] = s / period
    return out


def ema(values: Sequence[float], period: int) -> list[Num]:
    if period <= 0:
        raise ValueError("period must be > 0")
    out: list[Num] = [None] * len(values)
    if len(values) < period:
        return out
    k = 2 / (period + 1)
    prev = sum(values[:period]) / period
    out[period - 1] = prev
    for i in range(period, len(values)):
        prev = values[i] * k + prev * (1 - k)
        out[i] = prev
    return out


def _wilder(values: Sequence[float], period: int, start: int) -> list[Num]:
    out: list[Num] = [None] * len(values)
    if len(values) - start < period:
        return out
    prev = sum(values[start:start + period]) / period
    out[start + period - 1] = prev
    for i in range(start + period, len(values)):
        prev = (prev * (period - 1) + values[i]) / period
        out[i] = prev
    return out


def rsi(closes: Sequence[float], period: int = 14) -> list[Num]:
    n = len(closes)
    out: list[Num] = [None] * n
    if n <= period:
        return out
    gains = [0.0] + [max(closes[i] - closes[i - 1], 0.0) for i in range(1, n)]
    losses = [0.0] + [max(closes[i - 1] - closes[i], 0.0) for i in range(1, n)]
    ag, al = _wilder(gains, period, 1), _wilder(losses, period, 1)
    for i in range(n):
        if ag[i] is None or al[i] is None:
            continue
        if al[i] == 0:
            out[i] = 100.0 if ag[i] > 0 else 50.0
        else:
            out[i] = 100 - 100 / (1 + ag[i] / al[i])
    return out


def true_range(highs, lows, closes) -> list[float]:
    tr = [highs[0] - lows[0]] if highs else []
    for i in range(1, len(highs)):
        tr.append(max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1])))
    return tr


def atr(highs, lows, closes, period: int = 14) -> list[Num]:
    return _wilder(true_range(highs, lows, closes), period, 0)


def macd(closes: Sequence[float], fast: int = 12, slow: int = 26, signal: int = 9):
    ef, es = ema(closes, fast), ema(closes, slow)
    line: list[Num] = [None if a is None or b is None else a - b for a, b in zip(ef, es)]
    first = next((i for i, v in enumerate(line) if v is not None), None)
    sig: list[Num] = [None] * len(closes)
    if first is not None:
        part = ema([v for v in line[first:]], signal)  # type: ignore[arg-type]
        sig[first:] = part
    hist: list[Num] = [None if a is None or b is None else a - b for a, b in zip(line, sig)]
    return line, sig, hist


def stochastic(highs, lows, closes, k_period: int = 14, d_period: int = 3, smooth: int = 3):
    n = len(closes)
    raw: list[Num] = [None] * n
    for i in range(k_period - 1, n):
        hh, ll = max(highs[i - k_period + 1:i + 1]), min(lows[i - k_period + 1:i + 1])
        raw[i] = 50.0 if hh == ll else (closes[i] - ll) / (hh - ll) * 100
    k = _sma_opt(raw, smooth)
    d = _sma_opt(k, d_period)
    return k, d


def _sma_opt(values: list[Num], period: int) -> list[Num]:
    out: list[Num] = [None] * len(values)
    for i in range(len(values)):
        win = values[max(0, i - period + 1):i + 1]
        if len(win) == period and all(v is not None for v in win):
            out[i] = sum(win) / period  # type: ignore[arg-type]
    return out


def stdev(values: Sequence[float]) -> float:
    n = len(values)
    if n < 2:
        return 0.0
    m = sum(values) / n
    return (sum((v - m) ** 2 for v in values) / (n - 1)) ** 0.5


def last(values: list[Num], back: int = 0) -> Num:
    idx = len(values) - 1 - back
    return values[idx] if 0 <= idx < len(values) else None
