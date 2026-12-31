"""Multi-engine layer: look-ahead safety, baseline parity of the harness, regime/engine rules, ML abstention, verdicts."""
import importlib.util
from dataclasses import replace

import pytest

from adnani.backtest.engine import precompute, simulate_run
from adnani.engines import features as fz
from adnani.engines import harness as h
from adnani.engines import rules
from adnani.engines.competition import verdict
from adnani.filters import NO_DATA, OK, FilterResult
from adnani.research import validation as v

from .conftest import default_snapshot


def test_features_have_no_look_ahead(real):
    c = real["1h"]
    base = fz.compute(c, "1h", {"4h": real["4h"]})
    cut = len(c) - 40
    mutated = c[:cut] + [replace(x, close=x.close * 1.3, high=x.high * 1.3, low=x.low * 0.7) for x in c[cut:]]
    htf_cut = c[cut].ts  # 4h candles closing after the cut are also mutated
    h4 = [x if x.ts + 4 * 3_600_000 <= htf_cut else replace(x, close=x.close * 0.5) for x in real["4h"]]
    other = fz.compute(mutated, "1h", {"4h": h4})
    checked = 0
    for i in range(cut):
        assert base[i] == other[i], f"feature at bar {i} depends on the future"
        checked += base[i] is not None
    assert checked > 50


def test_htf_bias_uses_only_closed_htf_candles(real):
    c, h4 = real["1h"], real["4h"]
    f = fz.compute(c, "1h", {"4h": h4})
    bias = fz.htf_bias_series(h4)
    close_ts = [x.ts + 4 * 3_600_000 for x in h4]
    import bisect
    for i in range(250, len(c), 37):
        if f[i] is None:
            continue
        j = bisect.bisect_right(close_ts, c[i].ts + 3_600_000) - 1
        assert f[i]["htf:4h"] == bias[j]
        assert close_ts[j] <= c[i].ts + 3_600_000


def test_harness_reproduces_baseline_trade_for_trade(real):
    snap = default_snapshot()
    s = snap["settings"]
    c = real["1h"]
    bars = precompute("XBTUSDTM", "1h", c, {"4h": real["4h"]}, [], snap["filters"])
    rng = (0, len(bars))
    a = simulate_run(c, bars, s, [], "1h")
    b = h.run_engine(c, bars, rng, h.baseline_picker(s), s, [], "1h")
    assert [(t["bar_index"], t["direction"], t["status"], round(t["result_r"], 9)) for t in a] == \
           [(t["bar_index"], t["direction"], t["status"], round(t["result_r"], 9)) for t in b]


def _fr(fid, vote, status=OK):
    return FilterResult(filter_id=fid, name=fid, weight=1.0, required=False, directional=True, status=status, vote=vote, strength=1.0)


def test_orderflow_engine_abstains_on_no_data_and_conflicts():
    v0 = rules.votes([_fr("volume_delta", 1, NO_DATA), _fr("cvd", 1, NO_DATA), _fr("open_interest", 0), _fr("funding_rate", 0)])
    assert v0["volume_delta"] == 0 and v0["cvd"] == 0  # NO_DATA is never a confirmation
    assert rules.engine_d(None, v0, {})[0] is None
    assert rules.engine_d(None, {"volume_delta": 1, "cvd": -1}, {})[0] is None
    assert rules.engine_d(None, {"volume_delta": 1, "cvd": 1}, {})[0] == "LONG"


def _f(**kw):
    f = {k: 0.0 for k in fz.FEATURE_KEYS}
    f.update(compression_prev=1.0, atr_pct=0.5, er=0.25, abnormal=0, hh_hl=0, hh_hl_prev=0, breakout=0)
    f.update(kw)
    return f


