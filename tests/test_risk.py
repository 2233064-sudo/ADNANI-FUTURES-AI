import pytest

from adnani import risk as rk

from .conftest import make_candles


def test_position_size_respects_one_percent():
    p = rk.position_size(100.0, 98.0, 10_000, 1.0, 0.0006, 3, multiplier=0.01, lot_size=1, max_leverage=50)
    assert p.risk_amount == 100
    assert p.actual_risk <= 100 + 1e-9
    assert p.lots > 0 and p.qty_base == pytest.approx(p.lots * 0.01)


@pytest.mark.parametrize("bad", [0, -1, 1.01, 5])
def test_risk_cap(bad):
    with pytest.raises(rk.RiskError):
        rk.position_size(100, 98, 10_000, bad, 0.0006, 3)


def test_leverage_cap():
    p = rk.position_size(100, 99.99, 10_000, 1.0, 0, 0, max_leverage=2)
    assert p.capped_by_leverage and p.notional <= 20_000 + 1e-6


def test_costs_included():
    a = rk.position_size(100, 98, 10_000, 1.0, 0, 0)
    b = rk.position_size(100, 98, 10_000, 1.0, 0.0006, 5)
    assert b.qty_base < a.qty_base


def test_net_rr_lower_than_gross():
    gross = 2.0
    net = rk.net_rr("LONG", 100, 99, 102, 0.0006, 3)
    assert 0 < net < gross


def test_net_rr_funding_cost_depends_on_direction_and_rate_sign():
    base_long = rk.net_rr("LONG", 100, 99, 102, 0, 0)
    base_short = rk.net_rr("SHORT", 100, 101, 98, 0, 0)
    positive_rate_long = rk.net_rr("LONG", 100, 99, 102, 0, 0, 0.05)
    positive_rate_short = rk.net_rr("SHORT", 100, 101, 98, 0, 0, 0.05)
    negative_rate_long = rk.net_rr("LONG", 100, 99, 102, 0, 0, -0.05)
    negative_rate_short = rk.net_rr("SHORT", 100, 101, 98, 0, 0, -0.05)
    assert positive_rate_long < base_long < positive_rate_short
    assert negative_rate_short < base_short < negative_rate_long
    with pytest.raises(rk.RiskError):
        rk.net_rr("SIDEWAYS", 100, 99, 102, 0, 0, 0.05)


@pytest.mark.parametrize("d,e,sl,tp", [("LONG", 100, 101, 105), ("LONG", 100, 99, 98), ("SHORT", 100, 99, 95), ("SHORT", 100, 101, 102), ("LONG", 100, 0, 105)])
def test_invalid_levels(d, e, sl, tp):
    with pytest.raises(rk.RiskError):
        rk.validate_levels(d, e, sl, tp)


def test_structural_levels_and_max_atr():
    cs = make_candles([100 + (i % 5) for i in range(50)])
    s = {"sl_lookback": 6, "sl_buffer_atr": 0.2, "sl_min_atr": 0.5, "sl_max_atr": 4.0, "rr_tp1": 1.5, "rr_tp2": 3.0}
    lv = rk.structural_levels("LONG", cs[-1].close, cs, 2.0, s)
    assert lv.stop_loss < lv.entry < lv.tp1 < lv.tp2
    with pytest.raises(rk.RiskError):
        rk.structural_levels("LONG", cs[-1].close, cs, 0.01, s)
    with pytest.raises(rk.RiskError):
        rk.structural_levels("LONG", cs[-1].close, cs, None, s)


def test_portfolio_gate():
    s = {"max_concurrent": 2, "max_daily_loss_r": 3, "max_drawdown_r": 5}
    assert rk.portfolio_gate(rk.portfolio_state(2, [], "2026-01-01"), s).startswith("max concurrent")
    st = rk.portfolio_state(0, [("2026-01-01T01", -1.0)] * 3, "2026-01-01")
    assert "daily loss" in rk.portfolio_gate(st, s)
    st = rk.portfolio_state(0, [("2025-01-01", 2.0)] + [("2025-01-02", -1.0)] * 6, "2026-01-01")
    assert st.drawdown_r == 6 and "drawdown" in rk.portfolio_gate(st, s)
    assert rk.portfolio_gate(rk.portfolio_state(0, [], "x"), s) is None
