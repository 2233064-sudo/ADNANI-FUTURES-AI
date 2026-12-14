"""Quantitative/mathematical market measures (pure Python)."""
from __future__ import annotations

import math

from ..exchange.kucoin import Candle
from ..indicators import stdev
from .structure import Swing


def log_returns(closes: list[float]) -> list[float]:
    return [math.log(closes[i] / closes[i - 1]) for i in range(1, len(closes)) if closes[i - 1] > 0 and closes[i] > 0]


def efficiency_ratio(closes: list[float], period: int = 20) -> float | None:
    """Kaufman efficiency ratio: 1 = perfectly efficient trend, 0 = noise."""
    if len(closes) <= period:
        return None
    w = closes[-period - 1:]
    path = sum(abs(w[i] - w[i - 1]) for i in range(1, len(w)))
    return 0.0 if path == 0 else abs(w[-1] - w[0]) / path


def percentile_rank(values: list[float], x: float) -> float:
    if not values:
        return 0.5
    return sum(1 for v in values if v <= x) / len(values)


def volatility_regime(atr_series: list, lookback: int = 200) -> dict | None:
    vals = [v for v in atr_series[-lookback:] if v is not None]
    if len(vals) < 30:
        return None
    cur = vals[-1]
    pr = percentile_rank(vals, cur)
    regime = "low" if pr < 0.2 else ("high" if pr > 0.85 else "normal")
    return {"atr": cur, "percentile": pr, "regime": regime}


def momentum_z(closes: list[float], period: int = 10, vol_window: int = 100) -> float | None:
    """Period return divided by sqrt(period)*stdev(1-bar log returns)."""
    rets = log_returns(closes[-(vol_window + 1):])
    if len(rets) < max(30, period) or closes[-period - 1] <= 0:
        return None
    sd = stdev(rets)
    if sd == 0:
        return 0.0
    return math.log(closes[-1] / closes[-period - 1]) / (sd * math.sqrt(period))


def displacement_z(candles: list[Candle], window: int = 100) -> float | None:
    """Z-score of the last candle's body relative to recent bodies (statistical displacement)."""
    if len(candles) < window + 1:
        return None
    bodies = [c.close - c.open for c in candles[-window - 1:-1]]
    sd = stdev(bodies)
    if sd == 0:
        return 0.0
    mean = sum(bodies) / len(bodies)
    return (candles[-1].close - candles[-1].open - mean) / sd


def range_expansion(candles: list[Candle], window: int = 20) -> float | None:
    if len(candles) < window + 1:
        return None
    avg = sum(c.high - c.low for c in candles[-window - 1:-1]) / window
    return None if avg == 0 else (candles[-1].high - candles[-1].low) / avg


def hurst_rs(closes: list[float], min_chunk: int = 8) -> float | None:
    """Hurst exponent via rescaled range. >0.5 trending, <0.5 mean-reverting."""
    rets = log_returns(closes)
    n = len(rets)
    if n < min_chunk * 8:
        return None
    xs, ys = [], []
    size = min_chunk
    while size <= n // 2:
        rs_vals = []
        for start in range(0, n - size + 1, size):
            chunk = rets[start:start + size]
            m = sum(chunk) / size
            cum, mn, mx = 0.0, 0.0, 0.0
            for r in chunk:
                cum += r - m
                mn, mx = min(mn, cum), max(mx, cum)
            sd = stdev(chunk)
            if sd > 0:
                rs_vals.append((mx - mn) / sd)
        if rs_vals:
            xs.append(math.log(size))
            ys.append(math.log(sum(rs_vals) / len(rs_vals)))
        size *= 2
    if len(xs) < 3:
        return None
    mx_, my_ = sum(xs) / len(xs), sum(ys) / len(ys)
    den = sum((x - mx_) ** 2 for x in xs)
    return None if den == 0 else sum((x - mx_) * (y - my_) for x, y in zip(xs, ys)) / den


def return_distribution(closes: list[float], window: int = 200) -> dict | None:
    r = log_returns(closes[-(window + 1):])
    if len(r) < 30:
        return None
    n, m = len(r), sum(r) / len(r)
    sd = stdev(r)
    if sd == 0:
        return {"mean": m, "stdev": 0.0, "skew": 0.0, "kurtosis": 0.0}
    skew = sum(((x - m) / sd) ** 3 for x in r) / n
    kurt = sum(((x - m) / sd) ** 4 for x in r) / n - 3
    return {"mean": m, "stdev": sd, "skew": skew, "kurtosis": kurt}


def pivot_geometry(swings: list[Swing]) -> dict | None:
    """Slope (per bar) of the last two swing highs and lows: channel shape."""
    hs = [s for s in swings if s.kind == "H"][-2:]
    ls = [s for s in swings if s.kind == "L"][-2:]
    if len(hs) < 2 or len(ls) < 2:
        return None
    sh = (hs[1].price - hs[0].price) / max(1, hs[1].idx - hs[0].idx)
    sl = (ls[1].price - ls[0].price) / max(1, ls[1].idx - ls[0].idx)
    if sh > 0 and sl > 0:
        shape = "ascending"
    elif sh < 0 and sl < 0:
        shape = "descending"
    elif sh < 0 < sl:
        shape = "contracting"
    else:
        shape = "expanding"
    return {"high_slope": sh, "low_slope": sl, "shape": shape}
