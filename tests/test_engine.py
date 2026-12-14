import pytest

from adnani.engine.context import MarketContext
from adnani.engine.signal_engine import compute_results, decide, evaluate
from adnani.filters import DISABLED, REGISTRY

from .conftest import default_snapshot, make_candles, trend


def ctx(real, n=None):
    cs = real["1h"] if n is None else real["1h"][:n]
    return MarketContext("XBTUSDTM", "1h", cs, htf_candles={"4h": real["4h"]}, funding_rate=0.0001, mode="backtest")


def test_all_disabled_gives_no_trade_with_reason(real):
    d = evaluate(ctx(real), default_snapshot(enabled=False))
    assert d.decision == "NO_TRADE"
    assert all(r.status == DISABLED for r in d.results)
    assert "directional filters" in d.rejections[0]


def test_insufficient_candles(real):
    d = evaluate(ctx(real, 30), default_snapshot())
    assert d.decision == "NO_TRADE" and "insufficient data" in d.rejections[0]


def test_score_formula_and_contributions(real):
    snap = default_snapshot()
    d = evaluate(ctx(real), snap)
    valid = [r for r in d.results if r.status == "OK" and r.directional and r.weight > 0]
    w = sum(r.weight for r in valid)
    raw = sum(r.weight * r.vote * r.strength for r in valid) / w
    assert d.raw_score == pytest.approx(raw)
    assert d.setup_score == pytest.approx(round(abs(raw) * 100, 2))
    assert sum(r.contribution for r in valid) == pytest.approx(raw * 100, abs=0.05)
    assert all(r.contribution == 0 for r in d.results if r.status != "OK")


def test_disabling_a_filter_removes_it_from_score(real):
    snap = default_snapshot()
    c = ctx(real)
    base = evaluate(c, snap)
    top = max((r for r in base.results if r.status == "OK"), key=lambda r: abs(r.contribution))
    snap["filters"][top.filter_id]["enabled"] = False
    d = evaluate(ctx(real), snap)
    assert next(r for r in d.results if r.filter_id == top.filter_id).status == DISABLED
    assert d.active_directional == base.active_directional - (1 if top.directional else 0)


def permissive(snap):
    s = snap["settings"]
    s.update(min_score=0, min_agree=1, max_opposing=20, min_active_directional=1, min_net_rr=0.3, sl_max_atr=10)
    for f in snap["filters"].values():
        f["params"]["required"] = False
    return snap


def strong_uptrend_ctx():
    closes = [100 * 1.003 ** i * (1 + 0.004 * ((i % 6) - 3) / 3) for i in range(300)]
    return MarketContext("TESTUSDTM", "1h", make_candles(closes, vol=100))


def test_long_signal_has_valid_levels():
    snap = permissive(default_snapshot())
    for fid in ("rsi", "volatility", "smc", "support_resistance", "mathematical", "volume", "htf", "stochastic", "cvd", "volume_delta", "open_interest", "funding_rate"):
        snap["filters"][fid]["enabled"] = False
    d = evaluate(strong_uptrend_ctx(), snap)
    assert d.decision == "LONG", d.rejections
    lv = d.levels
    assert lv.stop_loss < lv.entry < lv.tp1 < lv.tp2
    assert lv.tp1 - lv.entry == pytest.approx(snap["settings"]["rr_tp1"] * (lv.entry - lv.stop_loss))


def test_required_filter_rejects():
    snap = permissive(default_snapshot())
    snap["filters"]["liquidity_sweep"]["params"]["required"] = True
    d = evaluate(strong_uptrend_ctx(), snap)
    assert d.decision == "NO_TRADE"
    assert any("required filter Liquidity Sweep" in r for r in d.rejections)


def test_block_rejects():
    snap = permissive(default_snapshot())
    snap["filters"]["funding_rate"]["enabled"] = True
    c = strong_uptrend_ctx()
    c.funding_rate = 0.01
    d = evaluate(c, snap)
    if d.raw_score > 0:
        assert any("blocked by Funding Rate" in r for r in d.rejections)


def test_min_score_threshold(real):
    snap = default_snapshot()
    snap["settings"]["min_score"] = 100
    d = evaluate(ctx(real), snap)
    assert d.decision == "NO_TRADE" and any("setup score" in r for r in d.rejections)


def test_decide_is_pure_and_repeatable(real):
    c = ctx(real)
    res = compute_results(c, default_snapshot()["filters"])
    a = decide(c, res, default_snapshot()["settings"])
    b = decide(c, res, default_snapshot()["settings"])
    assert a.to_dict()["results"] == b.to_dict()["results"] and a.decision == b.decision
    assert all(r.contribution == 0 for r in res)  # inputs not mutated


def test_every_registered_filter_evaluated(real):
    d = evaluate(ctx(real), default_snapshot())
    assert [r.filter_id for r in d.results] == list(REGISTRY)
