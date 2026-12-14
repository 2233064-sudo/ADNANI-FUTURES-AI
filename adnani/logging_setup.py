"""Standard logging: rotating file + console + DB error sink."""
from __future__ import annotations

import logging
import logging.handlers
import re
from pathlib import Path

_SECRET_RE = re.compile(r"(bot)\d{6,}:[A-Za-z0-9_-]{20,}")


class RedactFilter(logging.Filter):
    """Prevent Telegram bot tokens leaking into logs (they appear in API URLs)."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
        except Exception:  # pragma: no cover
            return True
        red = _SECRET_RE.sub(r"\1<redacted>", msg)
        if red != msg:
            record.msg, record.args = red, None
        return True


class DBErrorHandler(logging.Handler):
    def __init__(self, db_path: Path):
        super().__init__(level=logging.WARNING)
        self.db_path = db_path

    def emit(self, record: logging.LogRecord) -> None:
        try:
            from . import db as dbmod

            with dbmod.connect(self.db_path) as conn:
                conn.execute(
                    "INSERT INTO system_logs(level, logger, message) VALUES (?,?,?)",
                    (record.levelname, record.name, self.format(record)[:4000]),
                )
        except Exception:
            pass


def setup_logging(log_dir: Path, level: str = "INFO", db_path: Path | None = None) -> None:
    log_dir.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger()
    if getattr(root, "_adnani_configured", False):
        return
    root.setLevel(getattr(logging, level, logging.INFO))
    fmt = logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s")
    redact = RedactFilter()
    fh = logging.handlers.RotatingFileHandler(log_dir / "adnani.log", maxBytes=2_000_000, backupCount=5, encoding="utf-8")
    ch = logging.StreamHandler()
    handlers: list[logging.Handler] = [fh, ch]
    if db_path is not None:
        handlers.append(DBErrorHandler(db_path))
    for h in handlers:
        h.setFormatter(fmt)
        h.addFilter(redact)
        root.addHandler(h)
    logging.getLogger("urllib3").setLevel(logging.WARNING)
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    root._adnani_configured = True  # type: ignore[attr-defined]
