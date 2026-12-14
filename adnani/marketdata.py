"""Market-data repository: caches real KuCoin data in SQLite."""
from __future__ import annotations

import logging
import time
from pathlib import Path

from . import db as dbm
from .exchange.kucoin import Candle, KuCoinFuturesClient, tf_ms

log = logging.getLogger(__name__)


def store_candles(db_path: Path, symbol: str, tf: str, candles: list[Candle]) -> int:
    if not candles:
        return 0
    with dbm.connect(db_path) as conn, dbm.transaction(conn):
        conn.executemany(
            "INSERT OR REPLACE INTO candles(symbol,timeframe,ts,open,high,low,close,volume,turnover) VALUES (?,?,?,?,?,?,?,?,?)",
            [(symbol, tf, c.ts, c.open, c.high, c.low, c.close, c.volume, c.turnover) for c in candles],
        )
    return len(candles)


def load_candles(db_path: Path, symbol: str, tf: str, limit: int | None = None,
                 start_ms: int | None = None, end_ms: int | None = None) -> list[Candle]:
    q = "SELECT ts,open,high,low,close,volume,turnover FROM candles WHERE symbol=? AND timeframe=?"
    args: list = [symbol, tf]
    if start_ms is not None:
        q += " AND ts>=?"; args.append(start_ms)
    if end_ms is not None:
        q += " AND ts<=?"; args.append(end_ms)
    if limit:
        q += " ORDER BY ts DESC LIMIT ?"; args.append(int(limit))
    else:
        q += " ORDER BY ts ASC"
    with dbm.connect(db_path) as conn:
        rows = conn.execute(q, args).fetchall()
    out = [Candle(*tuple(r)) for r in rows]
    if limit:
        out.reverse()
    return out


def sync_candles(client: KuCoinFuturesClient, db_path: Path, symbol: str, tf: str, bars: int = 500,
                 now_ms: int | None = None) -> list[Candle]:
    """Bring the local cache up to date and return the latest `bars` CLOSED candles."""
    step = tf_ms(tf)
    now = now_ms or int(time.time() * 1000)
    with dbm.connect(db_path) as conn:
        first, last = conn.execute("SELECT MIN(ts), MAX(ts) FROM candles WHERE symbol=? AND timeframe=?",
                                   (symbol, tf)).fetchone()
    want_start = now - step * (bars + 2)
    if last is None or last < want_start or first > want_start + 2 * step:
        # empty cache, stale cache, or not enough history cached (e.g. a smaller HTF request came first)
        start = want_start
    else:
        start = last  # refetch last bar (may have been partial)
    fresh = client.klines(symbol, tf, start, now, closed_only=True, now_ms=now)
    store_candles(db_path, symbol, tf, fresh)
    candles = load_candles(db_path, symbol, tf, limit=bars)
    return [c for c in candles if c.ts + step <= now]


def find_gaps(candles: list[Candle], tf: str) -> int:
    step = tf_ms(tf)
    return sum(1 for a, b in zip(candles, candles[1:]) if b.ts - a.ts != step)


def history(client: KuCoinFuturesClient, db_path: Path, symbol: str, tf: str, start_ms: int, end_ms: int) -> list[Candle]:
    """Ensure full history range is cached (used by backtests)."""
    have = load_candles(db_path, symbol, tf, start_ms=start_ms, end_ms=end_ms)
    step = tf_ms(tf)
    expected = max(0, (end_ms - start_ms) // step)
    if len(have) < expected * 0.98 or find_gaps(have, tf) > 0:
        fetched = client.klines(symbol, tf, start_ms, end_ms, closed_only=True)
        store_candles(db_path, symbol, tf, fetched)
        have = load_candles(db_path, symbol, tf, start_ms=start_ms, end_ms=end_ms)
    return have


def sync_funding(client: KuCoinFuturesClient, db_path: Path, symbol: str, start_ms: int, end_ms: int) -> list[tuple[int, float]]:
    rows = client.funding_history(symbol, start_ms, end_ms)
    with dbm.connect(db_path) as conn, dbm.transaction(conn):
        conn.executemany("INSERT OR REPLACE INTO funding_rates(symbol,ts,rate) VALUES (?,?,?)", [(symbol, t, r) for t, r in rows])
    return load_funding(db_path, symbol, start_ms, end_ms)


def load_funding(db_path: Path, symbol: str, start_ms: int, end_ms: int) -> list[tuple[int, float]]:
    with dbm.connect(db_path) as conn:
        return [(r[0], r[1]) for r in conn.execute(
            "SELECT ts,rate FROM funding_rates WHERE symbol=? AND ts BETWEEN ? AND ? ORDER BY ts", (symbol, start_ms, end_ms))]


def snapshot_open_interest(client: KuCoinFuturesClient, db_path: Path, symbol: str) -> dict:
    c = client.contract(symbol, cache_ttl=0)
    oi = float(c.get("openInterest") or 0)
    ts = int(time.time() * 1000)
    with dbm.connect(db_path) as conn:
        conn.execute("INSERT OR REPLACE INTO oi_snapshots(symbol,ts,open_interest,mark_price) VALUES (?,?,?,?)",
                     (symbol, ts, oi, c.get("markPrice")))
    return c


def load_oi(db_path: Path, symbol: str, since_ms: int) -> list[tuple[int, float, float | None]]:
    with dbm.connect(db_path) as conn:
        return [tuple(r) for r in conn.execute(
            "SELECT ts,open_interest,mark_price FROM oi_snapshots WHERE symbol=? AND ts>=? ORDER BY ts", (symbol, since_ms))]
