from adnani.backtest.engine import precompute
from adnani.research import validation as v
from adnani.research.regime_experiments import compare_adx_trend_gate

from .conftest import default_snapshot


def test_adx_gate_comparison_is_purged_oos_and_does_not_mutate_settings(real):
    snap = default_snapshot()
    settings_before = dict(snap["settings"])
    bars = precompute("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap["filters"])
    horizon = int(snap["settings"]["signal_expiry_bars"]) + int(snap["settings"]["cooldown_bars"])
    folds = v.purged_folds(bars, 2, 0.5, horizon, horizon)

    baseline = v.oos_evaluation(real["1h"], bars, folds, snap["settings"], [], "1h")
    report = compare_adx_trend_gate(real["1h"], bars, folds, snap["settings"], [], "1h")

    assert report["applied"] is False
    assert report["baseline"]["total_trades"] == baseline["oos"]["total_trades"]
    assert sum(report["regime_bar_counts"].values()) == sum(f["oos"][1] - f["oos"][0] for f in folds)
    assert sum(x["total_trades"] for x in report["baseline_trades_by_regime"].values()) == report["baseline"]["total_trades"]
    assert report["gate"]["rule"] == "ADX > 25.0"
    assert report["status"] in {"PRELIMINARY_CANDIDATE", "INSUFFICIENT_SAMPLE", "NOT_SUPPORTED"}
    assert snap["settings"] == settings_before
