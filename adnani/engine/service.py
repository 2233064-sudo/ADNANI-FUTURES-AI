"""Signal lifecycle: issue (with dedup / conflict / cooldown / portfolio gates),
persist immutably, track outcomes, and record scan decisions."""
from __future__ import annotations

import hashlib
import json
import logging
from datetime import datetime, timezone
from pathlib import Path

from .. import db as dbm
from .. import risk as rk
from ..backtest.sim import simulate
from ..exchange.kucoin import Candle, tf_ms
from .confidence import confidence
from .signal_engine import Decision

log = logging.getLogger(__name__)
ACTIVE_STATES = ("ACTIVE", "TP1_OPEN")


def make_signal_id(symbol: str, tf: str, bar_time: int, direction: str) -> str:
    stamp = datetime.fromtimestamp(bar_time / 1000, timezone.utc).strftime("%y%m%d%H%M")
    h = hashlib.sha1(f"{symbol}|{tf}|{bar_time}|{direction}".encode()).hexdigest()[:4].upper()
    return f"ADN-{symbol.replace('USDTM', '')}-{tf.upper()}-{stamp}-{direction[0]}{h}"


def log_scan(db_path: Path, d: Decision, extra: dict | None = None) -> None:
    det = d.to_dict()
    if extra:
        det.update(extra)
    with dbm.connect(db_path) as conn:
        conn.execute("INSERT INTO scan_log(symbol,timeframe,bar_time,decision,score,details) VALUES (?,?,?,?,?,?)",
                     (d.symbol, d.timeframe, d.bar_time, d.decision, d.setup_score, dbm.dumps(det)))
        # keep the table bounded
        conn.execute("DELETE FROM scan_log WHERE id < (SELECT MAX(id) - 20000 FROM scan_log)")


def active_signals(db_path: Path, symbol: str | None = None, tf: str | None = None) -> list[dict]:
    q = "SELECT * FROM signals WHERE status IN ('ACTIVE','TP1_OPEN')"
    args: list = []
    if symbol:
        q += " AND symbol=?"; args.append(symbol)
    if tf:
        q += " AND timeframe=?"; args.append(tf)
    with dbm.connect(db_path) as conn:
        return [_row(r) for r in conn.execute(q + " ORDER BY created_at DESC", args)]


def recent_signals(db_path: Path, limit: int = 20, offset: int = 0) -> list[dict]:
    with dbm.connect(db_path) as conn:
        return [_row(r) for r in conn.execute("SELECT * FROM signals ORDER BY created_at DESC LIMIT ? OFFSET ?", (limit, offset))]


def get_signal(db_path: Path, sid: str) -> dict | None:
    with dbm.connect(db_path) as conn:
        r = conn.execute("SELECT * FROM signals WHERE id=?", (sid,)).fetchone()
    return _row(r) if r else None


def _row(r) -> dict:
    d = dict(r)
    for k in ("confidence", "reasons", "filters", "risk"):
        if d.get(k):
            d[k] = json.loads(d[k])
    return d


def portfolio(db_path: Path) -> rk.PortfolioState:
    with dbm.connect(db_path) as conn:
        active = conn.execute("SELECT COUNT(*) FROM signals WHERE status IN ('ACTIVE','TP1_OPEN')").fetchone()[0]
        closed = [(r[0], r[1]) for r in conn.execute(
            "SELECT closed_at, result_r FROM signals WHERE result_r IS NOT NULL ORDER BY closed_at")]
    return rk.portfolio_state(active, closed, datetime.now(timezone.utc).strftime("%Y-%m-%d"))


