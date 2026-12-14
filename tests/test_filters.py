"""Independent tests for every filter: enabled, disabled, insufficient data, data-fetch error."""
import pytest

from adnani.engine.context import MarketContext
from adnani.engine.signal_engine import run_filter
from adnani.filters import DISABLED, ERROR, NO_DATA, OK, REGISTRY
from adnani.filters.base import validate_params
from adnani.exchange.kucoin import tf_ms

from .conftest import make_candles, trend

ORDERFLOW_SOURCES = {"volume_delta": "trades", "cvd": "trades", "open_interest": "open_interest", "funding_rate": "funding", "htf": "htf"}


def live_ctx(real, **kw):
    trades = [{"ts": i, "size": 5 + i % 4, "price": str(real["1h"][-1].close + i), "side": "buy" if i % 4 else "sell"} for i in range(100)]
    last = real["1h"][-1]
    end = last.ts + tf_ms("1h")
    oi = [(end - 300 * 60_000, 1_000_000, last.close * 0.99), (end, 1_020_000, last.close)]
    base = dict(htf_candles={"4h": real["4h"]}, trades=trades, oi_series=oi, funding_rate=0.0001, mode="live")
    base.update(kw)
    return MarketContext("XBTUSDTM", "1h", real["1h"], **base)


def cfg(fid, enabled=True, **params):
    p = REGISTRY[fid].defaults()
    p.update(params)
    return {"enabled": enabled, "params": p}


@pytest.mark.parametrize("fid", list(REGISTRY))
def test_enabled_on_real_data_returns_valid_result(fid, real):
    r = run_filter(fid, cfg(fid), live_ctx(real))
    assert r.status == OK, r.reason
    assert r.vote in (-1, 0, 1)
    assert 0.0 <= r.strength <= 1.0
    assert set(r.blocks) <= {"LONG", "SHORT"}
    assert r.reason
    if not REGISTRY[fid].directional:
        assert r.vote == 0


@pytest.mark.parametrize("fid", list(REGISTRY))
def test_disabled(fid, real):
    r = run_filter(fid, cfg(fid, enabled=False), live_ctx(real))
    assert r.status == DISABLED and r.vote == 0 and r.blocks == []


@pytest.mark.parametrize("fid", list(REGISTRY))
def test_insufficient_data_is_no_data_not_error(fid, real):
    ctx = MarketContext("XBTUSDTM", "1h", real["1h"][:12], htf_candles={"4h": real["4h"][:3]}, trades=[], oi_series=[],
                        funding_rate=None)
    r = run_filter(fid, cfg(fid), ctx)
    assert r.status == NO_DATA, (fid, r.status, r.reason)


@pytest.mark.parametrize("fid", list(REGISTRY))
def test_data_fetch_error(fid, real):
    errs = {s: "timeout" for s in ("trades", "open_interest", "funding", "htf")}
    r = run_filter(fid, cfg(fid), live_ctx(real, data_errors=errs))
    if fid in ORDERFLOW_SOURCES:
        assert r.status == ERROR and "data fetch failed" in r.reason
    else:
        assert r.status == OK  # candle-only filters are unaffected by other sources failing


@pytest.mark.parametrize("fid", list(REGISTRY))
def test_defaults_validate(fid):
    spec = REGISTRY[fid]
    assert validate_params(spec, spec.defaults(), partial=False) == spec.defaults()


def test_exception_in_filter_is_isolated(real, monkeypatch):
    spec = REGISTRY["ema"]
    monkeypatch.setattr(spec, "func", lambda ctx, p: 1 / 0)
    r = run_filter("ema", cfg("ema"), live_ctx(real))
    assert r.status == ERROR and "ZeroDivisionError" in r.reason


def test_backtest_mode_orderflow_no_data(real):
    ctx = live_ctx(real, mode="backtest")
    for fid in ("volume_delta", "cvd", "open_interest"):
        assert run_filter(fid, cfg(fid), ctx).status == NO_DATA


# ---------------------------------------------------------------- logic
def ctx_of(closes, **kw):
    return MarketContext("TESTUSDTM", "1h", make_candles(closes, **kw))


def test_ema_uptrend_votes_long():
    r = run_filter("ema", cfg("ema", trend=0), ctx_of([100 * 1.004 ** i for i in range(300)]))
    assert r.vote == 1 and r.blocks == []


def test_ema_trend_blocks_counter_trend():
    r = run_filter("ema", cfg("ema"), ctx_of([100 * 0.997 ** i for i in range(300)]))
    assert r.vote == -1 and r.blocks == ["LONG"]


def test_ema_invalid_periods_is_error():
    r = run_filter("ema", cfg("ema", fast=50, slow=21), ctx_of(trend()))
    assert r.status == ERROR


def test_rsi_overbought_blocks_long():
    r = run_filter("rsi", cfg("rsi"), ctx_of([100 * 1.01 ** i for i in range(100)]))
    assert "LONG" in r.blocks and r.metrics["rsi"] > 75


