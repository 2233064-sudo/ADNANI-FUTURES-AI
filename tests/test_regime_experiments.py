from types import SimpleNamespace

from adnani.backtest.engine import PrecomputedBar, precompute
from adnani.exchange.kucoin import Candle
from adnani.filters.base import FilterResult
from adnani.research import regime_experiments as re
from adnani.research import validation as v
from .conftest import default_snapshot


def test_adx_gate_comparison_is_purged_oos_and_does_not_mutate_settings(real):
    snap = default_snapshot()
    settings_before = dict(snap["settings"])
    bars = precompute("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap["filters"])
    horizon = int(snap["settings"]["signal_expiry_bars"]) + int(snap["settings"]["cooldown_bars"])
    folds = v.purged_folds(bars, 2, 0.5, horizon, horizon)

    baseline = v.oos_evaluation(real["1h"], bars, folds, snap["settings"], [], "1h")
    report = re.compare_adx_trend_gate(real["1h"], bars, folds, snap["settings"], [], "1h")

    assert report["applied"] is False
    assert report["baseline"]["total_trades"] == baseline["oos"]["total_trades"]
    assert sum(report["regime_bar_counts"].values()) == sum(f["oos"][1] - f["oos"][0] for f in folds)
    assert sum(x["total_trades"] for x in report["baseline_trades_by_regime"].values()) == report["baseline"]["total_trades"]
    assert report["gate"]["rule"] == "ADX > 25.0"
    assert report["status"] in {"PRELIMINARY_CANDIDATE", "INSUFFICIENT_SAMPLE", "NOT_SUPPORTED"}
    assert snap["settings"] == settings_before


def test_next_open_simulator_uses_actual_open_and_skips_already_missed_setup(monkeypatch):
    candles = [
        Candle(0, 100, 101, 99, 100, 1),
        Candle(3_600_000, 102, 111, 101, 108, 1),
        Candle(7_200_000, 108, 116, 103, 114, 1),
    ]
    ctx = SimpleNamespace(atr=lambda period: 2.0)
    bar = SimpleNamespace(i=0, ctx=ctx, results=[])
    decision = SimpleNamespace(
        is_signal=True,
        decision="LONG",
        levels=SimpleNamespace(entry=100.0, stop_loss=95.0, tp1=110.0, tp2=115.0),
        setup_score=70.0,
        quality="A",
        agree=4,
    )
    monkeypatch.setattr(re, "decide", lambda *args: decision)
    settings = {
        "max_daily_loss_r": 100.0,
        "cooldown_bars": 0,
        "signal_expiry_bars": 5,
        "taker_fee": 0.0,
        "slippage_bps": 0.0,
    }

    trades = re.simulate_run_next_open(candles, [bar], settings, [], "1h", 3)
    assert len(trades) == 1
    assert trades[0]["entry"] == 102.0
    assert trades[0]["planned_entry"] == 100.0
    assert trades[0]["entry_ts"] == 3_600_000
    assert trades[0]["signal_ts"] == 3_600_000
    assert trades[0]["fill_model"] == "next_bar_open"
    assert trades[0]["status"] == "TP1_TP2"
    assert trades[0]["result_r"] == 1.5

    missed = [
        candles[0],
        Candle(3_600_000, 112, 113, 111, 112, 1),
        candles[2],
    ]
    assert re.simulate_run_next_open(missed, [bar], settings, [], "1h", 3) == []


def test_rvol_threshold_sweep_revotes_only_volume_filter_and_preserves_original():
    ctx = SimpleNamespace(last=SimpleNamespace(open=100.0, close=101.0))
    volume = FilterResult("volume", "Relative Volume", vote=1, strength=0.3,
                          reason="RVOL 1.60 on bull candle", metrics={"rvol": 1.6})
    other = FilterResult("rsi", "RSI", vote=1, strength=0.8, reason="RSI confirms")
    bar = PrecomputedBar(10, ctx, [volume, other])

    strict = re._rvol_threshold_bars([bar], 1.75)[0]
    loose = re._rvol_threshold_bars([bar], 1.5)[0]
    assert strict.results[0].vote == 0
    assert strict.results[0].strength == 0.0
    assert loose.results[0].vote == 1
    assert abs(loose.results[0].strength - 0.4) < 1e-9
    assert strict.results[1] is other
    assert bar.results[0].vote == 1  # source bar is not mutated


def test_rvol_threshold_sweep_rejects_non_positive_threshold():
    ctx = SimpleNamespace(last=SimpleNamespace(open=100.0, close=101.0))
    bar = PrecomputedBar(10, ctx, [])
    import pytest
    with pytest.raises(ValueError):
        re._rvol_threshold_bars([bar], 0)


def test_rsi_slope_gate_requires_directional_momentum(monkeypatch):
    candles = [
        Candle(0, 100, 101, 99, 100, 1),
        Candle(3_600_000, 102, 111, 101, 108, 1),
        Candle(7_200_000, 108, 116, 103, 114, 1),
    ]
    ctx = SimpleNamespace(atr=lambda period: 2.0, closes=[100.0] * 30)
    bar = SimpleNamespace(i=0, ctx=ctx, results=[])
    decision = SimpleNamespace(
        is_signal=True,
        decision="LONG",
        levels=SimpleNamespace(entry=100.0, stop_loss=95.0, tp1=110.0, tp2=115.0),
        setup_score=70.0,
        quality="A",
        agree=4,
    )
    monkeypatch.setattr(re, "decide", lambda *args: decision)
    monkeypatch.setattr(re, "rsi_slope", lambda closes, period, lookback: [1.0])
    settings = {
        "max_daily_loss_r": 100.0,
        "cooldown_bars": 0,
        "signal_expiry_bars": 5,
        "taker_fee": 0.0,
        "slippage_bps": 0.0,
    }
    accepted = re.simulate_run_next_open(candles, [bar], settings, [], "1h", 3, 0.5)
    rejected = re.simulate_run_next_open(candles, [bar], settings, [], "1h", 3, 1.5)
    assert len(accepted) == 1
    assert accepted[0]["rsi_slope"] == 1.0
    assert rejected == []
