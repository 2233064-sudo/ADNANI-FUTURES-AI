"""Persistent, audited settings (filters + engine + risk + scanner).

* stored in SQLite -> survives restarts
* every change is validated against a schema and written to settings_audit
* filter updates use optimistic versioning so concurrent edits can't silently clobber
* reset-to-default per filter or globally
"""
from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any

from . import db as dbm
from .filters import REGISTRY, validate_params
from .filters.base import coerce

GLOBAL_SCHEMA: dict[str, dict] = {
    # scanner
    "symbols": {"type": "list", "default": ["XBTUSDTM", "ETHUSDTM", "SOLUSDTM", "XRPUSDTM", "BNBUSDTM", "ZECUSDTM", "HYPEUSDTM", "DOTUSDTM", "LINKUSDTM", "ADAUSDTM", "DOGEUSDTM", "SUIUSDTM", "AVAXUSDTM", "LTCUSDTM", "BCHUSDTM"], "help": "KuCoin USDT-M symbols"},
    "timeframes": {"type": "list", "default": ["1h", "4h"], "help": "Scan timeframes"},
    "paused": {"type": "bool", "default": False, "help": "Pause market scanning"},
    "scan_interval_sec": {"type": "int", "default": 60, "min": 15, "max": 3600},
    "history_bars": {"type": "int", "default": 400, "min": 150, "max": 1500},
    # engine
    "min_score": {"type": "float", "default": 30.0, "min": 0, "max": 100, "help": "Minimum setup score (0-100)"},
    "min_agree": {"type": "int", "default": 3, "min": 1, "max": 20, "help": "Minimum filters voting with the direction"},
    "max_opposing": {"type": "int", "default": 3, "min": 0, "max": 20, "help": "Max filters voting against"},
    "min_active_directional": {"type": "int", "default": 3, "min": 1, "max": 20, "help": "Minimum directional filters with valid data"},
    "rr_tp1": {"type": "float", "default": 1.5, "min": 0.5, "max": 10},
    "rr_tp2": {"type": "float", "default": 3.0, "min": 0.5, "max": 20},
    "min_net_rr": {"type": "float", "default": 1.5, "min": 0.3, "max": 10, "help": "Minimum blended RR (50% TP1 / 50% TP2) after costs"},
    "sl_lookback": {"type": "int", "default": 6, "min": 2, "max": 100, "help": "Bars for structural stop"},
    "sl_buffer_atr": {"type": "float", "default": 0.2, "min": 0, "max": 3},
    "sl_min_atr": {"type": "float", "default": 0.5, "min": 0.1, "max": 5},
    "sl_max_atr": {"type": "float", "default": 4.0, "min": 0.5, "max": 10},
    "signal_expiry_bars": {"type": "int", "default": 24, "min": 1, "max": 500, "help": "Close unresolved signal after N bars"},
    "cooldown_bars": {"type": "int", "default": 3, "min": 0, "max": 100, "help": "Bars to wait after a signal closes"},
    # risk (research / hypothetical capital only)
    "account_equity": {"type": "float", "default": 10000.0, "min": 10, "max": 1e9, "help": "Hypothetical equity (USDT)"},
    "risk_pct": {"type": "float", "default": 1.0, "min": 0.01, "max": 1.0, "help": "Risk per trade %, hard cap 1%"},
    "max_daily_loss_r": {"type": "float", "default": 3.0, "min": 0.5, "max": 20, "help": "Stop issuing signals after -N R today"},
    "max_concurrent": {"type": "int", "default": 3, "min": 1, "max": 50},
    "max_drawdown_r": {"type": "float", "default": 10.0, "min": 1, "max": 100, "help": "Pause new signals beyond this drawdown (R)"},
    "taker_fee": {"type": "float", "default": 0.0006, "min": 0, "max": 0.01, "help": "Fraction per side (KuCoin taker 0.06%)"},
    "slippage_bps": {"type": "float", "default": 3.0, "min": 0, "max": 100, "help": "Slippage per side in basis points"},
    "max_leverage": {"type": "float", "default": 10.0, "min": 1, "max": 125, "help": "Cap notional at equity*leverage"},
}

_lock = threading.RLock()


class ConflictError(RuntimeError):
    """Raised when a filter was changed by someone else since it was read."""


