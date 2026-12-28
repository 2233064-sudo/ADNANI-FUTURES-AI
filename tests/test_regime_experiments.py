from types import SimpleNamespace

from adnani.backtest.engine import precompute
from adnani.exchange.kucoin import Candle
from adnani.research import regime_experiments as re
from adnani.research import validation as v
from tests.conftest import default_snapshot, real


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
