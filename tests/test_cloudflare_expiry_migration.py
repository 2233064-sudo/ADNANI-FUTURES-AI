from pathlib import Path
import sqlite3

import pytest


ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "cloudflare" / "migrations"


def apply(conn: sqlite3.Connection, name: str) -> None:
    conn.executescript((MIGRATIONS / name).read_text(encoding="utf-8"))


def test_expiry_migration_is_safe_on_existing_engine_schema_and_freezes_active_rows():
    conn = sqlite3.connect(":memory:")
    try:
        # The live D1 already has the engine schema but no d1_migrations ledger.
        # Wrangler's first migration pass will therefore encounter 0001/0002 again.
        apply(conn, "0001_adnani_engine.sql")
        apply(conn, "0002_alerts.sql")

        conn.execute(
            "INSERT INTO af_settings(key,value) VALUES ('signal_expiry_bars','12')"
        )
        rows = [
            ("ACTIVE-1", "XBTUSDTM", "1h", "ACTIVE", 1_000_000),
            ("TP1-OPEN-1", "ETHUSDTM", "1h", "TP1_OPEN", 2_000_000),
            ("CLOSED-1", "SOLUSDTM", "1h", "SL", 3_000_000),
        ]
        for signal_id, symbol, timeframe, status, bar_time in rows:
            conn.execute(
                """INSERT INTO af_signals
                   (id,symbol,timeframe,direction,entry,stop_loss,tp1,tp2,rr,
                    setup_score,quality,bar_time,status)
                   VALUES (?,?,?,'LONG',100,90,110,120,1,50,'A',?,?)""",
                (signal_id, symbol, timeframe, bar_time, status),
            )

        # Re-running the initial migrations must be harmless on the existing schema.
        apply(conn, "0001_adnani_engine.sql")
        apply(conn, "0002_alerts.sql")

        apply(conn, "0004_signal_expiry_snapshot.sql")

        active = conn.execute(
            "SELECT expiry_bars,valid_until FROM af_signals WHERE id='ACTIVE-1'"
        ).fetchone()
        tp1_open = conn.execute(
            "SELECT expiry_bars,valid_until FROM af_signals WHERE id='TP1-OPEN-1'"
        ).fetchone()
        closed = conn.execute(
            "SELECT expiry_bars,valid_until FROM af_signals WHERE id='CLOSED-1'"
        ).fetchone()

        assert active == (12, 1_000_000 + 13 * 3_600_000)
        assert tp1_open == (12, 2_000_000 + 13 * 3_600_000)
        assert closed == (None, None)

        # Expiry is immutable, while normal lifecycle updates remain permitted.
        with pytest.raises(sqlite3.IntegrityError, match="signal expiry is immutable"):
            conn.execute(
                "UPDATE af_signals SET expiry_bars=24 WHERE id='ACTIVE-1'"
            )
        conn.execute(
            "UPDATE af_signals SET status='EXPIRED',result_r=0,closed_at='2026-12-16T00:00:00Z' "
            "WHERE id='ACTIVE-1'"
        )
        assert conn.execute(
            "SELECT status,expiry_bars FROM af_signals WHERE id='ACTIVE-1'"
        ).fetchone() == ("EXPIRED", 12)
    finally:
        conn.close()
