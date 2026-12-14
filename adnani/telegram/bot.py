"""Telegram command centre (Bot API over HTTPS long polling - no webhook to expose).

Access control:
  * admins  = TELEGRAM_ADMIN_IDS (env) + users stored with role 'admin'
  * viewers = users stored with role 'viewer' (read-only commands)
  * everyone else is refused; the token is read from the environment only.
"""
from __future__ import annotations

import hmac
import html
import os
import logging
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Callable

import requests

from .. import db as dbm
from ..backtest import runner
from ..backtest.metrics import metrics as calc_metrics
from ..engine import service
from ..exchange.kucoin import TIMEFRAMES, KuCoinFuturesClient
from ..filters import REGISTRY
from ..formatting import fmt_price, signal_message, signal_update_message
from ..settings_store import GLOBAL_SCHEMA, ConflictError, SettingsStore

log = logging.getLogger(__name__)
API = "https://api.telegram.org"

ADMIN, VIEWER = "admin", "viewer"

# Persian keyword aliases (Telegram slash-commands must be latin)
FA_ALIASES = {
    "شروع": "start", "راهنما": "help", "کمک": "help", "وضعیت": "status", "سیگنال": "signals", "سیگنال‌ها": "signals",
    "سیگنالها": "signals", "فعال": "active", "عملکرد": "performance", "بکتست": "backtest", "بک‌تست": "backtest",
    "تنظیمات": "settings", "فیلترها": "filters", "فیلتر": "filter", "روشن": "enable", "خاموش": "disable",
    "نمادها": "symbols", "تایم‌فریم": "timeframes", "تایمفریم": "timeframes", "توقف": "pause", "ادامه": "resume",
    "خطاها": "errors", "کاربران": "users",
}

HELP_TEXT = """<b>ADNANI FUTURES AI</b> – ربات سیگنال پژوهشی KuCoin USDT-M Futures
⚠️ فقط سیگنال پژوهشی؛ هیچ سفارش واقعی ارسال نمی‌شود.

<b>عمومی / General</b>
/status – وضعیت سیستم
/signals – آخرین سیگنال‌ها
/active – سیگنال‌های فعال
/signal ID – جزئیات یک سیگنال
/performance – عملکرد (فوروارد تست + آخرین بک‌تست‌ها)
/filters – وضعیت همه فیلترها
/filter ID – پارامترها و آخرین ارزیابی یک فیلتر
/symbols – نمادها   /timeframes – تایم‌فریم‌ها
/settings – تنظیمات موتور و ریسک

<b>مدیر / Admin</b>
/enable ID   /disable ID – روشن/خاموش فیلتر
/set ID param value – تغییر پارامتر فیلتر
/reset ID|all – بازگشت به پیش‌فرض
/settings set key value – تغییر تنظیم سراسری
/symbols add|remove|set XBTUSDTM ...
/timeframes set 1h 4h
/pause   /resume – توقف/ادامه اسکن
/backtest SYMBOL TF DAYS [wf] – اجرای بک‌تست
/errors – آخرین خطاها
/users  /adduser ID [admin|viewer]  /removeuser ID

کلمات فارسی هم کار می‌کنند: وضعیت، سیگنال‌ها، فعال، عملکرد، فیلترها، توقف، ادامه، راهنما"""

ADMIN_CMDS = {"enable", "disable", "set", "reset", "pause", "resume", "backtest", "errors", "users", "adduser", "removeuser"}


