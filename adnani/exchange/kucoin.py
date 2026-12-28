"""KuCoin USDT-M Futures PUBLIC market-data client.

Docs: https://www.kucoin.com/docs-new  (Futures > Market Data)
Only unauthenticated GET endpoints are used. No keys, no orders, no withdrawals.
"""
from __future__ import annotations

import logging
import math
import threading
import time
from dataclasses import dataclass
from typing import Any

import requests

log = logging.getLogger(__name__)

BASE_URL = "https://api-futures.kucoin.com"

# timeframe label -> granularity in minutes (KuCoin futures kline granularities)
TIMEFRAMES: dict[str, int] = {
    "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "2h": 120,
    "4h": 240, "8h": 480, "12h": 720, "1d": 1440, "1w": 10080,
}
KLINE_PAGE = 200  # KuCoin returns at most 200 candles per request


def tf_ms(tf: str) -> int:
    if tf not in TIMEFRAMES:
        raise ValueError(f"unsupported timeframe {tf!r}")
    return TIMEFRAMES[tf] * 60_000


@dataclass(frozen=True)
class Candle:
    ts: int        # open time ms UTC
    open: float
    high: float
    low: float
    close: float
    volume: float  # contracts (lots)
    turnover: float = 0.0


class ExchangeError(RuntimeError):
    """Raised when market data can not be obtained or is invalid."""


def normalize_funding_history(rows: Any, start_ms: int, end_ms: int) -> list[tuple[int, float]]:
    """Validate KuCoin funding rows; reject malformed data instead of recording NaN or zero costs."""
    if rows is None:
        return []  # KuCoin uses data:null when the requested interval contains no funding events.
    if not isinstance(rows, list):
        raise ExchangeError("invalid funding history response")
    out: dict[int, float] = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ExchangeError("incomplete funding history row")
        raw_ts, raw_rate = row.get("timepoint"), row.get("fundingRate")
        if (raw_ts is None or raw_rate is None or isinstance(raw_ts, bool) or isinstance(raw_rate, bool)
                or (isinstance(raw_ts, str) and not raw_ts.strip())
                or (isinstance(raw_rate, str) and not raw_rate.strip())):
            raise ExchangeError("incomplete funding history row")
        try:
            ts_num, rate = float(raw_ts), float(raw_rate)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ExchangeError("invalid funding history timestamp or rate") from exc
        if (not math.isfinite(ts_num) or not ts_num.is_integer() or abs(ts_num) > 2**53
                or ts_num < start_ms or ts_num > end_ms or not math.isfinite(rate)):
            raise ExchangeError("invalid funding history timestamp or rate")
        ts = int(ts_num)
        if ts in out and out[ts] != rate:
            raise ExchangeError(f"conflicting funding rates at {ts}")
        out[ts] = rate
    return sorted(out.items())


class RateLimiter:
    def __init__(self, min_interval: float = 0.25):
        self.min_interval = min_interval
        self._lock = threading.Lock()
        self._last = 0.0

    def wait(self) -> None:
        with self._lock:
            delta = time.monotonic() - self._last
            if delta < self.min_interval:
                time.sleep(self.min_interval - delta)
            self._last = time.monotonic()


