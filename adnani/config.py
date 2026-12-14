"""Runtime configuration loaded from environment / .env (never from code)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        if key.startswith("export "):
            key = key[7:].strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
            val = val[1:-1]
        values[key] = val
    return values


def load_dotenv(path: Path) -> None:
    """Load .env without overriding variables that are already set."""
    for k, v in _parse_env_file(path).items():
        os.environ.setdefault(k, v)


def _ids(raw: str) -> set[int]:
    out: set[int] = set()
    for part in raw.replace(";", ",").split(","):
        part = part.strip()
        if part.lstrip("-").isdigit():
            out.add(int(part))
    return out


@dataclass
class Config:
    home: Path
    db_path: Path
    log_dir: Path
    backup_dir: Path
    telegram_token: str = ""
    telegram_admin_ids: set[int] = field(default_factory=set)
    telegram_signal_chat_ids: set[int] = field(default_factory=set)
    dashboard_host: str = "127.0.0.1"
    dashboard_port: int = 8080
    dashboard_password: str = ""
    dashboard_secret_key: str = ""
    log_level: str = "INFO"

    @classmethod
    def load(cls, home: str | os.PathLike | None = None) -> "Config":
        base = Path(home or os.environ.get("ADNANI_HOME") or Path.cwd()).expanduser().resolve()
        load_dotenv(base / ".env")
        db = Path(os.environ.get("ADNANI_DB_PATH") or base / "instance" / "adnani_futures.db").expanduser()
        cfg = cls(
            home=base,
            db_path=db,
            log_dir=base / "logs",
            backup_dir=db.parent / "backups",
            telegram_token=os.environ.get("TELEGRAM_BOT_TOKEN", "").strip(),
            telegram_admin_ids=_ids(os.environ.get("TELEGRAM_ADMIN_IDS", "")),
            telegram_signal_chat_ids=_ids(os.environ.get("TELEGRAM_SIGNAL_CHAT_IDS", "")),
            dashboard_host=os.environ.get("DASHBOARD_HOST", "127.0.0.1").strip() or "127.0.0.1",
            dashboard_port=int(os.environ.get("DASHBOARD_PORT", "8080") or 8080),
            dashboard_password=os.environ.get("DASHBOARD_PASSWORD", ""),
            dashboard_secret_key=os.environ.get("DASHBOARD_SECRET_KEY", ""),
            log_level=os.environ.get("LOG_LEVEL", "INFO").upper(),
        )
        return cfg

    def ensure_dirs(self) -> None:
        for d in (self.db_path.parent, self.log_dir, self.backup_dir):
            d.mkdir(parents=True, exist_ok=True)

    def problems(self) -> list[str]:
        """Human readable configuration problems (no secret values are included)."""
        p = []
        if not self.telegram_token:
            p.append("TELEGRAM_BOT_TOKEN is not set (Telegram bot disabled)")
        if self.telegram_token and not self.telegram_admin_ids:
            p.append("TELEGRAM_ADMIN_IDS is empty (no one can run admin commands)")
        if len(self.dashboard_password) < 10:
            p.append("DASHBOARD_PASSWORD missing or shorter than 10 chars (dashboard login disabled)")
        if len(self.dashboard_secret_key) < 32:
            p.append("DASHBOARD_SECRET_KEY missing or shorter than 32 chars (dashboard disabled)")
        return p
