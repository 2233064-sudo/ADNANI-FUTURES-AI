"""Price action: strong candles, reversal patterns, S/R levels, breakouts,
false breakouts, supply/demand zones."""
from __future__ import annotations

from ..exchange.kucoin import Candle
from .structure import Swing


def body(c: Candle) -> float:
    return abs(c.close - c.open)


def rng(c: Candle) -> float:
    return c.high - c.low


def strong_candle(c: Candle, atr_value: float, body_ratio: float = 0.6, range_atr: float = 1.2) -> str | None:
    r = rng(c)
    if r <= 0 or atr_value <= 0:
        return None
    if body(c) / r >= body_ratio and r >= range_atr * atr_value:
        return "bull" if c.close > c.open else "bear"
    return None


def reversal_pattern(prev: Candle, c: Candle) -> tuple[str, str] | None:
    """Returns (direction, name) for engulfing or pin bar on the last candle."""
    r = rng(c)
    if r <= 0:
        return None
    if prev.close < prev.open and c.close > c.open and c.close >= prev.open and c.open <= prev.close and body(c) > body(prev):
        return "bull", "bullish_engulfing"
    if prev.close > prev.open and c.close < c.open and c.close <= prev.open and c.open >= prev.close and body(c) > body(prev):
        return "bear", "bearish_engulfing"
    lower = min(c.open, c.close) - c.low
    upper = c.high - max(c.open, c.close)
    if lower >= 2 * body(c) and lower >= 0.6 * r and upper <= 0.25 * r:
        return "bull", "bullish_pin_bar"
    if upper >= 2 * body(c) and upper >= 0.6 * r and lower <= 0.25 * r:
        return "bear", "bearish_pin_bar"
    return None


def sr_levels(swings: list[Swing], tolerance: float, min_touches: int = 2) -> list[dict]:
    """Cluster confirmed swing prices into support/resistance levels."""
    pts = sorted(s.price for s in swings)
    clusters: list[list[float]] = []
    for p in pts:
        if clusters and p - clusters[-1][-1] <= tolerance:
            clusters[-1].append(p)
        else:
            clusters.append([p])
    return [{"level": sum(c) / len(c), "touches": len(c)} for c in clusters if len(c) >= min_touches]


def level_interaction(candles: list[Candle], levels: list[dict], tolerance: float) -> dict | None:
    """Classify how the last candle interacts with the nearest level."""
    if len(candles) < 2 or not levels:
        return None
    prev, c = candles[-2], candles[-1]
    best = None
    for lv in levels:
        L = lv["level"]
        info = None
        if prev.close <= L < c.close:
            info = ("bull", "breakout")
        elif prev.close >= L > c.close:
            info = ("bear", "breakdown")
        elif c.high > L + 0 and c.close < L and prev.close < L:
            info = ("bear", "false_breakout_up")
        elif c.low < L and c.close > L and prev.close > L:
            info = ("bull", "false_breakdown")
        elif abs(c.low - L) <= tolerance and c.close > c.open and c.close > L:
            info = ("bull", "support_reaction")
        elif abs(c.high - L) <= tolerance and c.close < c.open and c.close < L:
            info = ("bear", "resistance_reaction")
        if info:
            d = abs(c.close - L)
            if best is None or d < best["distance"]:
                best = {"direction": info[0], "type": info[1], "level": L, "touches": lv["touches"], "distance": d}
    return best


def supply_demand_zones(candles: list[Candle], atr_value: float, lookback: int = 80, base_atr: float = 0.6,
                        impulse_atr: float = 1.5) -> list[dict]:
    """Base candle (small range) followed by an impulsive move away from it."""
    zones = []
    n = len(candles)
    for i in range(max(0, n - lookback), n - 1):
        b, imp = candles[i], candles[i + 1]
        if rng(b) <= base_atr * atr_value and rng(imp) >= impulse_atr * atr_value:
            kind = "demand" if imp.close > imp.open else "supply"
            z = {"kind": kind, "top": b.high, "bottom": b.low, "idx": i, "fresh": True}
            for later in candles[i + 2:]:
                if later.low <= z["top"] and later.high >= z["bottom"]:
                    z["fresh"] = False
                    break
            zones.append(z)
    return zones