class TelegramBot:
    def __init__(self, token: str, db_path: Path, admin_ids: set[int], broadcast_ids: set[int] | None = None,
                 client: KuCoinFuturesClient | None = None, session: requests.Session | None = None,
                 scanner_status: Callable[[], dict] | None = None):
        if not token:
            raise ValueError("TELEGRAM_BOT_TOKEN missing")
        self._token = token
        self.db_path = Path(db_path)
        self.env_admins = set(admin_ids)
        self.broadcast_ids = set(broadcast_ids or set())
        self.store = SettingsStore(self.db_path)
        self.client = client or KuCoinFuturesClient()
        self.http = session or requests.Session()
        self.scanner_status = scanner_status
        self.offset = 0
        self.stop_event = threading.Event()
        self._rate: dict[int, deque] = defaultdict(deque)
        self.started = time.time()
        self.claim_code: str | None = None
        self.claim_file: Path | None = None

    # ------------------------------------------------------------ first-admin claim
    def has_admin(self) -> bool:
        if self.env_admins:
            return True
        with dbm.connect(self.db_path) as conn:
            return conn.execute("SELECT 1 FROM telegram_users WHERE role='admin' LIMIT 1").fetchone() is not None

    def admin_ids(self) -> set[int]:
        with dbm.connect(self.db_path) as conn:
            db_admins = {int(r[0]) for r in conn.execute("SELECT user_id FROM telegram_users WHERE role='admin'")}
        return self.env_admins | db_admins

    def prepare_claim(self, claim_file: Path | None = None) -> str | None:
        """If no admin exists yet, create a one-time code. The first user who sends
        /start <code> becomes admin. The code is only shown locally (console + file)."""
        if self.has_admin():
            return None
        import secrets
        self.claim_code = secrets.token_hex(4).upper()
        if claim_file:
            claim_file.parent.mkdir(parents=True, exist_ok=True)
            claim_file.write_text(self.claim_code + "\n")
            try:
                os.chmod(claim_file, 0o600)
            except OSError:
                pass
            self.claim_file = claim_file
        return self.claim_code

    def _try_claim(self, uid: int, args: list[str], username: str | None) -> str | None:
        if not self.claim_code or not args or self.has_admin():
            return None
        if not hmac.compare_digest(args[0].strip().upper().encode(), self.claim_code.encode()):
            return None
        with dbm.connect(self.db_path) as c0, dbm.transaction(c0) as conn:
            if conn.execute("SELECT 1 FROM telegram_users WHERE role='admin'").fetchone():
                return None  # someone else claimed first
            conn.execute("INSERT OR REPLACE INTO telegram_users(user_id, username, role, added_by) VALUES (?,?,?,?)",
                         (uid, username, ADMIN, "claim-code"))
            conn.execute("INSERT INTO settings_audit(scope,key,old_value,new_value,actor) VALUES ('user',?,NULL,'admin (claim code)',?)",
                         (str(uid), f"telegram:{uid}"))
        self.claim_code = None
        if self.claim_file:
            try:
                self.claim_file.unlink()
            except OSError:
                pass
        log.info("telegram admin claimed by user %s", uid)
        return ("✅ شما مدیر این ربات شدید. سیگنال‌ها و هشدارها برای شما ارسال می‌شود.\n"
                "You are now the admin. Signals and alerts will be sent to you.\n\n" + HELP_TEXT)

    # ------------------------------------------------------------ HTTP
    def _call(self, method: str, **params):
        url = f"{API}/bot{self._token}/{method}"
        try:
            r = self.http.post(url, json=params, timeout=params.get("timeout", 0) + 15)
            data = r.json()
        except (requests.RequestException, ValueError) as e:
            # never log the URL (it contains the token)
            log.warning("telegram %s failed: %s", method, type(e).__name__)
            return None
        if not data.get("ok"):
            log.warning("telegram %s error: %s", method, data.get("description"))
            return None
        return data.get("result")

    def send(self, chat_id: int, text: str) -> None:
        for i in range(0, len(text), 3900):
            self._call("sendMessage", chat_id=chat_id, text=text[i:i + 3900], parse_mode="HTML",
                       disable_web_page_preview=True)

    def broadcast(self, text: str) -> None:
        targets = self.broadcast_ids or self.admin_ids()
        for cid in targets:
            self.send(cid, text)

    # notifier hooks for the scanner
    def notify_signal(self, sig: dict) -> None:
        self.broadcast(signal_message(sig))

    def notify_update(self, sig: dict) -> None:
        self.broadcast(signal_update_message(sig))

    def notify_error(self, msg: str) -> None:
        for cid in self.admin_ids():
            self.send(cid, f"⚠️ خطا / Error:\n<code>{html.escape(msg[:500])}</code>")

    # ------------------------------------------------------------ access
    def role(self, user_id: int) -> str | None:
        if user_id in self.env_admins:
            return ADMIN
        with dbm.connect(self.db_path) as conn:
            r = conn.execute("SELECT role FROM telegram_users WHERE user_id=?", (user_id,)).fetchone()
        return r[0] if r else None

    def _rate_ok(self, uid: int, limit: int = 20, window: float = 60) -> bool:
        q = self._rate[uid]
        now = time.monotonic()
        while q and now - q[0] > window:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True

    # ------------------------------------------------------------ dispatch
    @staticmethod
    def parse(text: str) -> tuple[str, list[str]]:
        text = (text or "").strip()
        if not text:
            return "", []
        parts = text.split()
        head = parts[0]
        if head.startswith("/"):
            cmd = head[1:].split("@", 1)[0].lower()
        else:
            cmd = FA_ALIASES.get(head) or FA_ALIASES.get(head.replace("\u200c", ""), "")
        return cmd, parts[1:]

    def handle_update(self, upd: dict) -> str | None:
        msg = upd.get("message") or upd.get("edited_message")
        if not msg or "text" not in msg:
            return None
        uid = int(msg.get("from", {}).get("id", 0))
        chat = int(msg["chat"]["id"])
        cmd, args = self.parse(msg["text"])
        if not cmd:
            return None
        reply = self.execute(uid, cmd, args, msg.get("from", {}).get("username"))
        if reply:
            self.send(chat, reply)
        return reply

    def execute(self, uid: int, cmd: str, args: list[str], username: str | None = None) -> str:
        role = self.role(uid)
        if cmd == "start" and role is None:
            claimed = self._try_claim(uid, args, username)
            if claimed:
                return claimed
        if cmd in ("start", "help") and role is None:
            return f"⛔️ دسترسی ندارید. شناسه شما: <code>{uid}</code>\nAccess denied – ask an admin to /adduser {uid}"
        if role is None:
            return "⛔️ دسترسی ندارید / Access denied."
        if not self._rate_ok(uid):
            return "⏳ درخواست‌های زیاد؛ کمی صبر کنید / Rate limit exceeded."
        if cmd in ADMIN_CMDS or (cmd in ("settings", "symbols", "timeframes") and args):
            if role != ADMIN:
                return "⛔️ این دستور فقط برای مدیر است / Admin only."
        handler = getattr(self, f"cmd_{cmd}", None)
        if handler is None:
            return "❓ دستور ناشناخته. /help"
        actor = f"telegram:{uid}" + (f"@{username}" if username else "")
        try:
            return handler(args, actor)
        except (ValueError, ConflictError) as e:
            return f"❌ {html.escape(str(e))}"
        except runner.Busy as e:
            return f"⏳ {html.escape(str(e))}"
        except Exception as e:
            log.exception("command %s failed", cmd)
            return f"❌ خطای داخلی / internal error: {type(e).__name__}"

    # ------------------------------------------------------------ commands
    def cmd_start(self, args, actor):
        return HELP_TEXT

    cmd_help = cmd_start

    def cmd_status(self, args, actor):
        s = self.store.all()
        port = service.portfolio(self.db_path)
        with dbm.connect(self.db_path) as conn:
            hb = {r[0]: (r[1], r[3]) for r in conn.execute("SELECT component,status,detail,updated_at FROM heartbeats")}
            last_scan = conn.execute("SELECT created_at FROM scan_log ORDER BY id DESC LIMIT 1").fetchone()
        enabled = sum(1 for f in self.store.filters().values() if f["enabled"])
        sc = hb.get("scanner", ("unknown", "-"))
        return "\n".join([
            "<b>📊 وضعیت سیستم / System status</b>",
            f"اسکنر: {'⏸ متوقف (paused)' if s['paused'] else '▶️ فعال (running)'} – {sc[0]} @ {sc[1]}",
            f"آخرین اسکن: {last_scan[0] if last_scan else '-'}",
            f"نمادها: {', '.join(s['symbols'])}",
            f"تایم‌فریم‌ها: {', '.join(s['timeframes'])}",
            f"فیلترهای فعال: {enabled}/{len(REGISTRY)}",
            f"سیگنال‌های فعال: {port.active}/{s['max_concurrent']}",
            f"امروز: {port.today_r:+.2f}R | افت فعلی: {port.drawdown_r:.2f}R",
            f"API KuCoin: {'OK' if self.client.last_error is None else html.escape(self.client.last_error[:120])}",
            "حالت: فقط پژوهشی – بدون سفارش واقعی",
        ])

    def _sig_line(self, s: dict) -> str:
        icon = "🟢⬆️" if s["direction"] == "LONG" else "🔴⬇️"
        r = f" {s['result_r']:+.2f}R" if s.get("result_r") is not None else ""
        return (f"{icon} <b>{s['symbol']}</b> {s['timeframe']} | E {fmt_price(s['entry'])} SL {fmt_price(s['stop_loss'])} "
                f"TP1 {fmt_price(s['tp1'])} | {s['status']}{r}\n<code>{s['id']}</code>")

    def cmd_signals(self, args, actor):
        rows = service.recent_signals(self.db_path, 10)
        return "<b>آخرین سیگنال‌ها / Latest signals</b>\n\n" + ("\n\n".join(map(self._sig_line, rows)) or "هنوز سیگنالی صادر نشده.")

    def cmd_active(self, args, actor):
        rows = service.active_signals(self.db_path)
        return "<b>سیگنال‌های فعال / Active</b>\n\n" + ("\n\n".join(map(self._sig_line, rows)) or "سیگنال فعالی وجود ندارد.")

    def cmd_signal(self, args, actor):
        if not args:
            raise ValueError("usage: /signal SIGNAL_ID")
        s = service.get_signal(self.db_path, args[0][:80])
        if not s:
            raise ValueError("signal not found")
        return signal_message(s) + f"\n\nStatus: {s['status']}" + (f" | Result {s['result_r']:+.2f}R" if s.get("result_r") is not None else "")

    def cmd_performance(self, args, actor):
        fw = service.forward_performance(self.db_path)
        m = calc_metrics([{"result_r": r} for r in fw])
        lines = ["<b>📈 عملکرد / Performance</b>", "", "<b>Forward test (live research signals)</b>"]
        if m["total_trades"]:
            lines.append(f"Trades {m['total_trades']} | Win {m['win_rate']:.0%} | PF {m['profit_factor']} | Net {m['net_r']:+.2f}R | MDD {m['max_drawdown_r']:.2f}R")
        else:
            lines.append("هنوز سیگنال بسته‌شده‌ای وجود ندارد.")
        lines += ["", "<b>Latest backtests (historical simulation, not live results)</b>"]
        for r in runner.list_runs(self.db_path, 8):
            mm = r["metrics"]
            wr = f"{mm['win_rate']:.0%}" if mm.get("win_rate") is not None else "-"
            lines.append(f"#{r['id']} {r['kind']} {r['symbol']} {r['timeframe']}: n={mm['total_trades']} win {wr} PF {mm.get('profit_factor')} exp {mm.get('expectancy_r')}R")
        return "\n".join(lines)

    def cmd_backtest(self, args, actor):
        if len(args) < 2:
            raise ValueError("usage: /backtest XBTUSDTM 1h 180 [wf]")
        sym, tf = args[0].upper(), args[1]
        days = int(args[2]) if len(args) > 2 and args[2].isdigit() else 180
        kind = "walkforward" if len(args) > 3 and args[3].lower() in ("wf", "walkforward") else "backtest"
        if tf not in TIMEFRAMES:
            raise ValueError("invalid timeframe")
        if not sym.endswith("USDTM") or not sym.isalnum():
            raise ValueError("invalid symbol")
        chat_ids = list(self.env_admins)

        def job():
            try:
                rep = runner.run_and_store(self.db_path, self.client, sym, tf, days, kind)
                m = rep["metrics"]
                wr = f"{m['win_rate']:.1%}" if m["win_rate"] is not None else "-"
                txt = (f"✅ <b>Backtest #{rep['run_id']}</b> {sym} {tf} {days}d ({kind})\n"
                       f"Trades {m['total_trades']} (W {m['winning_trades']} / L {m['losing_trades']}) | Win {wr}\n"
                       f"PF {m['profit_factor']} | Net {m['net_r']:+.2f}R ({m['net_profit_usdt']:+.0f} USDT)\n"
                       f"MDD {m['max_drawdown_r']:.2f}R | Exp {m['expectancy_r']}R | Sharpe {m['sharpe']}\n"
                       f"Long {m['long']['trades']} / {m['long']['net_r']:+.2f}R | Short {m['short']['trades']} / {m['short']['net_r']:+.2f}R")
                if kind == "walkforward":
                    txt += "\nFlags: " + html.escape("; ".join(rep["overfitting"]["flags"]) or "none")
                txt += "\n⚠️ شبیه‌سازی تاریخی است، نه عملکرد واقعی."
            except Exception as e:
                txt = f"❌ Backtest failed: {html.escape(str(e))}"
            for c in chat_ids:
                self.send(c, txt)

        threading.Thread(target=job, daemon=True, name="tg-backtest").start()
        return f"⏳ بک‌تست {sym} {tf} {days} روز ({kind}) شروع شد؛ نتیجه ارسال می‌شود."

    def cmd_filters(self, args, actor):
        lines = ["<b>🧩 فیلترها / Filters</b>"]
        last = self._last_eval()
        for fid, f in self.store.filters().items():
            ev = last.get(fid)
            st = f" | {ev['status']} {ev.get('contribution', 0):+.1f}" if ev else ""
            lines.append(f"{'✅' if f['enabled'] else '⛔️'} <code>{fid}</code> – {f['name_fa']} (w={f['params']['weight']}){st}")
        lines.append("\n/filter ID برای جزئیات | /enable ID | /disable ID")
        return "\n".join(lines)

    def _last_eval(self) -> dict:
        import json
        with dbm.connect(self.db_path) as conn:
            r = conn.execute("SELECT details FROM scan_log WHERE decision!='ERROR' ORDER BY id DESC LIMIT 1").fetchone()
        if not r:
            return {}
        return {x["filter_id"]: x for x in json.loads(r[0]).get("results", [])}

    def cmd_filter(self, args, actor):
        if not args:
            raise ValueError("usage: /filter ID")
        f = self.store.get_filter(args[0].lower())
        ev = self._last_eval().get(f["filter_id"])
        lines = [f"<b>{html.escape(f['name'])}</b> ({f['name_fa']}) – {'ON' if f['enabled'] else 'OFF'} v{f['version']}"]
        lines += [f"• {k} = <code>{v}</code>" for k, v in f["params"].items()]
        if ev:
            lines.append(f"\nLast: {ev['status']} vote {ev['vote']:+d} contrib {ev.get('contribution', 0):+.2f}\n{html.escape(ev['reason'])}")
        return "\n".join(lines)

    def cmd_enable(self, args, actor):
        return self._toggle(args, actor, True)

    def cmd_disable(self, args, actor):
        return self._toggle(args, actor, False)

    def _toggle(self, args, actor, on):
        if not args:
            raise ValueError("usage: /enable ID  (see /filters)")
        f = self.store.update_filter(args[0].lower(), actor, enabled=on)
        return f"{'✅ فعال شد' if on else '⛔️ غیرفعال شد'}: {f['name']}"

    def cmd_set(self, args, actor):
        if len(args) < 3:
            raise ValueError("usage: /set FILTER_ID param value")
        f = self.store.update_filter(args[0].lower(), actor, params={args[1]: " ".join(args[2:])})
        return f"✅ {f['name']}: {args[1]} = {f['params'][args[1]]}"

    def cmd_reset(self, args, actor):
        if not args:
            raise ValueError("usage: /reset FILTER_ID | all")
        if args[0].lower() == "all":
            self.store.reset_all(actor)
            return "♻️ همه فیلترها و تنظیمات موتور به پیش‌فرض برگشتند."
        f = self.store.reset_filter(args[0].lower(), actor)
        return f"♻️ {f['name']} به پیش‌فرض برگشت."

    def cmd_settings(self, args, actor):
        if args and args[0].lower() == "set":
            if len(args) < 3:
                raise ValueError("usage: /settings set key value")
            v = self.store.set(args[1], " ".join(args[2:]) if GLOBAL_SCHEMA.get(args[1], {}).get("type") != "list" else args[2:], actor)
            return f"✅ {args[1]} = {v}"
        s = self.store.all()
        return "<b>⚙️ تنظیمات / Settings</b>\n" + "\n".join(f"• {k} = <code>{html.escape(str(v))}</code>" for k, v in s.items())

    def cmd_symbols(self, args, actor):
        cur = self.store.get("symbols")
        if not args:
            return "نمادها: " + ", ".join(cur) + "\n/symbols add|remove|set SYMBOL ..."
        op, items = args[0].lower(), [a.upper() for a in args[1:]]
        if op in ("add", "remove", "set") and items:
            valid = set(self.client.usdt_perpetual_symbols())
            bad = [x for x in items if x not in valid] if op != "remove" else []
            if bad:
                raise ValueError(f"not an active KuCoin USDT-M perpetual: {', '.join(bad)}")
        if op == "add":
            new = cur + [x for x in items if x not in cur]
        elif op == "remove":
            new = [x for x in cur if x not in items]
        elif op == "set":
            new = items
        else:
            raise ValueError("usage: /symbols add|remove|set SYMBOL ...")
        return "✅ نمادها: " + ", ".join(self.store.set("symbols", new, actor))

    def cmd_timeframes(self, args, actor):
        if not args:
            return "تایم‌فریم‌ها: " + ", ".join(self.store.get("timeframes")) + f"\nمجاز: {', '.join(TIMEFRAMES)}\n/timeframes set 1h 4h"
        if args[0].lower() != "set" or len(args) < 2:
            raise ValueError("usage: /timeframes set 1h 4h")
        return "✅ تایم‌فریم‌ها: " + ", ".join(self.store.set("timeframes", args[1:], actor))

    def cmd_pause(self, args, actor):
        self.store.set("paused", True, actor)
        return "⏸ اسکن متوقف شد / Scanning paused."

    def cmd_resume(self, args, actor):
        self.store.set("paused", False, actor)
        return "▶️ اسکن ادامه یافت / Scanning resumed."

    def cmd_errors(self, args, actor):
        with dbm.connect(self.db_path) as conn:
            rows = conn.execute("SELECT level,message,created_at FROM system_logs ORDER BY id DESC LIMIT 10").fetchall()
        if not rows:
            return "✅ خطایی ثبت نشده."
        return "<b>⚠️ آخرین خطاها</b>\n" + "\n".join(f"{r[2][:19]} {r[0]}: <code>{html.escape(r[1][-300:])}</code>" for r in rows)

    def cmd_users(self, args, actor):
        with dbm.connect(self.db_path) as conn:
            rows = conn.execute("SELECT user_id,username,role FROM telegram_users ORDER BY role,user_id").fetchall()
        lines = ["<b>👥 کاربران / Users</b>"] + [f"• <code>{a}</code> admin (env)" for a in sorted(self.env_admins)]
        lines += [f"• <code>{r[0]}</code> {r[2]} {html.escape(r[1] or '')}" for r in rows]
        return "\n".join(lines)

    def cmd_adduser(self, args, actor):
        if not args or not args[0].lstrip("-").isdigit():
            raise ValueError("usage: /adduser USER_ID [admin|viewer]")
        role = (args[1].lower() if len(args) > 1 else VIEWER)
        if role not in (ADMIN, VIEWER):
            raise ValueError("role must be admin or viewer")
        uid = int(args[0])
        with dbm.connect(self.db_path) as conn:
            conn.execute("INSERT INTO telegram_users(user_id,role,added_by) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role",
                         (uid, role, actor))
            conn.execute("INSERT INTO settings_audit(scope,key,old_value,new_value,actor) VALUES ('user',?,NULL,?,?)", (str(uid), role, actor))
        return f"✅ کاربر {uid} با نقش {role} اضافه شد."

    def cmd_removeuser(self, args, actor):
        if not args or not args[0].lstrip("-").isdigit():
            raise ValueError("usage: /removeuser USER_ID")
        uid = int(args[0])
        if uid in self.env_admins:
            raise ValueError("env admins can only be removed from .env")
        with dbm.connect(self.db_path) as conn:
            n = conn.execute("DELETE FROM telegram_users WHERE user_id=?", (uid,)).rowcount
            conn.execute("INSERT INTO settings_audit(scope,key,old_value,new_value,actor) VALUES ('user',?,'removed',NULL,?)", (str(uid), actor))
        return "✅ حذف شد." if n else "کاربر پیدا نشد."

    # ------------------------------------------------------------ loop
    def loop(self) -> None:
        self._call("deleteWebhook", drop_pending_updates=False)
        me = self._call("getMe")
        log.info("telegram bot started as @%s", (me or {}).get("username"))
        if me:
            self._call("setMyCommands", commands=[{"command": c, "description": d} for c, d in [
                ("status", "وضعیت سیستم"), ("signals", "آخرین سیگنال‌ها"), ("active", "سیگنال‌های فعال"),
                ("performance", "عملکرد"), ("filters", "فیلترها"), ("settings", "تنظیمات"), ("symbols", "نمادها"),
                ("timeframes", "تایم‌فریم‌ها"), ("backtest", "بک‌تست"), ("pause", "توقف اسکن"), ("resume", "ادامه اسکن"),
                ("help", "راهنما")]])
        while not self.stop_event.is_set():
            updates = self._call("getUpdates", offset=self.offset, timeout=25, allowed_updates=["message"])
            if updates is None:
                self.stop_event.wait(5)
                continue
            for u in updates:
                self.offset = max(self.offset, int(u["update_id"]) + 1)
                try:
                    self.handle_update(u)
                except Exception:
                    log.exception("update handling failed")
            dbm.heartbeat(self.db_path, "telegram", "ok", f"offset {self.offset}")
