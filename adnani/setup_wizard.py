"""Interactive first-time setup:  python -m adnani setup

Asks for the Telegram bot token (hidden input), verifies it with Telegram getMe,
generates dashboard password/secret if missing and updates .env in place
(other lines are preserved, a timestamped backup of the old .env is kept, mode 600).
Nothing is printed except the bot username and the generated dashboard password."""
from __future__ import annotations

import getpass
import os
import re
import secrets
import shutil
import time
from pathlib import Path

import requests

TOKEN_RE = re.compile(r"^\d{5,12}:[A-Za-z0-9_-]{30,50}$")


def verify_token(token: str, session=None) -> str:
    """Return bot username or raise ValueError. The token never appears in errors."""
    if not TOKEN_RE.match(token):
        raise ValueError("token format looks wrong (expected 123456789:AA...)")
    http = session or requests
    try:
        data = http.get(f"https://api.telegram.org/bot{token}/getMe", timeout=15).json()
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"could not reach Telegram ({type(e).__name__})") from None
    if not data.get("ok"):
        raise ValueError(f"Telegram rejected the token: {data.get('description', 'unknown error')}")
    return data["result"].get("username", "?")


def update_env(path: Path, values: dict[str, str]) -> None:
    lines = path.read_text().splitlines() if path.exists() else []
    if path.exists():
        shutil.copy2(path, path.with_name(f".env.bak.{time.strftime('%Y%m%d%H%M%S')}"))
    seen = set()
    for i, line in enumerate(lines):
        m = re.match(r"^\s*([A-Z0-9_]+)\s*=", line)
        if m and m.group(1) in values:
            lines[i] = f"{m.group(1)}={values[m.group(1)]}"
            seen.add(m.group(1))
    lines += [f"{k}={v}" for k, v in values.items() if k not in seen]
    tmp = path.with_suffix(".tmp")
    tmp.write_text("\n".join(lines) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def run(home: Path, cfg, ask=getpass.getpass, out=print, session=None) -> int:
    env = home / ".env"
    if not env.exists() and (home / ".env.example").exists():
        shutil.copy2(home / ".env.example", env)
        os.chmod(env, 0o600)
    new: dict[str, str] = {}
    if cfg.telegram_token:
        out("Telegram token already configured – keeping it. / توکن قبلاً تنظیم شده است.")
    else:
        out("1) در تلگرام به @BotFather پیام دهید، /newbot بزنید و توکن را کپی کنید.")
        out("   Open @BotFather in Telegram, send /newbot, copy the token.")
        for _ in range(3):
            tok = ask("Telegram bot token (hidden / مخفی): ").strip()
            if not tok:
                out("skipped – bot stays disabled.")
                break
            try:
                name = verify_token(tok, session)
            except ValueError as e:
                out(f"❌ {e}")
                continue
            new["TELEGRAM_BOT_TOKEN"] = tok
            out(f"✅ token OK – bot @{name}")
            break
    if len(cfg.dashboard_secret_key) < 32:
        new["DASHBOARD_SECRET_KEY"] = secrets.token_hex(32)
    if len(cfg.dashboard_password) < 10:
        pw = secrets.token_urlsafe(12)
        new["DASHBOARD_PASSWORD"] = pw
        out(f"Dashboard password / رمز داشبورد: {pw}   (stored in .env)")
    if new:
        update_env(env, new)
        out(f".env updated ({', '.join(sorted(new))}).")
    out("2) اجرا / start:  bash scripts/start.sh")
    out("3) کد یک‌بارمصرف نمایش داده‌شده را با /start CODE به ربات بفرستید تا مدیر شوید.")
    out("   Send the one-time code shown at start-up as /start CODE to your bot to become admin.")
    return 0
