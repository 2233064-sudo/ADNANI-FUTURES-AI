"""Market structure: confirmed swing points, HH/HL/LH/LL, BOS, CHoCH, liquidity sweeps.

A swing at index i is only *confirmed* after `right` further candles have
closed, so the analysis never uses future information.
"""
from __future__ import annotations

from dataclasses import dataclass, field

from ..exchange.kucoin import Candle


@dataclass
class Swing:
    idx: int
    price: float
    kind: str           # 'H' or 'L'
    label: str = ""     # HH / LH / HL / LL


@dataclass
class StructureEvent:
    idx: int
    kind: str           # BOS / CHOCH
    direction: str      # bull / bear
    level: float


@dataclass
class Structure:
    swings: list[Swing] = field(default_factory=list)
    events: list[StructureEvent] = field(default_factory=list)
    trend: str = "range"          # bull / bear / range
    last_event: StructureEvent | None = None
    sweep: dict | None = None     # most recent liquidity sweep on the last bars


def find_swings(candles: list[Candle], left: int = 3, right: int = 3) -> list[Swing]:
    swings: list[Swing] = []
    n = len(candles)
    for i in range(left, n - right):
        h, l = candles[i].high, candles[i].low
        win = candles[i - left:i + right + 1]
        if h == max(c.high for c in win) and all(c.high < h for c in candles[i + 1:i + right + 1]):
            swings.append(Swing(i, h, "H"))
        if l == min(c.low for c in win) and all(c.low > l for c in candles[i + 1:i + right + 1]):
            swings.append(Swing(i, l, "L"))
    swings.sort(key=lambda s: (s.idx, s.kind))
    last_h = last_l = None
    for s in swings:
        if s.kind == "H":
            s.label = "" if last_h is None else ("HH" if s.price > last_h else "LH")
            last_h = s.price
        else:
            s.label = "" if last_l is None else ("HL" if s.price > last_l else "LL")
            last_l = s.price
    return swings


def analyze(candles: list[Candle], left: int = 3, right: int = 3, sweep_lookback: int = 3) -> Structure:
    st = Structure()
    if len(candles) < left + right + 5:
        return st
    st.swings = find_swings(candles, left, right)
    # walk forward: a close beyond the latest confirmed opposite swing = break.
    trend = "range"
    swing_by_confirm: dict[int, list[Swing]] = {}
    for s in st.swings:
        swing_by_confirm.setdefault(s.idx + right, []).append(s)
    ref_h: Swing | None = None
    ref_l: Swing | None = None
    for i, c in enumerate(candles):
        for s in swing_by_confirm.get(i, []):
            if s.kind == "H":
                ref_h = s
            else:
                ref_l = s
        if ref_h is not None and c.close > ref_h.price:
            kind = "BOS" if trend == "bull" else ("CHOCH" if trend == "bear" else "BOS")
            ev = StructureEvent(i, kind, "bull", ref_h.price)
            st.events.append(ev)
            trend, ref_h = "bull", None
        elif ref_l is not None and c.close < ref_l.price:
            kind = "BOS" if trend == "bear" else ("CHOCH" if trend == "bull" else "BOS")
            ev = StructureEvent(i, kind, "bear", ref_l.price)
            st.events.append(ev)
            trend, ref_l = "bear", None
    st.trend = trend
    st.last_event = st.events[-1] if st.events else None
    st.sweep = detect_sweep(candles, st.swings, right, sweep_lookback)
    return st


def detect_sweep(candles: list[Candle], swings: list[Swing], right: int, lookback: int = 3) -> dict | None:
    """Wick through a confirmed swing level followed by a close back inside (stop hunt)."""
    n = len(candles)
    for i in range(n - 1, max(n - 1 - lookback, 0) - 1, -1):
        c = candles[i]
        prior = [s for s in swings if s.idx + right < i]
        highs = [s for s in prior if s.kind == "H"][-5:]
        lows = [s for s in prior if s.kind == "L"][-5:]
        for s in reversed(highs):
            if c.high > s.price and c.close < s.price:
                return {"idx": i, "side": "buy_side", "direction": "bear", "level": s.price}
        for s in reversed(lows):
            if c.low < s.price and c.close > s.price:
                return {"idx": i, "side": "sell_side", "direction": "bull", "level": s.price}
    return None
