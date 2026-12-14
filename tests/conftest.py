import json
import math
from pathlib import Path

import pytest

from adnani import db as dbm
from adnani.exchange.kucoin import Candle, tf_ms
from adnani.filters import REGISTRY
from adnani.settings_store import GLOBAL_SCHEMA, SettingsStore

FIX = Path(__file__).parent / "fixtures" / "xbtusdtm_real.json"


@pytest.fixture(scope="session")
def real():
    """Real KuCoin XBTUSDTM 1h and 4h closed candles recorded from the public API."""
    d = json.loads(FIX.read_text())
    return {"1h": [Candle(*r) for r in d["1h"]], "4h": [Candle(*r) for r in d["4h"]]}


@pytest.fixture
def dbp(tmp_path):
    p = tmp_path / "instance" / "t.db"
    dbm.migrate(p)
    SettingsStore(p).init_defaults()
    return p


@pytest.fixture
def store(dbp):
    return SettingsStore(dbp)


def default_snapshot(enabled=True):
    return {"settings": {k: v["default"] for k, v in GLOBAL_SCHEMA.items()},
            "filters": {f: {"enabled": enabled, "params": s.defaults()} for f, s in REGISTRY.items()}}


def make_candles(closes, tf="1h", start=1_700_000_000_000, spread=0.004, vol=100.0, vols=None):
    """Deterministic candles from a close path (for unit-testing logic only)."""
    out = []
    prev = closes[0]
    for i, c in enumerate(closes):
        o = prev
        h = max(o, c) * (1 + spread)
        l = min(o, c) * (1 - spread)
        out.append(Candle(start + i * tf_ms(tf), o, h, l, c, vols[i] if vols else vol, 0.0))
        prev = c
    return out


def trend(n=300, start=100.0, step=0.003, wave=0.02, period=12):
    return [start * (1 + step) ** i * (1 + wave * math.sin(i * 2 * math.pi / period)) for i in range(n)]


class FakeClient:
    """Offline stand-in for KuCoinFuturesClient using recorded real data."""

    def __init__(self, data, fail=()):
        self.data, self.fail = data, set(fail)
        self.last_error = None
        self.calls = []

    def _chk(self, name):
        from adnani.exchange.kucoin import ExchangeError
        self.calls.append(name)
        if name in self.fail:
            raise ExchangeError(f"simulated {name} failure")

    def server_time(self):
        return self.data["1h"][-1].ts + 2 * tf_ms("1h")

    def klines(self, symbol, tf, start_ms, end_ms, closed_only=True, now_ms=None):
        self._chk("klines")
        return [c for c in self.data.get(tf, []) if start_ms <= c.ts <= end_ms]

    def contract(self, symbol, cache_ttl=30):
        self._chk("contract")
        return {"symbol": symbol, "multiplier": 0.001, "lotSize": 1, "openInterest": "1000000", "markPrice": self.data["1h"][-1].close}

    def funding_rate_current(self, symbol):
        self._chk("funding")
        return {"value": 0.0001}

    def funding_history(self, symbol, s, e):
        return [(t, 0.0001) for t in range(s - s % 28_800_000, e, 28_800_000)]

    def recent_trades(self, symbol):
        self._chk("trades")
        px = self.data["1h"][-1].close
        return [{"ts": i, "size": 10, "price": str(px + i), "side": "buy" if i % 3 else "sell"} for i in range(100)]

    def usdt_perpetual_symbols(self):
        return ["XBTUSDTM", "ETHUSDTM", "SOLUSDTM"]
