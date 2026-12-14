"""Process orchestration: scanner + Telegram bot + dashboard in one process."""
from __future__ import annotations

import logging
import signal
import threading

from . import db as dbm
from .config import Config
from .exchange.kucoin import KuCoinFuturesClient
from .logging_setup import setup_logging
from .scanner import Scanner
from .settings_store import SettingsStore

log = logging.getLogger(__name__)


def bootstrap(cfg: Config) -> None:
    cfg.ensure_dirs()
    dbm.migrate(cfg.db_path, cfg.backup_dir)
    SettingsStore(cfg.db_path).init_defaults()
    setup_logging(cfg.log_dir, cfg.log_level, cfg.db_path)


def run_all(cfg: Config, with_bot: bool = True, with_dashboard: bool = True, with_scanner: bool = True) -> None:
    bootstrap(cfg)
    for p in cfg.problems():
        log.warning("config: %s", p)
    client = KuCoinFuturesClient()
    scanner = Scanner(cfg.db_path, client)
    threads: list[threading.Thread] = []
    bot = None
    if with_bot and cfg.telegram_token:
        from .telegram.bot import TelegramBot
        bot = TelegramBot(cfg.telegram_token, cfg.db_path, cfg.telegram_admin_ids, cfg.telegram_signal_chat_ids, client)
        code = bot.prepare_claim(cfg.db_path.parent / "telegram_claim_code.txt")
        if code:
            msg = (f"\n{'=' * 60}\n  No Telegram admin yet. Open your bot in Telegram and send:\n\n"
                   f"      /start {code}\n\n  (هنوز مدیری ثبت نشده. در تلگرام به ربات بفرستید: /start {code})\n{'=' * 60}")
            print(msg, flush=True)
            log.warning("no Telegram admin configured - one-time claim code written to %s", bot.claim_file)
        scanner.on_signal.append(bot.notify_signal)
        scanner.on_update.append(bot.notify_update)
        scanner.on_error.append(bot.notify_error)
        threads.append(threading.Thread(target=bot.loop, name="telegram", daemon=True))
    if with_scanner:
        threads.append(threading.Thread(target=scanner.loop, name="scanner", daemon=True))
    if with_dashboard and len(cfg.dashboard_password) >= 10 and len(cfg.dashboard_secret_key) >= 32:
        from .dashboard.app import create_app
        app = create_app(cfg, client, scanner)
        from werkzeug.serving import make_server
        srv = make_server(cfg.dashboard_host, cfg.dashboard_port, app, threaded=True)
        threads.append(threading.Thread(target=srv.serve_forever, name="dashboard", daemon=True))
        log.info("dashboard on http://%s:%s", cfg.dashboard_host, cfg.dashboard_port)
    else:
        srv = None
    stop = threading.Event()

    def _stop(*_):
        log.info("shutting down")
        stop.set()
        scanner.stop_event.set()
        if bot:
            bot.stop_event.set()
        if srv:
            threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    for t in threads:
        t.start()
    dbm.heartbeat(cfg.db_path, "process", "ok", "started: " + ", ".join(t.name for t in threads))
    try:
        while not stop.wait(60):
            dbm.heartbeat(cfg.db_path, "process", "ok", "alive: " + ", ".join(t.name for t in threads if t.is_alive()))
            dead = [t.name for t in threads if not t.is_alive()]
            if dead:
                log.error("threads died: %s", dead)
    finally:
        dbm.heartbeat(cfg.db_path, "process", "stopped", "")
