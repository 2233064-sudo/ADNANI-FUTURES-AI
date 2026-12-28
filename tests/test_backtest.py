import pytest

from adnani.backtest.engine import backtest, optimise, precompute, simulate_run, walk_forward
from adnani.backtest.metrics import metrics
from adnani.backtest.sim import simulate
from adnani.exchange.kucoin import Candle

from .conftest import default_snapshot

H = 3_600_000


def C(i, o, h, l, c):
    return Candle(i * H, o, h, l, c, 1, 0)


def test_stop_first_when_both_touched():
    r = simulate("LONG", 100, 98, 102, 104, 0, [C(1, 100, 103, 97, 101)], 10, 0, 0)
    assert r.status == "SL" and r.result_r == pytest.approx(-1.0)


def test_stop_market_gap_fills_at_worse_candle_open():
    long_gap = simulate("LONG", 100, 98, 102, 104, 0, [C(1, 95, 97, 94, 96)], 10, 0, 0)
    short_gap = simulate("SHORT", 100, 102, 98, 96, 0, [C(1, 105, 106, 104, 105)], 10, 0, 0)
    assert long_gap.status == "SL" and long_gap.exit_price == pytest.approx(95)
    assert short_gap.status == "SL" and short_gap.exit_price == pytest.approx(105)
    assert long_gap.result_r == pytest.approx(-2.5)
    assert short_gap.result_r == pytest.approx(-2.5)


def test_breakeven_stop_after_tp1_respects_gap_open():
    future = [C(1, 100, 102.5, 99.5, 102), C(2, 95, 101, 94, 96)]
    result = simulate("LONG", 100, 98, 102, 104, 0, future, 10, 0, 0)
    assert result.status == "TP1_BE"
    assert result.exit_price == pytest.approx((102 * 0.5) + (95 * 0.5))
    assert result.result_r == pytest.approx(-0.75)


def test_tp1_then_breakeven():
    r = simulate("LONG", 100, 98, 102, 104, 0, [C(1, 100, 102.5, 99.5, 102), C(2, 102, 102, 99, 99.5)], 10, 0, 0)
    assert r.status == "TP1_BE" and r.result_r == pytest.approx(0.5)


def test_tp1_tp2():
    r = simulate("SHORT", 100, 102, 98, 96, 0, [C(1, 100, 100.5, 97.5, 98), C(2, 98, 98, 95, 95.5)], 10, 0, 0)
    assert r.status == "TP1_TP2" and r.result_r == pytest.approx(0.5 + 1.0 * 0.5 * 4 / 2)


def test_expiry_and_open():
    fut = [C(i, 100, 100.5, 99.5, 100.2) for i in range(1, 6)]
    assert simulate("LONG", 100, 98, 102, 104, 0, fut, 10, 0, 0).status == "OPEN"
    r = simulate("LONG", 100, 98, 102, 104, 0, fut, 5, 0, 0)
    assert r.status == "EXPIRED" and r.result_r == pytest.approx(0.1)


