"""Research toolkit: purge/embargo correctness, frozen OOS evaluation, honest verdicts, calibration, Monte Carlo."""
import pytest

from adnani.backtest.engine import precompute, simulate_run
from adnani.research import optimizer, validation as v

from .conftest import default_snapshot


class B:  # minimal PrecomputedBar stand-in for fold arithmetic
    def __init__(self, i):
        self.i = i


def test_purged_folds_have_purge_and_embargo_and_never_overlap():
    bars = [B(i) for i in range(1000)]
    fl = v.purged_folds(bars, 4, 0.5, horizon=30, embargo=10)
    assert len(fl) == 4
    for f in fl:
        is0, is1 = f["is"]; o0, o1 = f["oos"]
        assert is0 == 0 and is1 <= o0 - 30 - 10 + 10  # IS ends horizon bars before the raw OOS start
        assert o0 - is1 >= 30 + 10                     # purge + embargo gap
    assert all(a["oos"][1] <= b["oos"][0] + 10 for a, b in zip(fl, fl[1:]))
    with pytest.raises(ValueError):
        v.purged_folds([B(i) for i in range(100)], 4, 0.5, 30, 10)


def test_verdict_refuses_edge_with_small_or_unstable_sample():
    ev = {"oos": {"total_trades": 12, "profit_factor": 1.4, "expectancy_r": 0.2},
          "folds": [{"oos": {"total_trades": 3, "expectancy_r": 0.5}}, {"oos": {"total_trades": 9, "expectancy_r": -0.1}}]}
    vd = v.stability_verdict(ev)
    assert vd["edge_proven"] is False and any("OOS trades" in r for r in vd["reasons"]) and any("folds" in r for r in vd["reasons"])
    ev = {"oos": {"total_trades": 80, "profit_factor": 1.3, "expectancy_r": 0.12},
          "folds": [{"oos": {"total_trades": 20, "expectancy_r": e}} for e in (0.1, 0.2, 0.05, 0.1)]}
    assert v.stability_verdict(ev)["edge_proven"] is True


def test_calibration_brier_and_fallback_to_base_rate():
    is_t = [{"score": 65, "result_r": 1.0}] * 12 + [{"score": 65, "result_r": -1.0}] * 4 + [{"score": 45, "result_r": -1.0}] * 12 + [{"score": 45, "result_r": 1.0}] * 4
    oos = [{"score": 65, "result_r": 1.0}] * 10 + [{"score": 45, "result_r": -1.0}] * 10
    c = v.calibration(is_t, oos)
    assert c["brier"] < c["brier_baseline"] and c["brier_skill"] > 0
    c2 = v.calibration(is_t[:3], oos)  # thin IS buckets -> base rate -> no skill
    assert c2["brier_skill"] == pytest.approx(0.0)


def test_monte_carlo_is_deterministic_and_bounded():
    t = [{"result_r": r} for r in [1.5, -1, -1, 2, -1, 0.5, -1, 1.5, -1, 2]]
    a, b = v.monte_carlo(t, 500, seed=3), v.monte_carlo(t, 500, seed=3)
    assert a == b and a["net_r_p05"] <= a["net_r_p50"] <= a["net_r_p95"] and 0 <= a["prob_net_r_le_0"] <= 1
    assert v.monte_carlo(t[:3])["note"] == "too few trades"


def test_regime_uses_only_past_candles(real):
    cs = real["1h"]
    i = len(cs) - 50
    r1 = v.regime_of(cs, i)
    mutated = cs[:i + 1] + [type(c)(c.ts, c.open * 3, c.high * 3, c.low * 3, c.close * 3, c.volume, c.turnover) for c in cs[i + 1:]]
    assert v.regime_of(mutated, i) == r1 and r1 in {"bull", "bear", "range", "unknown"}


def test_research_pipeline_on_real_candles_is_read_only(real):
    snap = default_snapshot()
    s = snap["settings"]
    bars = precompute("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap["filters"])
    fl = v.purged_folds(bars, 2, 0.5, horizon=int(s["signal_expiry_bars"]), embargo=int(s["signal_expiry_bars"]))
    ev = v.oos_evaluation(real["1h"], bars, fl, s, [], "1h")
    # frozen OOS evaluation equals simulate_run on each OOS segment
    n = sum(len(v.run_segment(real["1h"], bars, f["oos"], s, [], "1h")) for f in fl)
    assert ev["oos"]["total_trades"] == n
    before = dict(s)
    prop = optimizer.propose(real["1h"], bars, fl, s, [], "1h", grid={"min_score": [30.0, 40.0], "min_agree": [3]})
    assert prop["applied"] is False and prop["status"] in {"REJECTED", "APPROVABLE_FOR_SHADOW"}
    assert s == before, "research must never mutate settings"
    ab = v.ablation(real["1h"], bars, fl, s, [], "1h", ["rsi"])
    assert ab[0]["filter"] == "rsi"
    bd = v.breakdowns(ev["trades"], real["1h"])
    assert set(bd) >= {"by_direction", "by_regime", "status_counts"}