class KuCoinFuturesClient:
    def __init__(self, base_url: str = BASE_URL, timeout: float = 15.0, retries: int = 4,
                 session: requests.Session | None = None, min_interval: float = 0.25):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.retries = retries
        self.session = session or requests.Session()
        self.session.headers.update({"User-Agent": "adnani-futures-ai/1.0 (research; public data only)"})
        self.limiter = RateLimiter(min_interval)
        self._cache: dict[str, tuple[float, Any]] = {}
        self._cache_lock = threading.Lock()
        self.last_ok: float | None = None
        self.last_error: str | None = None

    # ------------------------------------------------------------------ core
    def _get(self, path: str, params: dict | None = None, cache_ttl: float = 0) -> Any:
        key = path + "?" + "&".join(f"{k}={v}" for k, v in sorted((params or {}).items()))
        if cache_ttl:
            with self._cache_lock:
                hit = self._cache.get(key)
                if hit and time.monotonic() - hit[0] < cache_ttl:
                    return hit[1]
        err: Exception | None = None
        for attempt in range(self.retries + 1):
            self.limiter.wait()
            try:
                r = self.session.get(self.base_url + path, params=params, timeout=self.timeout)
                if r.status_code == 429 or r.status_code >= 500:
                    raise ExchangeError(f"HTTP {r.status_code}")
                if r.status_code != 200:
                    raise ExchangeError(f"HTTP {r.status_code}: {r.text[:200]}")
                body = r.json()
                if str(body.get("code")) != "200000":
                    raise ExchangeError(f"KuCoin error {body.get('code')}: {body.get('msg')}")
                if "data" not in body:
                    raise ExchangeError("KuCoin response missing data")
                data = body["data"]
                self.last_ok, self.last_error = time.time(), None
                if cache_ttl:
                    with self._cache_lock:
                        self._cache[key] = (time.monotonic(), data)
                return data
            except (requests.RequestException, ValueError, ExchangeError) as e:
                err = e
                retriable = not (isinstance(e, ExchangeError) and "KuCoin error" in str(e))
                if attempt >= self.retries or not retriable:
                    break
                time.sleep(min(2 ** attempt * 0.5, 8))
        self.last_error = str(err)
        raise ExchangeError(f"GET {path} failed: {err}")

    # --------------------------------------------------------------- endpoints
    def server_time(self) -> int:
        return int(self._get("/api/v1/timestamp"))

    def active_contracts(self) -> list[dict]:
        return self._get("/api/v1/contracts/active", cache_ttl=600)

    def usdt_perpetual_symbols(self) -> list[str]:
        return sorted(c["symbol"] for c in self.active_contracts()
                      if c.get("quoteCurrency") == "USDT" and c.get("status") == "Open" and c.get("expireDate") is None)

    def contract(self, symbol: str, cache_ttl: float = 30) -> dict:
        return self._get(f"/api/v1/contracts/{symbol}", cache_ttl=cache_ttl)

    def funding_rate_current(self, symbol: str) -> dict:
        return self._get(f"/api/v1/funding-rate/{symbol}/current", cache_ttl=60)

    def funding_history(self, symbol: str, start_ms: int, end_ms: int) -> list[tuple[int, float]]:
        out: dict[int, float] = {}
        step = 30 * 86_400_000
        t = start_ms
        while t < end_ms:
            e = min(t + step, end_ms)
            rows = self._get("/api/v1/contract/funding-rates", {"symbol": symbol, "from": t, "to": e})
            for ts, rate in normalize_funding_history(rows, t, e):
                if ts in out and out[ts] != rate:
                    raise ExchangeError(f"conflicting funding rates at {ts}")
                out[ts] = rate
            t = e
        return sorted(out.items())

    def recent_trades(self, symbol: str) -> list[dict]:
        return self._get("/api/v1/trade/history", {"symbol": symbol}) or []

    def klines(self, symbol: str, tf: str, start_ms: int, end_ms: int, closed_only: bool = True,
               now_ms: int | None = None) -> list[Candle]:
        """Fetch candles in [start_ms, end_ms] paginating forward. Validates data."""
        gran = TIMEFRAMES[tf]
        step = tf_ms(tf)
        out: dict[int, Candle] = {}
        t = start_ms
        guard = 0
        while t <= end_ms and guard < 10_000:
            guard += 1
            e = min(t + step * KLINE_PAGE, end_ms)
            rows = self._get("/api/v1/kline/query", {"symbol": symbol, "granularity": gran, "from": t, "to": e}) or []
            for row in rows:
                c = _parse_kline(row)
                if c is not None and start_ms <= c.ts <= end_ms:
                    out[c.ts] = c
            last = max((int(r[0]) for r in rows), default=None)
            t = (last + step) if last is not None and last >= t else e + step
        candles = [out[k] for k in sorted(out)]
        if closed_only:
            now = now_ms if now_ms is not None else int(time.time() * 1000)
            candles = [c for c in candles if c.ts + step <= now]
        return candles


def _parse_kline(row: list) -> Candle | None:
    try:
        ts, o, h, l, c, v = int(row[0]), float(row[1]), float(row[2]), float(row[3]), float(row[4]), float(row[5])
        turnover = float(row[6]) if len(row) > 6 else 0.0
    except (TypeError, ValueError, IndexError):
        return None
    if min(o, h, l, c) <= 0 or h < max(o, c) or l > min(o, c) or v < 0:
        log.warning("dropping invalid kline %s", row)
        return None
    return Candle(ts, o, h, l, c, v, turnover)
