import json
import sqlite3
import threading

import pytest

from adnani import db as dbm
from adnani.filters import REGISTRY
from adnani.settings_store import ConflictError, SettingsStore


def test_defaults_seeded(store):
    f = store.filters()
    assert set(f) == set(REGISTRY)
    assert store.get("risk_pct") == 1.0


def test_persists_across_restart(dbp):
    SettingsStore(dbp).update_filter("rsi", "t", enabled=False, params={"period": 21})
    fresh = SettingsStore(dbp)  # new instance = restart
    f = fresh.get_filter("rsi")
    assert f["enabled"] is False and f["params"]["period"] == 21


def test_validation(store):
    with pytest.raises(ValueError):
        store.update_filter("rsi", "t", params={"period": 0})
    with pytest.raises(ValueError):
        store.update_filter("rsi", "t", params={"nope": 1})
    with pytest.raises(ValueError):
        store.update_filter("unknown", "t", enabled=True)
    with pytest.raises(ValueError):
        store.set("risk_pct", 2.0, "t")  # > 1% hard cap
    with pytest.raises(ValueError):
        store.set("symbols", ["BTC'; DROP TABLE signals;--"], "t")
    with pytest.raises(ValueError):
        store.set("timeframes", ["7h"], "t")
    with pytest.raises(ValueError):
        store.update_filter("htf", "t", params={"timeframe": "3h"})


def test_version_conflict(store):
    v = store.get_filter("ema")["version"]
    store.update_filter("ema", "a", enabled=False, expected_version=v)
    with pytest.raises(ConflictError):
        store.update_filter("ema", "b", enabled=True, expected_version=v)


def test_reset_and_audit(store):
    store.update_filter("macd", "alice", params={"fast": 5})
    store.reset_filter("macd", "bob")
    assert store.get_filter("macd")["params"] == REGISTRY["macd"].defaults()
    log = store.audit_log()
    assert [a["actor"] for a in log[:2]] == ["bob", "alice"]
    assert json.loads(log[1]["new_value"])["params"]["fast"] == 5
    store.set("min_score", 55, "carol")
    store.reset_all("dave")
    assert store.get("min_score") == 30.0


def test_concurrent_updates_are_consistent(store):
    errs = []

    def worker(i):
        try:
            for _ in range(10):
                store.update_filter("ema", f"w{i}", params={"weight": 1 + i / 10})
        except Exception as e:
            errs.append(e)
    ts = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert not errs
    assert store.get_filter("ema")["version"] == 41
    assert len([a for a in store.audit_log(1000) if a["key"] == "ema"]) == 40


def test_migrations_idempotent(dbp):
    assert dbm.migrate(dbp) == []
    st = dbm.status(dbp)
    assert st["integrity"] == "ok" and [m["version"] for m in st["migrations"]] == [1, 2]


def test_signal_levels_immutable(dbp):
    with dbm.connect(dbp) as conn:
        conn.execute("INSERT INTO signals(id,symbol,timeframe,direction,entry,stop_loss,tp1,tp2,rr,setup_score,confidence,quality,reasons,filters,risk,bar_time)"
                     " VALUES ('S1','XBTUSDTM','1h','LONG',100,98,103,106,1.5,50,'{}','B','[]','[]','{}',1)")
        with pytest.raises(sqlite3.IntegrityError, match="immutable"):
            conn.execute("UPDATE signals SET stop_loss=99 WHERE id='S1'")
        conn.execute("UPDATE signals SET status='SL', result_r=-1 WHERE id='S1'")  # outcome can change
        assert conn.execute("SELECT stop_loss,status FROM signals").fetchone()[:] == (98, "SL")


def test_backup(dbp, tmp_path):
    p = dbm.backup(dbp, tmp_path / "bk")
    with sqlite3.connect(p) as c:
        assert c.execute("SELECT COUNT(*) FROM filter_settings").fetchone()[0] == len(REGISTRY)


def test_migration_takes_backup_of_existing_db(tmp_path):
    p = tmp_path / "x.db"
    sqlite3.connect(p).execute("CREATE TABLE keep(x)").connection.commit()
    dbm.migrate(p, tmp_path / "bk")
    assert list((tmp_path / "bk").glob("*pre-migrate.db"))