def test_regime_priority_and_labels():
    assert rules.regime(None) == "UNKNOWN"
    assert rules.regime(_f(abnormal=1, er=0.9)) == "ABNORMAL"
    assert rules.regime(_f(breakout=1, compression_prev=0.6)) == "BREAKOUT"
    assert rules.regime(_f(hh_hl=1, hh_hl_prev=-1)) == "REVERSAL"
    assert rules.regime(_f(er=0.5)) == "TRENDING"
    assert rules.regime(_f(er=0.05)) == "CHOPPY"
    assert rules.regime(_f(atr_pct=0.9)) == "HIGH_VOLATILITY"
    assert rules.regime(_f(atr_pct=0.1)) == "LOW_VOLATILITY"
    assert rules.regime(_f()) == "RANGING"
    assert set(rules.REGIMES) >= {"TRENDING", "RANGING", "CHOPPY", "ABNORMAL"}


def test_rule_engines_are_symmetric_and_abstain():
    up = _f(hh_hl=1, mom=1.2, updown=0.4)
    dn = _f(hh_hl=-1, mom=-1.2, updown=-0.4)
    assert rules.engine_a(up, {}, {})[0] == "LONG" and rules.engine_a(dn, {}, {})[0] == "SHORT"
    assert rules.engine_a(_f(hh_hl=1, mom=-1.0, updown=0.4), {}, {})[0] is None
    assert rules.engine_a(dict(up, abnormal=1), {}, {})[0] is None
    assert rules.engine_b(None, {"liquidity_sweep": 1, "fvg": 1}, {})[0] == "LONG"
    assert rules.engine_b(None, {"liquidity_sweep": 1, "fvg": 1, "smc": -1}, {})[0] is None
    assert rules.engine_b(None, {"liquidity_sweep": -1}, {})[0] is None
    assert rules.engine_c(_f(er=0.4, mom=1.5), {}, {})[0] == "LONG"
    assert rules.engine_c(_f(er=0.1, z50=2.5, ac1=-0.1), {}, {})[0] == "SHORT"
    assert rules.engine_c(_f(er=0.1, z50=2.5, ac1=0.1), {}, {})[0] is None


def test_mtf_engine_and_decision_center_require_htf_agreement():
    f = _f(**{"htf:4h": 1, "htf:1d": -1, "ema20_cross": 1})
    assert rules.engine_e(f, {}, {})[0] is None
    f = _f(**{"htf:4h": 1, "htf:1d": 1, "ema20_cross": 1})
    assert rules.engine_e(f, {}, {})[0] == "LONG"
    g = _f(**{"htf:4h": 1, "htf:1d": 1, "hh_hl": 1, "mom": 1.2, "updown": 0.5, "er": 0.4})
    assert rules.decision_center(g, {}, {}, "LONG")[0] == "LONG"            # A + C + baseline agree
    assert rules.decision_center(g, {}, {}, "SHORT")[0] is None             # an engine opposes
    assert rules.decision_center(dict(g, er=0.05), {}, {}, "LONG")[0] is None   # choppy regime -> NO TRADE
    assert rules.decision_center(dict(g, **{"htf:1d": 0}), {}, {}, "LONG")[0] is None


def test_verdict_rejects_without_significance_or_baseline_improvement():
    ev = {"oos": {"total_trades": 80, "profit_factor": 1.3, "expectancy_r": 0.12},
          "folds": [{"oos": {"total_trades": 20, "expectancy_r": e}} for e in (0.1, 0.2, 0.05, 0.1)],
          "trades": [{"result_r": 0.12 + (0.5 if k % 2 else -0.5)} for k in range(80)]}
    vd = verdict(ev, [0.12 + (0.5 if k % 2 else -0.5) for k in range(80)], n_tests=30)
    assert vd["status"] == "REJECTED" and any("baseline" in r for r in vd["reasons"])
    assert h.bootstrap_mean_p([1.0] * 5) is None
    assert h.bootstrap_mean_p([1.0, 0.5] * 10) == 0.0


@pytest.mark.skipif(importlib.util.find_spec("sklearn") is None, reason="scikit-learn (research extra) not installed")
def test_ml_engine_abstains_with_insufficient_data(real):
    snap = default_snapshot()
    s = snap["settings"]
    c = real["1h"]
    bars = precompute("XBTUSDTM", "1h", c, {"4h": real["4h"]}, [], snap["filters"])
    feats = fz.compute(c, "1h", {"4h": real["4h"]})
    fl = v.purged_folds(bars, 2, 0.5, 27, 27)
    res, info = h.ml_fold("logit", c, bars, fl[0], feats, s, [], "1h", ("4h",), 27)
    assert res is None and info["status"] in ("INSUFFICIENT_DATA", "ABSTAIN_NO_POSITIVE_VALIDATION")


