"""Run a backtest / walk-forward on real KuCoin history and persist the report."""
from __future__ import annotations

import threading
import time
from pathlib import Path

from .. import db as dbm
from .. import marketdata as md
from ..exchange.kucoin import KuCoinFuturesClient, tf_ms
from ..filters.library import HTF_MAP
from ..settings_store import SettingsStore
from .engine import backtest, walk_forward

_LOCK = threading.Lock()


class Busy(RuntimeError):
    pass


def run_and_store(db_path: Path, client: KuCoinFuturesClient, symbol: str, tf: str, days: int = 180,
                  kind: str = "backtest", folds: int = 4, progress=None) -> dict:
    if not _LOCK.acquire(blocking=False):
        raise Busy("another backtest is running")
    try:
        if tf not in HTF_MAP and tf != "1w":
            raise ValueError(f"unsupported timeframe {tf}")
        if not 7 <= days <= 1500:
            raise ValueError("days must be between 7 and 1500")
        snap = SettingsStore(db_path).snapshot()
        hcfg = snap["filters"]["htf"]["params"]["timeframe"]
        htf_tf = HTF_MAP.get(tf) if hcfg == "auto" else hcfg
        end = client.server_time()
        start = end - days * 86_400_000
        t0 = time.time()
        candles = md.history(client, db_path, symbol, tf, start, end)
        if len(candles) < 400:
            raise ValueError(f"only {len(candles)} candles available for {symbol} {tf}")
        htf = {}
        if htf_tf and tf_ms(htf_tf) > tf_ms(tf):
            htf[htf_tf] = md.history(client, db_path, symbol, htf_tf, start - 400 * tf_ms(htf_tf), end)
        funding = md.sync_funding(client, db_path, symbol, start - 86_400_000, end)
        if kind == "walkforward":
            rep = walk_forward(symbol, tf, candles, htf, funding, snap, folds=folds, progress=progress)
        else:
            rep = backtest(symbol, tf, candles, htf, funding, snap, progress=progress)
        rep["metrics"]["runtime_sec"] = round(time.time() - t0, 1)
        rep["metrics"]["candles"] = len(candles)
        rep["metrics"]["funding_points"] = len(funding)
        rep["metrics"]["data_source"] = "KuCoin Futures public REST (real historical klines + funding)"
        params = {"days": days, "folds": folds if kind == "walkforward" else None, "settings": snap["settings"],
                  "filters": {k: {"enabled": v["enabled"], "params": v["params"]} for k, v in snap["filters"].items()},
                  "folds_report": rep.get("folds"), "overfitting": rep.get("overfitting")}
        with dbm.connect(db_path) as conn:
            cur = conn.execute("INSERT INTO backtest_runs(kind,symbol,timeframe,start_ts,end_ts,params,metrics,trades) VALUES (?,?,?,?,?,?,?,?)",
                               (kind, symbol, tf, candles[0].ts, candles[-1].ts, dbm.dumps(params), dbm.dumps(rep["metrics"]),
                                dbm.dumps(rep["trades"])))
            rep["run_id"] = cur.lastrowid
        return rep
    finally:
        _LOCK.release()


def list_runs(db_path: Path, limit: int = 50) -> list[dict]:
    import json
    with dbm.connect(db_path) as conn:
        rows = conn.execute("SELECT id,kind,symbol,timeframe,start_ts,end_ts,metrics,created_at FROM backtest_runs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["metrics"] = json.loads(d["metrics"])
        out.append(d)
    return out


def get_run(db_path: Path, run_id: int) -> dict | None:
    import json
    with dbm.connect(db_path) as conn:
        r = conn.execute("SELECT * FROM backtest_runs WHERE id=?", (run_id,)).fetchone()
    if not r:
        return None
    d = dict(r)
    for k in ("params", "metrics", "trades"):
        d[k] = json.loads(d[k])
    return d