def test_market_structure_bull_on_rising_zigzag():
    r = run_filter("market_structure", cfg("market_structure"), ctx_of(trend(300, step=0.004, wave=0.03)))
    assert r.vote == 1, r.reason


def test_market_structure_bear_on_falling_zigzag():
    r = run_filter("market_structure", cfg("market_structure"), ctx_of(trend(300, step=-0.004, wave=0.03)))
    assert r.vote == -1, r.reason


def test_volume_spike_and_low_volume_gate():
    closes = trend(100)
    vols = [100.0] * 99 + [400.0]
    r = run_filter("volume", cfg("volume"), ctx_of(closes, vols=vols))
    assert r.metrics["rvol"] == pytest.approx(4.0) and r.vote != 0
    vols = [100.0] * 99 + [10.0]
    r = run_filter("volume", cfg("volume"), ctx_of(closes, vols=vols))
    assert r.blocks == ["LONG", "SHORT"]


def test_funding_extreme_blocks_crowded_side(real):
    r = run_filter("funding_rate", cfg("funding_rate"), live_ctx(real, funding_rate=0.002))
    assert r.blocks == ["LONG"] and r.vote == -1
    r = run_filter("funding_rate", cfg("funding_rate"), live_ctx(real, funding_rate=-0.002))
    assert r.blocks == ["SHORT"] and r.vote == 1


def test_open_interest_rising_with_price(real):
    r = run_filter("open_interest", cfg("open_interest", lookback_minutes=240), live_ctx(real))
    assert r.metrics["oi_change_pct"] == pytest.approx(2.0)
    assert r.vote == 1  # price above baseline mark price
    short = live_ctx(real, oi_series=[(1, 1, 1)])
    assert run_filter("open_interest", cfg("open_interest"), short).status == NO_DATA


def test_volume_delta_sign(real):
    buys = [{"ts": i, "size": 10, "price": "1", "side": "buy"} for i in range(50)]
    r = run_filter("volume_delta", cfg("volume_delta"), live_ctx(real, trades=buys))
    assert r.vote == 1 and r.metrics["delta_ratio"] == 1.0
    sells = [dict(t, side="sell") for t in buys]
    assert run_filter("volume_delta", cfg("volume_delta"), live_ctx(real, trades=sells)).vote == -1


def test_cvd_divergence_blocks(real):
    # price rising while sellers dominate -> bearish divergence blocks LONG
    tr = [{"ts": i, "size": 10, "price": str(100 + i), "side": "sell"} for i in range(60)]
    r = run_filter("cvd", cfg("cvd"), live_ctx(real, trades=tr))
    assert r.vote == -1 and r.blocks == ["LONG"]


def test_htf_has_no_lookahead(real):
    """HTF candles that close after the evaluation bar must be ignored."""
    ctx = live_ctx(real)
    cut = MarketContext("XBTUSDTM", "1h", real["1h"][:400], htf_candles={"4h": real["4h"]})
    r_full = run_filter("htf", cfg("htf"), cut)
    visible = [c for c in real["4h"] if c.ts + tf_ms("4h") <= cut.bar_close_ms]
    cut2 = MarketContext("XBTUSDTM", "1h", real["1h"][:400], htf_candles={"4h": visible})
    r_vis = run_filter("htf", cfg("htf"), cut2)
    assert (r_full.vote, r_full.reason) == (r_vis.vote, r_vis.reason)
    assert ctx  # silence


def test_htf_must_be_higher():
    r = run_filter("htf", cfg("htf", timeframe="15m"), ctx_of(trend()))
    assert r.status == ERROR


def test_volatility_gate_dead_market():
    closes = trend(250, wave=0.03) + [trend(250, wave=0.03)[-1]] * 60  # volatility collapses
    r = run_filter("volatility", cfg("volatility"), ctx_of(closes, spread=0.0001))
    assert r.status == OK and r.blocks == ["LONG", "SHORT"]


def test_fvg_detects_gap():
    closes = [100.0] * 40 + [100, 108, 116]
    cs = make_candles(closes, spread=0.001)
    r = run_filter("fvg", cfg("fvg"), MarketContext("T", "1h", cs))
    assert r.vote == 1 and "FVG" in r.reason


def test_liquidity_sweep_detection():
    from adnani.exchange.kucoin import Candle
    cs = make_candles(trend(80, step=0.0, wave=0.02, period=10), spread=0.002)
    lows = sorted(cs[:-4], key=lambda c: c.low)
    swing_low = min(c.low for c in cs[-30:-5])
    last = cs[-1]
    sweep = Candle(last.ts + 3_600_000, last.close, last.close * 1.002, swing_low * 0.995, swing_low * 1.003, 100, 0)
    r = run_filter("liquidity_sweep", cfg("liquidity_sweep"), MarketContext("T", "1h", cs + [sweep]))
    assert r.vote == 1, r.reason
    assert lows
