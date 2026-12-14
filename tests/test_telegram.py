import logging

import pytest

from adnani.telegram.bot import TelegramBot

from .conftest import FakeClient

ADMIN, VIEWER, STRANGER = 111, 222, 333
TOKEN = "123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789"


class FakeHTTP:
    def __init__(self):
        self.sent = []

    def post(self, url, json=None, timeout=None):
        self.sent.append((url, json))

        class R:
            def json(self_inner):
                return {"ok": True, "result": []}
        return R()


@pytest.fixture
def bot(dbp, real):
    b = TelegramBot(TOKEN, dbp, {ADMIN}, set(), client=FakeClient(real), session=FakeHTTP())
    b.execute(ADMIN, "adduser", [str(VIEWER), "viewer"])
    return b


def test_token_required(dbp):
    with pytest.raises(ValueError):
        TelegramBot("", dbp, set())


def test_stranger_denied(bot):
    assert "دسترسی ندارید" in bot.execute(STRANGER, "status", [])
    assert str(STRANGER) in bot.execute(STRANGER, "start", [])


def test_viewer_read_only(bot):
    assert "وضعیت" in bot.execute(VIEWER, "status", [])
    for cmd, args in [("disable", ["ema"]), ("pause", []), ("settings", ["set", "min_score", "10"]), ("symbols", ["add", "ETHUSDTM"]), ("adduser", ["5"])]:
        assert "فقط برای مدیر" in bot.execute(VIEWER, cmd, args)


@pytest.mark.parametrize("cmd", ["start", "help", "status", "signals", "active", "performance", "settings", "filters", "symbols", "timeframes", "errors", "users"])
def test_admin_read_commands(bot, cmd):
    out = bot.execute(ADMIN, cmd, [])
    assert out and "خطای داخلی" not in out


def test_enable_disable_set_reset(bot):
    assert "غیرفعال" in bot.execute(ADMIN, "disable", ["rsi"])
    assert bot.store.get_filter("rsi")["enabled"] is False
    assert "فعال شد" in bot.execute(ADMIN, "enable", ["rsi"])
    assert "period = 21" in bot.execute(ADMIN, "set", ["rsi", "period", "21"])
    assert "❌" in bot.execute(ADMIN, "set", ["rsi", "period", "-5"])
    assert "❌" in bot.execute(ADMIN, "enable", ["nonexistent"])
    bot.execute(ADMIN, "reset", ["rsi"])
    assert bot.store.get_filter("rsi")["params"]["period"] == 14
    audit = bot.store.audit_log()
    assert audit[0]["actor"].startswith(f"telegram:{ADMIN}")


def test_pause_resume_symbols_timeframes(bot):
    bot.execute(ADMIN, "pause", [])
    assert bot.store.get("paused") is True
    bot.execute(ADMIN, "resume", [])
    assert bot.store.get("paused") is False
    assert "ETHUSDTM" in bot.execute(ADMIN, "symbols", ["set", "XBTUSDTM", "ETHUSDTM"])
    assert "❌" in bot.execute(ADMIN, "symbols", ["add", "FAKECOINUSDTM"])
    assert "15m" in bot.execute(ADMIN, "timeframes", ["set", "15m", "1h"])
    assert "❌" in bot.execute(ADMIN, "timeframes", ["set", "7h"])
    assert "min_score = 33.0" in bot.execute(ADMIN, "settings", ["set", "min_score", "33"])


def test_persian_aliases():
    assert TelegramBot.parse("وضعیت") == ("status", [])
    assert TelegramBot.parse("سیگنال‌ها") == ("signals", [])
    assert TelegramBot.parse("فیلترها") == ("filters", [])
    assert TelegramBot.parse("/enable@AdnaniBot ema") == ("enable", ["ema"])
    assert TelegramBot.parse("hello") == ("", [])


def test_handle_update_sends_reply(bot):
    bot.handle_update({"update_id": 1, "message": {"from": {"id": ADMIN}, "chat": {"id": ADMIN}, "text": "/status"}})
    url, body = bot.http.sent[-1]
    assert url.endswith("/sendMessage") and body["chat_id"] == ADMIN and body["parse_mode"] == "HTML"


def test_rate_limit(bot):
    for _ in range(20):
        bot.execute(ADMIN, "help", [])
    assert "Rate limit" in bot.execute(ADMIN, "help", [])


def test_user_management(bot):
    assert "اضافه شد" in bot.execute(ADMIN, "adduser", ["444", "admin"])
    assert bot.role(444) == "admin"
    assert "❌" in bot.execute(ADMIN, "removeuser", [str(ADMIN)])
    bot.execute(ADMIN, "removeuser", ["444"])
    assert bot.role(444) is None


def test_token_never_logged(caplog, dbp, real):
    from adnani.logging_setup import RedactFilter

    class Boom:
        def post(self, *a, **k):
            import requests
            raise requests.ConnectionError(f"failed https://api.telegram.org/bot{TOKEN}/getMe")
    b = TelegramBot(TOKEN, dbp, {ADMIN}, client=FakeClient(real), session=Boom())
    with caplog.at_level(logging.WARNING):
        b._call("getMe")
    assert TOKEN not in caplog.text
    rec = logging.LogRecord("x", logging.INFO, "", 0, f"url bot{TOKEN}/x", None, None)
    RedactFilter().filter(rec)
    assert TOKEN.split(":")[1] not in rec.getMessage()


def test_long_message_chunked(bot):
    bot.send(1, "x" * 9000)
    assert len([s for s in bot.http.sent if s[0].endswith("sendMessage")]) == 3


def test_claim_code_makes_first_user_admin(dbp, real, tmp_path):
    b = TelegramBot(TOKEN, dbp, set(), client=FakeClient(real), session=FakeHTTP())
    f = tmp_path / "claim.txt"
    code = b.prepare_claim(f)
    assert code and f.read_text().strip() == code
    assert "دسترسی ندارید" in b.execute(STRANGER, "start", ["WRONG123"])
    assert b.role(STRANGER) is None
    assert "مدیر" in b.execute(STRANGER, "start", [code.lower()])
    assert b.role(STRANGER) == "admin" and not f.exists()
    # code is single-use
    assert "دسترسی ندارید" in b.execute(444, "start", [code])
    assert b.admin_ids() == {STRANGER}
    b.broadcast("hi")
    assert b.http.sent[-1][1]["chat_id"] == STRANGER
    # no new code once an admin exists
    assert b.prepare_claim() is None


def test_no_claim_when_env_admin(bot):
    assert bot.prepare_claim() is None
