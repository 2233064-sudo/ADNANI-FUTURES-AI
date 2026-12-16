from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "cloudflare" / "migrations"


def apply(conn: sqlite3.Connection, name: str) -> None:
    conn.executescript((MIGRATIONS / name).read_text(encoding="utf-8"))


def test_archive_migration_and_closed_only_archive_are_idempotent_and_audited():
    conn = sqlite3.connect(":memory:")
    try:
        apply(conn, "0001_adnani_engine.sql")
        apply(conn, "0002_alerts.sql")

        signals = [
            ("ACTIVE-1", "XBTUSDTM", "ACTIVE", 1_000_000),
            ("TP1-OPEN-1", "ETHUSDTM", "TP1_OPEN", 2_000_000),
            ("CLOSED-SL-1", "SOLUSDTM", "SL", 3_000_000),
            ("CLOSED-TP-1", "BNBUSDTM", "TP1_TP2", 4_000_000),
        ]
        for signal_id, symbol, status, bar_time in signals:
            conn.execute(
                """INSERT INTO af_signals
                   (id,symbol,timeframe,direction,entry,stop_loss,tp1,tp2,rr,
                    setup_score,quality,bar_time,status,result_r)
                   VALUES (?,?, '1h','LONG',100,90,110,120,1,50,'A',?,?,0)""",
                (signal_id, symbol, bar_time, status),
            )

        apply(conn, "0003_signal_archive.sql")

        archive_sql = (
            "INSERT OR IGNORE INTO af_signal_archive(signal_id,archived_by) "
            "SELECT s.id,? FROM af_signals s "
            "WHERE s.status NOT IN ('ACTIVE','TP1_OPEN') "
            "AND NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id)"
        )
        audit_sql = (
            "INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) "
            "SELECT 'signal_archive','all',NULL,json_object('archived_count',changes()),? "
            "WHERE changes()>0"
        )

        conn.execute(archive_sql, ("admin-1",))
        conn.execute(audit_sql, ("admin-1",))
        assert conn.execute(
            "SELECT signal_id FROM af_signal_archive ORDER BY signal_id"
        ).fetchall() == [("CLOSED-SL-1",), ("CLOSED-TP-1",)]
        assert conn.execute(
            "SELECT COUNT(*) FROM af_settings_audit WHERE kind='signal_archive'"
        ).fetchone()[0] == 1

        # A second clear is a no-op and must not create another audit event.
        conn.execute(archive_sql, ("admin-1",))
        conn.execute(audit_sql, ("admin-1",))
        assert conn.execute(
            "SELECT COUNT(*) FROM af_signal_archive"
        ).fetchone()[0] == 2
        assert conn.execute(
            "SELECT COUNT(*) FROM af_settings_audit WHERE kind='signal_archive'"
        ).fetchone()[0] == 1

        # Archive is soft: original signals and performance records remain intact.
        assert conn.execute("SELECT COUNT(*) FROM af_signals").fetchone()[0] == 4
        assert conn.execute(
            "SELECT SUM(result_r) FROM af_signals WHERE result_r IS NOT NULL"
        ).fetchone()[0] == 0
        assert conn.execute(
            "SELECT COUNT(*) FROM af_signals s WHERE s.status IN ('ACTIVE','TP1_OPEN') "
            "AND NOT EXISTS (SELECT 1 FROM af_signal_archive a WHERE a.signal_id=s.id)"
        ).fetchone()[0] == 2
    finally:
        conn.close()
