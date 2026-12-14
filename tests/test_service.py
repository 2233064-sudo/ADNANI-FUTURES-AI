from adnani.engine import service
from adnani.engine.context import MarketContext
from adnani.engine.signal_engine import evaluate
from adnani.exchange.kucoin import Candle, tf_ms
from adnani.formatting import signal_message

from .conftest import default_snapshot, make_candles
from .test_engine import permissive

H = tf_ms("1h")


def long_decision(n=300):
    closes = [100 * 1.003 ** i * (1 + 0.004 * ((i % 6) - 3) / 3) for i in range(n)]
    snap = permissive(default_snapshot())
    for fid in ("rsi", "volatility", "smc", "support_resistance", "mathematical", "volume", "htf", "stochastic", "cvd",
                "volume_delta", "open_interest", "funding_rate"):
        snap["filters"][fid]["enabled"] = False
    cs = make_candles(closes)
    d = evaluate(MarketContext("XBTUSDTM", "1h", cs), snap)
    assert d.decision == "LONG", d.rejections
    return d, cs, snap


def test_issue_persists_and_formats(dbp):
    d, cs, snap = long_decision()
    sig, msg = service.issue(dbp, d, snap["settings"], {"multiplier": 0.001, "lotSize": 1})
    assert msg == "issued" and sig["id"].startswith("ADN-XBT-1H-")
    assert sig["risk"]["risk_pct"] == 1.0 and sig["risk"]["actual_risk"] <= 100.0001
    assert sig["confidence"]["validated"] is False and "Not validated" in sig["confidence"]["label"]
    txt = signal_message(sig)
    for k in ("🟢 LONG ⬆️", "Symbol:", "Entry:", "Stop Loss:", "Take Profit 1:", "Risk/Reward:", "Confidence:", "Signal Quality:", "Reason:", "Active Filters:", "Signal ID:"):
        assert k in txt


def test_duplicate_conflict_cooldown(dbp):
    d, cs, snap = long_decision()
    s = snap["settings"]
    assert service.issue(dbp, d, s, {"multiplier": 0.001})[0]
    assert service.issue(dbp, d, s, {"multiplier": 0.001})[1].startswith("duplicate")
    d.decision = "SHORT"
    assert service.issue(dbp, d, s, {"multiplier": 0.001})[1].startswith("conflict")


def test_paused_and_risk_gate(dbp):
    d, cs, snap = long_decision()
    s = dict(snap["settings"], paused=True)
    assert service.issue(dbp, d, s)[1] == "scanner paused"
    s = dict(snap["settings"], max_concurrent=1)
    assert service.issue(dbp, d, s, {"multiplier": 0.001})[0]
    d2, _, _ = long_decision(310)
    d2.symbol = "ETHUSDTM"
    assert "max concurrent" in service.issue(dbp, d2, s, {"multiplier": 0.001})[1]


def test_tracking_updates_outcome_not_levels(dbp):
    d, cs, snap = long_decision()
    sig, _ = service.issue(dbp, d, snap["settings"], {"multiplier": 0.001})
    last = cs[-1]
    hit = Candle(last.ts + H, last.close, sig["tp2"] * 1.01, last.close * 0.999, sig["tp2"], 100, 0)
    changed = service.track(dbp, "XBTUSDTM", "1h", cs + [hit], snap["settings"])
    assert changed and changed[0]["status"] == "TP1_TP2" and changed[0]["result_r"] > 0
    after = service.get_signal(dbp, sig["id"])
    assert (after["entry"], after["stop_loss"], after["tp1"]) == (sig["entry"], sig["stop_loss"], sig["tp1"])
    assert service.active_signals(dbp) == []
    # cooldown: same bar series immediately again
    d.bar_time += H
    assert service.issue(dbp, d, snap["settings"], {"multiplier": 0.001})[1].startswith("cooldown")


def test_signal_id_unique_and_stable():
    a = service.make_signal_id("XBTUSDTM", "1h", 1_700_000_000_000, "LONG")
    assert a == service.make_signal_id("XBTUSDTM", "1h", 1_700_000_000_000, "LONG")
    assert a != service.make_signal_id("XBTUSDTM", "1h", 1_700_000_000_000, "SHORT")