class SettingsStore:
    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)

    # ------------------------------------------------------------ bootstrap
    def init_defaults(self) -> None:
        with _lock, dbm.connect(self.db_path) as conn, dbm.transaction(conn):
            for key, s in GLOBAL_SCHEMA.items():
                conn.execute("INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)", (key, json.dumps(s["default"])))
            for fid, spec in REGISTRY.items():
                conn.execute("INSERT OR IGNORE INTO filter_settings(filter_id,enabled,params) VALUES (?,?,?)",
                             (fid, int(spec.default_enabled), json.dumps(spec.defaults())))

    # ------------------------------------------------------------ globals
    def get(self, key: str) -> Any:
        if key not in GLOBAL_SCHEMA:
            raise KeyError(key)
        with dbm.connect(self.db_path) as conn:
            r = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(r[0]) if r else GLOBAL_SCHEMA[key]["default"]

    def all(self) -> dict[str, Any]:
        with dbm.connect(self.db_path) as conn:
            rows = {r[0]: json.loads(r[1]) for r in conn.execute("SELECT key,value FROM settings")}
        return {k: rows.get(k, s["default"]) for k, s in GLOBAL_SCHEMA.items()}

    def set(self, key: str, value: Any, actor: str) -> Any:
        if key not in GLOBAL_SCHEMA:
            raise ValueError(f"unknown setting '{key}'")
        v = coerce(GLOBAL_SCHEMA[key], value, key)
        if key == "symbols":
            v = [x.upper() for x in v]
            for x in v:
                if not x.isalnum() or not x.endswith("USDTM") or len(x) > 30:
                    raise ValueError(f"invalid USDT-M symbol: {x}")
            if not v:
                raise ValueError("at least one symbol is required")
        if key == "timeframes":
            from .exchange.kucoin import TIMEFRAMES
            for x in v:
                if x not in TIMEFRAMES:
                    raise ValueError(f"invalid timeframe {x}; allowed: {', '.join(TIMEFRAMES)}")
            if not v:
                raise ValueError("at least one timeframe is required")
        with _lock, dbm.connect(self.db_path) as conn, dbm.transaction(conn):
            old = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
            conn.execute("INSERT INTO settings(key,value,updated_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
                         " ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                         (key, json.dumps(v)))
            self._audit(conn, "setting", key, old[0] if old else None, json.dumps(v), actor)
        return v

    # ------------------------------------------------------------ filters
    def filters(self) -> dict[str, dict]:
        with dbm.connect(self.db_path) as conn:
            rows = {r["filter_id"]: r for r in conn.execute("SELECT * FROM filter_settings")}
        out = {}
        for fid, spec in REGISTRY.items():
            r = rows.get(fid)
            params = spec.defaults()
            if r:
                stored = json.loads(r["params"])
                params.update({k: v for k, v in stored.items() if k in params})
            out[fid] = {"filter_id": fid, "name": spec.name, "name_fa": spec.name_fa, "category": spec.category,
                        "directional": spec.directional, "enabled": bool(r["enabled"]) if r else spec.default_enabled,
                        "params": params, "version": r["version"] if r else 0,
                        "updated_at": r["updated_at"] if r else None, "description": spec.description}
        return out

    def get_filter(self, fid: str) -> dict:
        if fid not in REGISTRY:
            raise ValueError(f"unknown filter '{fid}'")
        return self.filters()[fid]

    def update_filter(self, fid: str, actor: str, enabled: bool | None = None, params: dict | None = None,
                      expected_version: int | None = None) -> dict:
        if fid not in REGISTRY:
            raise ValueError(f"unknown filter '{fid}'")
        spec = REGISTRY[fid]
        clean = validate_params(spec, params or {}, partial=True)
        with _lock, dbm.connect(self.db_path) as conn, dbm.transaction(conn):
            r = conn.execute("SELECT enabled,params,version FROM filter_settings WHERE filter_id=?", (fid,)).fetchone()
            if r is None:
                cur_enabled, cur_params, ver = spec.default_enabled, spec.defaults(), 0
                conn.execute("INSERT INTO filter_settings(filter_id,enabled,params,version) VALUES (?,?,?,0)",
                             (fid, int(cur_enabled), json.dumps(cur_params)))
            else:
                cur_enabled, cur_params, ver = bool(r[0]), json.loads(r[1]), r[2]
            if expected_version is not None and expected_version != ver:
                raise ConflictError(f"filter '{fid}' was modified (version {ver}, you had {expected_version}); reload and retry")
            new_params = spec.defaults()
            new_params.update({k: v for k, v in cur_params.items() if k in new_params})
            new_params.update(clean)
            validate_params(spec, new_params, partial=False)
            new_enabled = cur_enabled if enabled is None else bool(enabled)
            conn.execute("UPDATE filter_settings SET enabled=?, params=?, version=version+1,"
                         " updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE filter_id=?",
                         (int(new_enabled), json.dumps(new_params), fid))
            self._audit(conn, "filter", fid, json.dumps({"enabled": cur_enabled, "params": cur_params}),
                        json.dumps({"enabled": new_enabled, "params": new_params}), actor)
        return self.get_filter(fid)

    def reset_filter(self, fid: str, actor: str) -> dict:
        spec = REGISTRY[fid]
        return self.update_filter(fid, actor, enabled=spec.default_enabled, params=spec.defaults())

    def reset_all(self, actor: str) -> None:
        for fid in REGISTRY:
            self.reset_filter(fid, actor)
        for key, s in GLOBAL_SCHEMA.items():
            if key not in ("symbols", "timeframes", "paused"):
                self.set(key, s["default"], actor)

    # ------------------------------------------------------------ audit
    def _audit(self, conn, scope, key, old, new, actor) -> None:
        conn.execute("INSERT INTO settings_audit(scope,key,old_value,new_value,actor) VALUES (?,?,?,?,?)",
                     (scope, key, old, new, str(actor)[:100]))

    def audit_log(self, limit: int = 100) -> list[dict]:
        with dbm.connect(self.db_path) as conn:
            return [dict(r) for r in conn.execute("SELECT * FROM settings_audit ORDER BY id DESC LIMIT ?", (limit,))]

    def snapshot(self) -> dict:
        """Consistent view used by one engine evaluation."""
        return {"settings": self.all(), "filters": self.filters()}
