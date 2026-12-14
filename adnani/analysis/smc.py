"""Smart Money Concepts: order blocks, fair value gaps, premium/discount,
liquidity pools (equal highs/lows), inducement and mitigation."""
from __future__ import annotations

from dataclasses import dataclass

from ..exchange.kucoin import Candle
from .structure import Structure, Swing


@dataclass
class Zone:
    kind: str          # 'OB' | 'FVG'
    direction: str     # bull / bear
    top: float
    bottom: float
    idx: int
    mitigated: bool = False


def fair_value_gaps(candles: list[Candle], min_size_atr: float = 0.0, atr_value: float | None = None,
                    lookback: int = 60) -> list[Zone]:
    """3-candle imbalance. Bull FVG: low[i] > high[i-2]. Marks mitigation by later price."""
    zones: list[Zone] = []
    n = len(candles)
    for i in range(max(2, n - lookback), n):
        a, c = candles[i - 2], candles[i]
        if c.low > a.high:
            z = Zone("FVG", "bull", c.low, a.high, i)
        elif c.high < a.low:
            z = Zone("FVG", "bear", a.low, c.high, i)
        else:
            continue
        if atr_value and (z.top - z.bottom) < min_size_atr * atr_value:
            continue
        for later in candles[i + 1:]:
            if (z.direction == "bull" and later.low <= z.bottom) or (z.direction == "bear" and later.high >= z.top):
                z.mitigated = True
                break
        zones.append(z)
    return zones


def order_blocks(candles: list[Candle], structure: Structure, lookback_bars: int = 10) -> list[Zone]:
    """Last opposite-colour candle before the displacement that caused a BOS/CHoCH."""
    zones: list[Zone] = []
    for ev in structure.events[-8:]:
        start = max(0, ev.idx - lookback_bars)
        ob = None
        for j in range(ev.idx - 1, start - 1, -1):
            cj = candles[j]
            if ev.direction == "bull" and cj.close < cj.open:
                ob = Zone("OB", "bull", cj.high, cj.low, j)
                break
            if ev.direction == "bear" and cj.close > cj.open:
                ob = Zone("OB", "bear", cj.high, cj.low, j)
                break
        if ob is None:
            continue
        for later in candles[ev.idx + 1:]:
            if (ob.direction == "bull" and later.close < ob.bottom) or (ob.direction == "bear" and later.close > ob.top):
                ob.mitigated = True  # invalidated / fully mitigated
                break
        zones.append(ob)
    return zones


def touching(zone: Zone, candle: Candle) -> bool:
    return candle.low <= zone.top and candle.high >= zone.bottom


def premium_discount(structure: Structure, price: float) -> dict | None:
    """Position of price inside the current dealing range (last confirmed swing high/low)."""
    hs = [s for s in structure.swings if s.kind == "H"]
    ls = [s for s in structure.swings if s.kind == "L"]
    if not hs or not ls:
        return None
    hi, lo = hs[-1].price, ls[-1].price
    if hi <= lo:
        return None
    pos = (price - lo) / (hi - lo)
    zone = "premium" if pos > 0.5 else "discount"
    return {"range_high": hi, "range_low": lo, "position": pos, "zone": zone}


def liquidity_pools(swings: list[Swing], tolerance: float) -> list[dict]:
    """Equal highs / equal lows within `tolerance` (absolute price)."""
    pools = []
    for kind in ("H", "L"):
        pts = [s for s in swings if s.kind == kind][-12:]
        for i in range(len(pts)):
            for j in range(i + 1, len(pts)):
                if abs(pts[i].price - pts[j].price) <= tolerance:
                    pools.append({"side": "buy_side" if kind == "H" else "sell_side",
                                  "level": (pts[i].price + pts[j].price) / 2, "idx": pts[j].idx})
    return pools


def inducement(structure: Structure) -> dict | None:
    """Minor counter-swing formed after the last structure break (a liquidity lure)."""
    ev = structure.last_event
    if ev is None:
        return None
    after = [s for s in structure.swings if s.idx > ev.idx]
    want = "L" if ev.direction == "bull" else "H"
    for s in after:
        if s.kind == want:
            return {"direction": ev.direction, "level": s.price, "idx": s.idx}
    return None