def test_competition_refreshes_all_timeframes_and_funding(monkeypatch, tmp_path):
    from adnani.engines import competition as cpm

    calls = []
    candles = [type("Candle", (), {"ts": 1_000_000_000_000})(), type("Candle", (), {"ts": 1_000_003_600_000})()]
    def history(client, db_path, symbol, timeframe, start_ms, end_ms):
        calls.append(("history", timeframe, start_ms, end_ms))
        return candles
    def sync_funding(client, db_path, symbol, start_ms, end_ms):
        calls.append(("funding", symbol, start_ms, end_ms))
        return [(1, 0.0001)]
    monkeypatch.setattr(cpm.md, "history", history)
    monkeypatch.setattr(cpm.md, "sync_funding", sync_funding)
    client = type("Client", (), {"server_time": lambda self: 2_000_000_000_000})()
    got, htf, funding, keys, start = cpm.load(tmp_path / "db.sqlite", "XBTUSDTM", "1h", 365, client=client)
    assert got is candles
    assert set(htf) == {"4h", "1d"}
    assert all(value is candles for value in htf.values())
    assert funding == [(1, 0.0001)]
    assert keys == ("4h", "1d")
    assert start == 2_000_000_000_000 - 365 * 86_400_000
    assert [x[1] for x in calls if x[0] == "history"] == ["1h", "1d", "4h"]
    assert calls[-1][0] == "funding"

def test_reason_family_diagnostics_collapse_numeric_c_and_mtf_reasons():
    trades = [
        {"why": "momentum er 0.38", "result_r": 1.0},
        {"why": "momentum er 0.47", "result_r": -1.0},
        {"why": "mean reversion z 2.45", "result_r": 0.5},
        {"why": "HTF 4h/1d +1, EMA20 re-cross", "result_r": 0.25},
        {"why": "HTF 1d -1, EMA20 re-cross", "result_r": -0.25},
    ]
    grouped = h.by_reason_family(trades)
    assert grouped["momentum_continuation"]["total_trades"] == 2
    assert grouped["mean_reversion"]["total_trades"] == 1
    assert grouped["mtf_ema20_recross"]["total_trades"] == 2


def test_oos_expectancy_uses_fold_stratified_circular_block_bootstrap():
    trades = [
        {"fold": fold, "bar_index": index, "result_r": (1.0 if index % 3 else -0.5)}
        for fold in range(4) for index in range(12)
    ]
    ci = h.bootstrap_trade_mean_ci(trades, n=500, seed=7)
    p = h.bootstrap_trade_mean_p(trades, n=500, seed=7)
    assert ci is not None
    assert ci["method"] == "fold_stratified_circular_block_bootstrap"
    assert ci["n"] == len(trades)
    assert ci["block_trades"] >= 1
    assert ci == h.bootstrap_trade_mean_ci(trades, n=500, seed=7)
    assert p == h.bootstrap_trade_mean_p(trades, n=500, seed=7)
    assert h.bootstrap_trade_mean_ci(trades[:9]) is None

def test_oos_expectancy_uses_fold_stratified_circular_block_bootstrap():
    trades = [
        {"fold": fold, "bar_index": index, "result_r": (1.0 if index % 3 else -0.5)}
        for fold in range(4) for index in range(12)
    ]
    ci = h.bootstrap_trade_mean_ci(trades, n=500, seed=7)
    p = h.bootstrap_trade_mean_p(trades, n=500, seed=7)
    assert ci is not None
    assert ci["method"] == "fold_stratified_circular_block_bootstrap"
    assert ci["n"] == len(trades)
    assert ci["block_trades"] >= 1
    assert ci == h.bootstrap_trade_mean_ci(trades, n=500, seed=7)
    assert p == h.bootstrap_trade_mean_p(trades, n=500, seed=7)
    assert h.bootstrap_trade_mean_ci(trades[:9]) is None
