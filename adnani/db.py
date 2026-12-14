"""SQLite access layer, migrations and backups.

All SQL uses bound parameters (no string formatting of user input) to
prevent SQL injection.
"""
from __future__ import annotations

import json
import logging
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

log = logging.getLogger(__name__)
MIGRATIONS_DIR = Path(__file__).parent / "migrations"


@contextmanager
def connect(db_path: Path | str) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(db_path), timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=30000")
        if str(db_path) != ":memory:":
            conn.execute("PRAGMA journal_mode=WAL")
        yield conn
    finally:
        conn.close()


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")


def _migrations() -> list[tuple[int, str, Path]]:
    out = []
    for p in sorted(MIGRATIONS_DIR.glob("*.sql")):
        num = int(p.name.split("_", 1)[0])
        out.append((num, p.stem, p))
    return out


def pending_migrations(db_path: Path) -> list[int]:
    with connect(db_path) as conn:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL,"
            " applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))"
        )
        done = {r[0] for r in conn.execute("SELECT version FROM schema_migrations")}
    return [n for n, _, _ in _migrations() if n not in done]


def migrate(db_path: Path, backup_dir: Path | None = None) -> list[int]:
    """Apply pending migrations. Takes a backup first if the DB already has data."""
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    existed = db_path.exists() and db_path.stat().st_size > 0
    pend = pending_migrations(db_path)
    if not pend:
        return []
    if existed and backup_dir is not None:
        backup(db_path, backup_dir, tag="pre-migrate")
    applied = []
    with connect(db_path) as conn:
        for num, name, path in _migrations():
            if num not in pend:
                continue
            sql = path.read_text(encoding="utf-8")
            conn.execute("BEGIN IMMEDIATE")
            try:
                for stmt in _split_sql(sql):
                    conn.execute(stmt)
                conn.execute("INSERT INTO schema_migrations(version, name) VALUES (?,?)", (num, name))
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            applied.append(num)
            log.info("applied migration %s", name)
    return applied


def _split_sql(sql: str) -> list[str]:
    """Split a migration into statements, keeping trigger bodies intact."""
    stmts, buf = [], []
    for line in sql.splitlines():
        if line.strip().startswith("--") and not buf:
            continue
        buf.append(line)
        joined = "\n".join(buf).strip()
        if joined.endswith(";") and sqlite3.complete_statement(joined):
            stmts.append(joined)
            buf = []
    tail = "\n".join(buf).strip()
    if tail:
        stmts.append(tail)
    return stmts


def backup(db_path: Path, backup_dir: Path, tag: str = "manual", keep: int = 30) -> Path:
    """Online, consistent backup using the SQLite backup API."""
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dest = backup_dir / f"adnani_futures_{stamp}_{tag}.db"
    src = sqlite3.connect(str(db_path))
    dst = sqlite3.connect(str(dest))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    files = sorted(backup_dir.glob("adnani_futures_*.db"))
    for old in files[:-keep]:
        try:
            old.unlink()
        except OSError:
            pass
    log.info("database backup written: %s", dest.name)
    return dest


def heartbeat(db_path: Path, component: str, status: str = "ok", detail: str = "") -> None:
    with connect(db_path) as conn:
        conn.execute(
            "INSERT INTO heartbeats(component,status,detail,updated_at) VALUES (?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
            " ON CONFLICT(component) DO UPDATE SET status=excluded.status, detail=excluded.detail, updated_at=excluded.updated_at",
            (component, status, detail[:1000]),
        )


def status(db_path: Path) -> dict[str, Any]:
    info: dict[str, Any] = {"path": str(db_path), "exists": Path(db_path).exists()}
    if not info["exists"]:
        return info
    info["size_bytes"] = Path(db_path).stat().st_size
    with connect(db_path) as conn:
        info["integrity"] = conn.execute("PRAGMA quick_check").fetchone()[0]
        info["migrations"] = [dict(r) for r in conn.execute("SELECT version,name,applied_at FROM schema_migrations ORDER BY version")]
        counts = {}
        for t in ("signals", "candles", "funding_rates", "scan_log", "backtest_runs", "settings_audit", "system_logs", "telegram_users"):
            counts[t] = conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]  # table names are constants
        info["row_counts"] = counts
    return info


def dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), default=str)


def now_ms() -> int:
    return int(time.time() * 1000)