def issue(db_path: Path, d: Decision, settings: dict, contract: dict | None = None,
          funding_rate: float | None = None) -> tuple[dict | None, str]:
    """Persist a signal if all lifecycle gates pass. Returns (signal|None, message)."""
    if not d.is_signal or d.levels is None:
        return None, "not a signal"
    if settings.get("paused"):
        return None, "scanner paused"
    act = active_signals(db_path, d.symbol, d.timeframe)
    if act:
        same = [a for a in act if a["direction"] == d.decision]
        if same:
            return None, f"duplicate: {same[0]['id']} still active"
        return None, f"conflict: opposite {act[0]['direction']} {act[0]['id']} still active - not issuing"
    step = tf_ms(d.timeframe)
    with dbm.connect(db_path) as conn:
        last = conn.execute("SELECT bar_time, status, closed_at FROM signals WHERE symbol=? AND timeframe=? ORDER BY bar_time DESC LIMIT 1",
                            (d.symbol, d.timeframe)).fetchone()
    if last and settings["cooldown_bars"] and d.bar_time - last[0] < step * settings["cooldown_bars"]:
        return None, f"cooldown: last signal {int((d.bar_time - last[0]) / step)} bars ago"
    gate = rk.portfolio_gate(portfolio(db_path), settings)
    if gate:
        return None, f"risk gate: {gate}"
    lv = d.levels
    contract = contract or {}
    try:
        plan = rk.position_size(lv.entry, lv.stop_loss, settings["account_equity"], settings["risk_pct"],
                                settings["taker_fee"], settings["slippage_bps"], float(contract.get("multiplier") or 1),
                                int(contract.get("lotSize") or 1), settings["max_leverage"], funding_rate or 0.0,
                                settings["signal_expiry_bars"] * step / 3_600_000 / 2)
    except rk.RiskError as e:
        return None, f"risk: {e}"
    if plan.lots < 1:
        return None, "risk: position below one contract at 1% risk"
    conf = confidence(db_path, d.symbol, d.timeframe, d.decision, d.quality)
    sid = make_signal_id(d.symbol, d.timeframe, d.bar_time, d.decision)
    rr = round(abs(lv.tp1 - lv.entry) / lv.risk_per_unit, 3)
    filters = [r.to_dict() for r in d.results if r.status != "DISABLED"]
    risk = plan.to_dict() | {"net_rr_blended": d.net_rr, "sl_atr": round(lv.sl_atr, 3), "rr_tp2": round(abs(lv.tp2 - lv.entry) / lv.risk_per_unit, 3)}
    try:
        with dbm.connect(db_path) as conn:
            conn.execute(
                "INSERT INTO signals(id,symbol,timeframe,direction,entry,stop_loss,tp1,tp2,rr,setup_score,confidence,quality,"
                "reasons,filters,risk,bar_time,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'ACTIVE')",
                (sid, d.symbol, d.timeframe, d.decision, lv.entry, lv.stop_loss, lv.tp1, lv.tp2, rr, d.setup_score,
                 dbm.dumps(conf), d.quality, dbm.dumps(d.reasons), dbm.dumps(filters), dbm.dumps(risk), d.bar_time))
    except Exception as e:  # UNIQUE constraint -> already issued for this bar
        return None, f"duplicate: {e}"
    log.info("issued %s %s %s entry=%s sl=%s tp1=%s", sid, d.symbol, d.decision, lv.entry, lv.stop_loss, lv.tp1)
    return get_signal(db_path, sid), "issued"


def track(db_path: Path, symbol: str, tf: str, candles: list[Candle], settings: dict,
          funding: list[tuple[int, float]] | None = None) -> list[dict]:
    """Update outcome of active signals using closed candles after the signal bar. Levels are never touched."""
    changed = []
    for s in active_signals(db_path, symbol, tf):
        future = [c for c in candles if c.ts > s["bar_time"]]
        if not future:
            continue
        r = simulate(s["direction"], s["entry"], s["stop_loss"], s["tp1"], s["tp2"], s["bar_time"] + tf_ms(tf), future,
                     settings["signal_expiry_bars"], settings["taker_fee"], settings["slippage_bps"], funding)
        new_status = r.status
        if new_status == s["status"] or (new_status == "OPEN" and s["status"] == "ACTIVE"):
            continue
        with dbm.connect(db_path) as conn:
            if r.result_r is None:
                conn.execute("UPDATE signals SET status=?, status_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",
                             (new_status, s["id"]))
            else:
                closed = datetime.fromtimestamp(r.exit_ts / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                conn.execute("UPDATE signals SET status=?, status_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),"
                             " closed_at=?, exit_price=?, result_r=? WHERE id=?",
                             (new_status, closed, r.exit_price, r.result_r, s["id"]))
        changed.append(get_signal(db_path, s["id"]))
    return [c for c in changed if c]


def forward_performance(db_path: Path) -> list[float]:
    with dbm.connect(db_path) as conn:
        return [r[0] for r in conn.execute("SELECT result_r FROM signals WHERE result_r IS NOT NULL ORDER BY closed_at")]
