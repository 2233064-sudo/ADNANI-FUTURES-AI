"""End-to-end: scanner cycle with recorded real data -> DB -> engine -> signals -> notifier."""
import json

from adnani import db as dbm
from adnani.scanner import Scanner
from adnani.settings_store import SettingsStore

from .conftest import FakeClient


def test_scan_cycle_writes_decisions(dbp, real, monkeypatch):
    # Anchor candle synchronization to the recorded fixture, not wall-clock time.
    # Otherwise the fixture ages out and the scanner has too few bars for EMA warm-up.
    from adnani import marketdata as md
    from adnani.exchange.kucoin import tf_ms
    original_sync = md.sync_candles
    fixture_now = real["1h"][-1].ts + 2 * tf_ms("1h")
    def sync_at_fixture_time(client, db_path, symbol, tf, bars=500, now_ms=None):
        return original_sync(client, db_path, symbol, tf, bars, now_ms=fixture_now)
    monkeypatch.setattr(md, "sync_candles", sync_at_fixture_time)
    st = SettingsStore(dbp)
    st.set("symbols", ["XBTUSDTM"], "test")
    st.set("timeframes", ["1h"], "test")
    sc = Scanner(dbp, FakeClient(real))
    out = sc.run_once()
    assert out["results"][0]["decision"] in ("LONG", "SHORT", "NO_TRADE")
    with dbm.connect(dbp) as conn:
        row = conn.execute("SELECT details FROM scan_log").fetchone()
        hb = conn.execute("SELECT status FROM heartbeats WHERE component='scanner'").fetchone()
        oi = conn.execute("SELECT COUNT(*) FROM oi_snapshots").fetchone()[0]
    det = json.loads(row[0])
    assert len(det["results"]) == 20 and hb[0] == "ok" and oi == 1
    # second cycle on same closed bar does not re-evaluate
    assert sc.run_once()["results"] == []


def test_pause(dbp, real):
    SettingsStore(dbp).set("paused", True, "t")
    assert Scanner(dbp, FakeClient(real)).run_once()["paused"] is True


def test_source_failures_are_isolated(dbp, real, monkeypatch):
    # Keep this recorded-market fixture deterministic as wall-clock time advances.
    # sync_candles otherwise requests the last 400 bars relative to today's date,
    # which can leave fewer than the 202 bars needed by the long EMA warm-up.
    from adnani import marketdata as md
    from adnani.exchange.kucoin import tf_ms
    original_sync = md.sync_candles
    fixture_now = real["1h"][-1].ts + 2 * tf_ms("1h")
    def sync_at_fixture_time(client, db_path, symbol, tf, bars=500, now_ms=None):
        return original_sync(client, db_path, symbol, tf, bars, now_ms=fixture_now)
    monkeypatch.setattr(md, "sync_candles", sync_at_fixture_time)
    st = SettingsStore(dbp)
    st.set("symbols", ["XBTUSDTM"], "t")
    st.set("timeframes", ["1h"], "t")
    sc = Scanner(dbp, FakeClient(real, fail={"trades", "funding", "contract"}))
    sc.run_once()
    with dbm.connect(dbp) as conn:
        det = json.loads(conn.execute("SELECT details FROM scan_log").fetchone()[0])
    st_ = {r["filter_id"]: r["status"] for r in det["results"]}
    assert st_["volume_delta"] == "ERROR" and st_["funding_rate"] == "ERROR" and st_["open_interest"] == "ERROR"
    assert st_["ema"] == "OK"


def test_candle_failure_logged(dbp, real):
    st = SettingsStore(dbp)
    st.set("symbols", ["XBTUSDTM"], "t")
    errors = []
    sc = Scanner(dbp, FakeClient(real, fail={"klines"}))
    sc.on_error.append(errors.append)
    sc.run_once()
    assert errors and "candle fetch failed" in errors[0]
    with dbm.connect(dbp) as conn:
        assert conn.execute("SELECT COUNT(*) FROM scan_log WHERE decision='ERROR'").fetchone()[0] >= 1


def test_signal_issued_and_notified(dbp, real, monkeypatch):
    # Keep the recorded candle fixture aligned with scanner time. Without this,
    # sync_candles requests data relative to wall-clock time and the old fixture
    # expires, leaving no scan_log row to assert against.
    from adnani import marketdata as md
    from adnani.exchange.kucoin import tf_ms
    original_sync = md.sync_candles
    fixture_now = real["1h"][-1].ts + 2 * tf_ms("1h")
    def sync_at_fixture_time(client, db_path, symbol, tf, bars=500, now_ms=None):
        return original_sync(client, db_path, symbol, tf, bars, now_ms=fixture_now)
    monkeypatch.setattr(md, "sync_candles", sync_at_fixture_time)
    st = SettingsStore(dbp)
    st.set("symbols", ["XBTUSDTM"], "t")
    st.set("timeframes", ["1h"], "t")
    for k, v in dict(min_score=0, min_agree=1, max_opposing=20, min_active_directional=1, min_net_rr=0.3, sl_max_atr=10, cooldown_bars=0).items():
        st.set(k, v, "t")
    for fid, f in st.filters().items():
        st.update_filter(fid, "t", params={"required": False})
    for fid in ("rsi", "volatility", "smc", "support_resistance", "mathematical", "volume", "funding_rate", "cvd", "ema", "htf"):
        st.update_filter(fid, "t", enabled=False)
    got = []
    sc = Scanner(dbp, FakeClient(real))
    sc.on_signal.append(got.append)
    sc.run_once()
    with dbm.connect(dbp) as conn:
        dec = conn.execute("SELECT decision, details FROM scan_log").fetchone()
    if dec[0] in ("LONG", "SHORT"):
        assert got and got[0]["direction"] == dec[0]
    else:
        # if the recorded market had no bias, the engine must say why
        assert json.loads(dec[1])["rejections"]


def test_cli_init_and_status(tmp_path, capsys):
    from adnani.__main__ import main
    assert main(["--home", str(tmp_path), "init"]) == 0
    assert main(["--home", str(tmp_path), "filters", "disable", "rsi"]) == 0
    assert main(["--home", str(tmp_path), "filters", "list"]) == 0
    out = capsys.readouterr().out
    assert "OFF rsi" in out
    assert main(["--home", str(tmp_path), "settings", "set", "timeframes", "15m", "1h"]) == 0
    assert main(["--home", str(tmp_path), "status"]) == 0
    assert (tmp_path / "instance" / "adnani_futures.db").exists()


def test_sync_backfills_when_smaller_request_came_first(dbp, real):
    from adnani import marketdata as md
    cl = FakeClient(real)
    now = real["4h"][-1].ts + 4 * 3_600_000 + 1
    a = md.sync_candles(cl, dbp, "XBTUSDTM", "4h", 100, now_ms=now)
    b = md.sync_candles(cl, dbp, "XBTUSDTM", "4h", 250, now_ms=now)
    assert len(a) >= 100 and len(b) >= 250
