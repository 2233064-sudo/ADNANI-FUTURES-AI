"""MarketContext: everything a filter may look at, computed lazily and cached.

Only CLOSED candles up to the evaluation bar are present, so no filter can
peek into the future (the backtester builds contexts bar-by-bar).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .. import indicators as ind
from ..analysis import structure as st
from ..exchange.kucoin import Candle, tf_ms


class DataFetchError(Exception):
    """A data source required by a filter failed to load."""


@dataclass
class MarketContext:
    symbol: str
    timeframe: str
    candles: list[Candle]
    htf_candles: dict[str, list[Candle]] = field(default_factory=dict)
    trades: list[dict] | None = None              # recent public trades (live only)
    oi_series: list[tuple] | None = None          # (ts, open_interest, mark_price)
    funding_rate: float | None = None             # latest known funding rate
    data_errors: dict[str, str] = field(default_factory=dict)   # source -> error message
    mode: str = "live"                            # live | backtest
    _cache: dict[str, Any] = field(default_factory=dict, repr=False)

    # ---------------------------------------------------------------- helpers
    def memo(self, key: str, fn):
        if key not in self._cache:
            self._cache[key] = fn()
        return self._cache[key]

    def require(self, source: str) -> None:
        if source in self.data_errors:
            raise DataFetchError(f"{source}: {self.data_errors[source]}")

    @property
    def last(self) -> Candle:
        return self.candles[-1]

    @property
    def bar_close_ms(self) -> int:
        return self.last.ts + tf_ms(self.timeframe)

    @property
    def closes(self) -> list[float]:
        return self.memo("closes", lambda: [c.close for c in self.candles])

    @property
    def highs(self) -> list[float]:
        return self.memo("highs", lambda: [c.high for c in self.candles])

    @property
    def lows(self) -> list[float]:
        return self.memo("lows", lambda: [c.low for c in self.candles])

    @property
    def volumes(self) -> list[float]:
        return self.memo("volumes", lambda: [c.volume for c in self.candles])

    def atr_series(self, period: int = 14):
        return self.memo(f"atr{period}", lambda: ind.atr(self.highs, self.lows, self.closes, period))

    def atr(self, period: int = 14) -> float | None:
        return ind.last(self.atr_series(period))

    def ema(self, period: int):
        return self.memo(f"ema{period}", lambda: ind.ema(self.closes, period))

    def structure(self, left: int = 3, right: int = 3) -> st.Structure:
        return self.memo(f"struct{left}_{right}", lambda: st.analyze(self.candles, left, right))
