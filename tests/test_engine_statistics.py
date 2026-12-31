from types import SimpleNamespace

from adnani.engines import harness


def test_bootstrap_mean_ci_reports_positive_expectancy_interval():
    ci = harness.bootstrap_mean_ci([0.1] * 40, n=500, seed=3)
    assert ci is not None
    assert ci["n"] == 40
    assert ci["lower"] == 0.1
    assert ci["upper"] == 0.1
    assert ci["method"] == "iid_trade_percentile_bootstrap"


def test_bootstrap_mean_ci_fails_closed_for_thin_samples():
    assert harness.bootstrap_mean_ci([0.2] * 9) is None


def test_paired_block_bootstrap_compares_engines_on_identical_oos_bars():
    bars = [SimpleNamespace(i=i) for i in range(240)]
    folds = [
        {"fold": 0, "oos": (0, 120)},
        {"fold": 1, "oos": (120, 240)},
    ]
    baseline = [
        {"fold": fold, "bar_index": i, "result_r": 0.05}
        for fold, start, end in ((0, 0, 120), (1, 120, 240))
        for i in range(start, end)
    ]
    challenger = [
        {"fold": fold, "bar_index": i, "result_r": 0.10}
        for fold, start, end in ((0, 0, 120), (1, 120, 240))
        for i in range(start, end)
    ]
    result = harness.paired_bar_diff_vs_baseline(challenger, baseline, folds, bars, n=500, seed=4)
    assert result["bars"] == 240
    assert result["method"] == "paired_circular_block_bootstrap"
    assert result["delta_r_per_oos_bar"] == 0.05
    assert result["ci95"][0] > 0