def test_fees_and_funding_reduce_result():
    fut = [C(1, 100, 104.5, 99.5, 104), C(2, 104, 104.5, 103, 104)]
    clean = simulate("LONG", 100, 98, 102, 104, 0, fut, 10, 0, 0).result_r
    costly = simulate("LONG", 100, 98, 102, 104, 0, fut, 10, 0.0006, 5, funding=[(H // 2, 0.001)]).result_r
    assert costly < clean
    short_paid = simulate("SHORT", 100, 102, 98, 96, 0, [C(1, 100, 100, 99, 99.5), C(2, 99.5, 99.6, 95, 95.5)], 10, 0, 0,
                          funding=[(H // 2, 0.001)]).result_r
    short_free = simulate("SHORT", 100, 102, 98, 96, 0, [C(1, 100, 100, 99, 99.5), C(2, 99.5, 99.6, 95, 95.5)], 10, 0, 0).result_r
    assert short_paid > short_free  # shorts receive positive funding


def test_metrics():
    tr = [{"result_r": x, "direction": d} for x, d in [(2, "LONG"), (-1, "LONG"), (-1, "SHORT"), (1.5, "SHORT")]]
    m = metrics(tr, 10_000, 1.0)
    assert m["total_trades"] == 4 and m["winning_trades"] == 2 and m["win_rate"] == 0.5
    assert m["profit_factor"] == pytest.approx(3.5 / 2)
    assert m["net_r"] == 1.5 and m["net_profit_usdt"] == 150
    assert m["max_drawdown_r"] == 2 and m["expectancy_r"] == pytest.approx(0.375)
    assert m["long"]["trades"] == 2 and m["short"]["net_r"] == 0.5
    assert metrics([])["total_trades"] == 0


def test_no_lookahead_truncation_invariance(real):
    """Filter results at bar i must be identical whether or not later candles exist."""
    snap = default_snapshot()
    cs, h = real["1h"], {"4h": real["4h"]}
    full = precompute("XBTUSDTM", "1h", cs, h, [], snap["filters"], start=300, end=320)
    trunc = precompute("XBTUSDTM", "1h", cs[:330], h, [], snap["filters"], start=300, end=320)
    for a, b in zip(full, trunc):
        assert [r.to_dict() for r in a.results] == [r.to_dict() for r in b.results]


def test_backtest_runs_on_real_data(real):
    snap = default_snapshot()
    snap["settings"].update(min_score=15, min_agree=2)
    rep = backtest("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap)
    m = rep["metrics"]
    assert m["bars_evaluated"] == len(real["1h"]) - 301
    for t in rep["trades"]:
        assert t["entry_ts"] < t["exit_ts"]
        assert (t["stop_loss"] < t["entry"]) if t["direction"] == "LONG" else (t["stop_loss"] > t["entry"])
    # trades never overlap
    for a, b in zip(rep["trades"], rep["trades"][1:]):
        assert b["entry_ts"] > a["exit_ts"]


def test_walk_forward_flags(real):
    snap = default_snapshot()
    rep = walk_forward("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap, folds=2,
                       grid={"min_score": [15.0, 25.0], "min_agree": [2]}, start=300)
    assert len(rep["folds"]) == 2
    assert all(t["oos"] for t in rep["trades"])
    assert "flags" in rep["overfitting"]
    assert rep["metrics"]["oos_bars_evaluated"] == sum(f["oos_bars"] for f in rep["folds"])
    assert rep["metrics"]["max_drawdown_scope"] == "worst_single_oos_fold"
    assert rep["metrics"]["max_drawdown_r"] == max(f["oos"]["max_drawdown_r"] or 0 for f in rep["folds"])
    assert rep["metrics"]["sharpe_scope"] == "aggregate_oos_trades_across_disjoint_folds"
    if rep["metrics"]["total_trades"] < 30:
        assert any("LOW SAMPLE" in f for f in rep["overfitting"]["flags"])


def test_simulate_run_respects_daily_loss(real):
    snap = default_snapshot()
    bars = precompute("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap["filters"])
    s = dict(snap["settings"], min_score=5, min_agree=1, max_daily_loss_r=0.5, cooldown_bars=0)
    trades = simulate_run(real["1h"], bars, s, [], "1h")
    by_day = {}
    for t in trades:
        import datetime as dt
        d = dt.datetime.fromtimestamp(t["entry_ts"] / 1000, dt.timezone.utc).date()
        by_day.setdefault(d, []).append(t)
    for d, ts in by_day.items():
        running = 0
        for t in ts[:-1]:
            running += t["result_r"]
        assert running > -0.5 - 1e-9 or len(ts) == 1


def test_300_bar_warmup_is_excluded_from_python_backtest_evaluation(real):
    snap = default_snapshot()
    warmup = 300
    bars = precompute("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap["filters"], start=warmup)
    assert bars[0].i == warmup
    report = backtest("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap, start=warmup)
    assert report["metrics"]["bars_evaluated"] == len(bars)


def test_default_backtest_uses_full_window_as_warmup(real):
    snap = default_snapshot()
    bars = precompute("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap["filters"])
    assert bars[0].i == 300
    report = backtest("XBTUSDTM", "1h", real["1h"], {"4h": real["4h"]}, [], snap)
    assert report["metrics"]["bars_evaluated"] == len(real["1h"]) - 301
    assert all(t["bar_index"] >= 300 for t in report["trades"])


def test_simulate_run_does_not_borrow_candles_past_segment(monkeypatch):
    from types import SimpleNamespace
    import adnani.backtest.engine as engine_module
    from adnani.backtest.engine import PrecomputedBar

    decision = SimpleNamespace(
        is_signal=True, decision="LONG",
        levels=SimpleNamespace(entry=100, stop_loss=98, tp1=102, tp2=104),
        setup_score=80, quality="A", agree=3,
    )
    monkeypatch.setattr(engine_module, "decide", lambda *args: decision)
    candles = [
        C(0, 100, 100, 100, 100),
        C(1, 100, 101, 99, 100),       # no exit level touched
        C(2, 100, 105, 99, 104),       # TP1 and TP2 only beyond segment
    ]
    bars = [PrecomputedBar(0, None, [])]
    settings = {
        "max_daily_loss_r": 3, "signal_expiry_bars": 2,
        "taker_fee": 0, "slippage_bps": 0, "cooldown_bars": 0,
    }

    bounded = simulate_run(candles, bars, settings, [], "1h", end_index_exclusive=2)
    unbounded = simulate_run(candles, bars, settings, [], "1h")

    assert bounded == []
    assert len(unbounded) == 1
    assert unbounded[0]["status"] == "TP1_TP2"


def test_optimizer_returns_no_candidate_when_every_combo_is_below_minimum(monkeypatch):
    import adnani.backtest.engine as engine_module
    from adnani.backtest.engine import optimise

    monkeypatch.setattr(engine_module, "simulate_run", lambda *args, **kwargs: [])
    candles, bars, funding = [], [], []
    settings = {"account_equity": 10_000, "risk_pct": 1}
    best, tried = optimise(candles, bars, settings, funding, "1h",
                           grid={"min_score": [10, 20]}, min_trades=5)
    assert best is None
    assert len(tried) == 2


def test_metrics_sortino_streak_and_sample_status_are_hand_verified():
    from adnani.backtest.metrics import metrics
    trades = [{"result_r": r, "direction": "LONG"} for r in (1.0, -1.0, -1.0, 2.0, -0.5)]
    m = metrics(trades)
    # mean 0.1, downside deviation sqrt((1+1+0.25)/5), sortino = mean/dd*sqrt(n) = 1/3
    assert m["sortino"] == 0.333
    assert m["max_consecutive_losses"] == 2
    assert m["sample_status"] == "INSUFFICIENT_TRADES"
    assert metrics([{"result_r": 1.0}] * 30)["sample_status"] == "OK"
    assert metrics([{"result_r": 1.0}] * 30)["sortino"] is None  # no downside -> undefined, never infinite
