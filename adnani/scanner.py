"""Background market scanner (worker + scheduler).

Each cycle, for every configured symbol/timeframe:
  1. sync closed candles (+ HTF) into the DB cache
  2. collect order-flow inputs (trades, funding, OI snapshot) - failures are recorded per source
  3. update outcomes of active signals (forward test)
  4. evaluate the engine once per NEW closed bar and issue research signals
"""
from __future__ import annotations

import logging
import threading
import time
from pathlib import Path
from typing import Callable

from . import db as dbm
from . import marketdata as md
from .engine import service
from .engine.context import MarketContext
from .engine.signal_engine import evaluate
from .exchange.kucoin import ExchangeError, KuCoinFuturesClient, tf_ms
from .filters.library import HTF_MAP
from .settings_store import SettingsStore

log = logging.getLogger(__name__)


class Scanner:
    def __init__(self, db_path: Path, client: KuCoinFuturesClient | None = None):
        self.db_path = Path(db_path)
        self.client = client or KuCoinFuturesClient()
        self.store = SettingsStore(self.db_path)
        self.on_signal: list[Callable[[dict], None]] = []
        self.on_update: list[Callable[[dict], None]] = []
        self.on_error: list[Callable[[str], None]] = []
        self._last_bar: dict[tuple[str, str], int] = {}
        self.last_cycle: dict = {}
        self.stop_event = threading.Event()

    def _emit(self, handlers, payload) -> None:
        for h in handlers:
            try:
                h(payload)
            except Exception as e:  # a broken notifier must not stop scanning
                log.warning("notifier failed: %s", e)

    def scan_symbol(self, symbol: str, timeframes: list[str], snap: dict) -> list[dict]:
        s = snap["settings"]
        errors: dict[str, str] = {}
        contract = trades = funding_rate = None
        try:
            contract = md.snapshot_open_interest(self.client, self.db_path, symbol)
        except ExchangeError as e:
            errors["open_interest"] = str(e)
        try:
            funding_rate = float(self.client.funding_rate_current(symbol)["value"])
        except (ExchangeError, KeyError, TypeError, ValueError) as e:
            errors["funding"] = str(e)
        try:
            trades = self.client.recent_trades(symbol)
        except ExchangeError as e:
            errors["trades"] = str(e)
        oi = md.load_oi(self.db_path, symbol, int(time.time() * 1000) - 8 * 86_400_000)
        out = []
        for tf in timeframes:
            try:
                candles = md.sync_candles(self.client, self.db_path, symbol, tf, s["history_bars"])
            except ExchangeError as e:
                msg = f"{symbol} {tf}: candle fetch failed: {e}"
                log.error(msg)
                self._emit(self.on_error, msg)
                with dbm.connect(self.db_path) as conn:
                    conn.execute("INSERT INTO scan_log(symbol,timeframe,decision,details) VALUES (?,?, 'ERROR', ?)",
                                 (symbol, tf, dbm.dumps({"error": str(e)})))
                continue
            if not candles:
                continue
            # forward-test tracking
            for upd in service.track(self.db_path, symbol, tf, candles, s,
                                     md.load_funding(self.db_path, symbol, candles[0].ts, candles[-1].ts + tf_ms(tf))):
                self._emit(self.on_update, upd)
            key = (symbol, tf)
            if self._last_bar.get(key) == candles[-1].ts:
                continue  # already evaluated this closed bar
            htf: dict = {}
            hcfg = snap["filters"]["htf"]["params"]["timeframe"]
            htf_tf = HTF_MAP.get(tf) if hcfg == "auto" else hcfg
            errs = dict(errors)
            if snap["filters"]["htf"]["enabled"] and htf_tf and tf_ms(htf_tf) > tf_ms(tf):
                try:
                    htf[htf_tf] = md.sync_candles(self.client, self.db_path, symbol, htf_tf, 200)
                except ExchangeError as e:
                    errs["htf"] = str(e)
            ctx = MarketContext(symbol, tf, candles, htf_candles=htf, trades=trades, oi_series=oi,
                                funding_rate=funding_rate, data_errors=errs, mode="live")
            d = evaluate(ctx, snap)
            gaps = md.find_gaps(candles, tf)
            if gaps:
                d.rejections.append(f"data quality: {gaps} gaps in candle history")
                d.decision = "NO_TRADE"
            msg = ""
            if d.is_signal:
                sig, msg = service.issue(self.db_path, d, s, contract, funding_rate)
                if sig:
                    self._emit(self.on_signal, sig)
                else:
                    d.rejections.append(msg)
                    d.decision = "NO_TRADE"
            service.log_scan(self.db_path, d, {"data_errors": errs, "lifecycle": msg})
            self._last_bar[key] = candles[-1].ts
            out.append({"symbol": symbol, "tf": tf, "decision": d.decision, "score": d.setup_score})
        return out

    def run_once(self) -> dict:
        snap = self.store.snapshot()
        s = snap["settings"]
        t0 = time.time()
        if s["paused"]:
            dbm.heartbeat(self.db_path, "scanner", "paused", "scanning paused by admin")
            self.last_cycle = {"paused": True, "at": t0}
            return self.last_cycle
        results = []
        for sym in s["symbols"]:
            if self.stop_event.is_set():
                break
            try:
                results += self.scan_symbol(sym, s["timeframes"], snap)
            except Exception as e:
                log.exception("scan failed for %s", sym)
                self._emit(self.on_error, f"{sym}: {type(e).__name__}: {e}")
        self.last_cycle = {"paused": False, "at": t0, "duration": round(time.time() - t0, 2), "results": results}
        dbm.heartbeat(self.db_path, "scanner", "ok", f"{len(results)} evaluations in {self.last_cycle['duration']}s")
        return self.last_cycle

    def loop(self) -> None:
        log.info("scanner started")
        while not self.stop_event.is_set():
            try:
                self.run_once()
            except Exception as e:
                log.exception("scanner cycle failed")
                dbm.heartbeat(self.db_path, "scanner", "error", str(e))
            interval = self.store.get("scan_interval_sec")
            self.stop_event.wait(interval)
        log.info("scanner stopped")
