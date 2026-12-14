import os
import stat

from adnani.config import Config
from adnani.setup_wizard import run, update_env, verify_token

GOOD = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQr"


class Resp:
    def __init__(self, ok):
        self.ok = ok

    def json(self):
        return {"ok": True, "result": {"username": "adnani_test_bot"}} if self.ok else {"ok": False, "description": "Unauthorized"}


class Sess:
    def __init__(self, ok=True):
        self.ok, self.urls = ok, []

    def get(self, url, timeout=None):
        self.urls.append(url)
        return Resp(self.ok)


def test_verify_token():
    assert verify_token(GOOD, Sess()) == "adnani_test_bot"
    for bad in ("", "abc", "123:short"):
        try:
            verify_token(bad, Sess())
            raise AssertionError
        except ValueError:
            pass
    try:
        verify_token(GOOD, Sess(ok=False))
        raise AssertionError
    except ValueError as e:
        assert GOOD not in str(e)


def test_update_env_preserves_other_lines(tmp_path):
    p = tmp_path / ".env"
    p.write_text("# comment\nTELEGRAM_BOT_TOKEN=\nLOG_LEVEL=DEBUG\n")
    update_env(p, {"TELEGRAM_BOT_TOKEN": GOOD, "DASHBOARD_PASSWORD": "x" * 12})
    txt = p.read_text()
    assert "# comment" in txt and "LOG_LEVEL=DEBUG" in txt and f"TELEGRAM_BOT_TOKEN={GOOD}" in txt
    assert stat.S_IMODE(os.stat(p).st_mode) == 0o600
    assert list(tmp_path.glob(".env.bak.*"))


def test_wizard_end_to_end(tmp_path):
    (tmp_path / ".env.example").write_text("TELEGRAM_BOT_TOKEN=\nDASHBOARD_PASSWORD=\nDASHBOARD_SECRET_KEY=\n")
    out = []
    answers = iter(["bad-token", GOOD])
    cfg = Config.load(tmp_path)
    assert run(tmp_path, cfg, ask=lambda _: next(answers), out=out.append, session=Sess()) == 0
    assert not any(GOOD in line for line in out)  # token never echoed
    for k in ("TELEGRAM_BOT_TOKEN", "DASHBOARD_PASSWORD", "DASHBOARD_SECRET_KEY"):
        os.environ.pop(k, None)
    cfg2 = Config.load(tmp_path)
    assert cfg2.telegram_token == GOOD and len(cfg2.dashboard_password) >= 10 and len(cfg2.dashboard_secret_key) >= 32
    for k in ("TELEGRAM_BOT_TOKEN", "DASHBOARD_PASSWORD", "DASHBOARD_SECRET_KEY"):
        os.environ.pop(k, None)
