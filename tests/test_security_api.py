"""Security checks + KuCoin client behaviour (mocked HTTP) + optional live API test."""
import os
import subprocess
from pathlib import Path

import pytest
import requests

from adnani.exchange.kucoin import ExchangeError, KuCoinFuturesClient, _parse_kline

ROOT = Path(__file__).resolve().parents[1]


class Resp:
    def __init__(self, status, body):
        self.status_code, self._b, self.text = status, body, str(body)

    def json(self):
        return self._b


class Seq:
    def __init__(self, *resps):
        self.resps, self.calls, self.headers = list(resps), [], {}

    def get(self, url, params=None, timeout=None):
        self.calls.append((url, params))
        r = self.resps.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def client(*resps):
    return KuCoinFuturesClient(session=Seq(*resps), retries=3, min_interval=0)


def test_retry_on_5xx_and_network(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    c = client(Resp(502, {}), requests.ConnectionError("x"), Resp(200, {"code": "200000", "data": 42}))
    assert c.server_time() == 42 and len(c.session.calls) == 3


def test_api_error_code_not_retried(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    c = client(Resp(200, {"code": "400100", "msg": "bad symbol"}))
    with pytest.raises(ExchangeError, match="400100"):
        c.contract("NOPE")
    assert len(c.session.calls) == 1


def test_gives_up(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    c = client(*[Resp(500, {})] * 4)
    with pytest.raises(ExchangeError):
        c.server_time()
    assert c.last_error


def test_kline_validation_and_closed_only():
    assert _parse_kline([1, 10, 9, 11, 10, 5]) is None  # high < open
    assert _parse_kline([1, "x", 1, 1, 1, 1]) is None
    rows = [[0, 1, 2, 0.5, 1.5, 10], [3_600_000, 1.5, 2, 1, 1.8, 10]]
    c = client(Resp(200, {"code": "200000", "data": rows}), Resp(200, {"code": "200000", "data": []}))
    out = c.klines("XBTUSDTM", "1h", 0, 3_600_000, now_ms=3_600_000 + 10)
    assert [x.ts for x in out] == [0]  # second candle still open -> dropped


def test_only_public_get_endpoints():
    src = (ROOT / "adnani" / "exchange" / "kucoin.py").read_text()
    assert ".post(" not in src and ".delete(" not in src and ".put(" not in src
    for bad in ("/api/v1/orders", "/api/v1/withdrawals", "/api/v1/transfer", "KC-API-SIGN", "api_secret", "passphrase"):
        assert bad not in src


def test_no_secrets_or_env_tracked():
    try:
        files = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    except Exception:
        pytest.skip("git not available")
    assert ".env" not in files and not any(f.endswith(".db") for f in files)
    gi = (ROOT / ".gitignore").read_text()
    for pat in (".env", "instance/", "*.db", "logs/"):
        assert pat in gi
    import re
    tok = re.compile(r"\d{8,10}:[A-Za-z0-9_-]{35}")
    for f in files:
        p = ROOT / f
        if p.suffix in (".py", ".md", ".sh", ".yml", ".toml", ".txt", ".example", ".html") and p.is_file():
            txt = p.read_text(errors="ignore")
            hits = [m for m in tok.findall(txt) if "ABCdefGHI" not in m and "AAbbCC" not in m]
            assert not hits, f


def test_sql_uses_parameters():
    """Every execute() with dynamic data must use '?' placeholders (no f-strings with user data)."""
    import re
    offenders = []
    for p in (ROOT / "adnani").rglob("*.py"):
        for i, line in enumerate(p.read_text().splitlines(), 1):
            if re.search(r'execute\(\s*f["\']', line) and "table names are constants" not in line:
                offenders.append(f"{p.name}:{i}")
    assert not offenders, offenders


@pytest.mark.network
@pytest.mark.skipif(os.environ.get("ADNANI_NETWORK_TESTS") != "1", reason="set ADNANI_NETWORK_TESTS=1")
def test_live_kucoin_public_api():
    c = KuCoinFuturesClient()
    now = c.server_time()
    cs = c.klines("XBTUSDTM", "1h", now - 450 * 3_600_000, now)
    assert len(cs) >= 440
    assert all(b.ts - a.ts == 3_600_000 for a, b in zip(cs, cs[1:]))
    assert cs[-1].ts + 3_600_000 <= now
    assert "XBTUSDTM" in c.usdt_perpetual_symbols()
    assert float(c.contract("XBTUSDTM")["openInterest"]) > 0
    assert c.funding_rate_current("XBTUSDTM")["value"] is not None
    assert len(c.recent_trades("XBTUSDTM")) > 0
