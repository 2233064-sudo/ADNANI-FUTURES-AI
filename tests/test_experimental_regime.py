import math

import pytest

from adnani.analysis.regime import adx, bollinger_width, classify_regime, rsi_slope


def _trend(n=60):
    closes = [100.0 + i for i in range(n)]
    highs = [c + 1.5 for c in closes]
    lows = [c + 0.5 for c in closes]
    return highs, lows, closes


def test_adx_uses_standard_wilder_warmup_and_separates_direction_from_strength():
    highs, lows, closes = _trend()
    plus_di, minus_di, values = adx(highs, lows, closes, 14)
    assert all(v is None for v in values[:27])
    assert values[27] == pytest.approx(100.0)
    assert values[-1] == pytest.approx(100.0)
    assert plus_di[13] is None
    assert plus_di[14] == pytest.approx(40.0)
    assert minus_di[14] == pytest.approx(0.0)
    assert plus_di[-1] > minus_di[-1]


def test_adx_flat_market_is_zero_after_warmup():
    closes = [100.0] * 40
    highs = [100.5] * 40
    lows = [99.5] * 40
    _, _, values = adx(highs, lows, closes, 14)
    assert values[-1] == pytest.approx(0.0)


def test_adx_rejects_mismatched_inputs_and_bad_period():
    with pytest.raises(ValueError):
        adx([1, 2], [0], [0, 1], 2)
    with pytest.raises(ValueError):
        adx([1], [0], [0], 0)
    with pytest.raises(ValueError):
        adx([1], [0], [0], 1.5)


def test_bollinger_width_is_aligned_normalized_and_zero_for_constant_prices():
    assert all(v is None for v in bollinger_width([100.0] * 19, 20))
    flat = bollinger_width([100.0] * 25, 20)
    assert flat[-1] == pytest.approx(0.0)
    rising = bollinger_width([100.0 + i for i in range(25)], 20)
    assert rising[-1] > 0
    assert len(rising) == 25
    with pytest.raises(ValueError):
        bollinger_width([100.0] * 25, 1.5)


def test_rsi_slope_is_difference_of_closed_rsi_values():
    closes = [100, 99, 101, 98, 102, 100, 104, 101, 106, 103, 109, 105, 112, 108, 116, 111, 120, 115, 124, 119]
    slope = rsi_slope(closes, 5, 1)
    assert all(v is None for v in slope[:6])
    assert slope[-1] is not None
    assert math.isfinite(slope[-1])
    with pytest.raises(ValueError):
        rsi_slope(closes, 5, 1.5)


@pytest.mark.parametrize(("value", "expected"), [
    (None, "unknown"), (float("nan"), "unknown"), ("bad", "unknown"), (True, "unknown"),
    (19.9, "range"), (20.0, "transition"), (22.5, "transition"), (25.0, "transition"),
    (25.1, "trend"),
])
def test_regime_classifier_has_explicit_neutral_band(value, expected):
    assert classify_regime(value) == expected


def test_regime_classifier_rejects_invalid_threshold_types():
    with pytest.raises(ValueError):
        classify_regime(22.0, "20", 25.0)
