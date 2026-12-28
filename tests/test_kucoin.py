import pytest

from adnani.exchange.kucoin import ExchangeError, normalize_funding_history

H = 3_600_000


def test_funding_history_treats_null_data_as_no_events():
    assert normalize_funding_history(None, 0, 8 * H) == []


def test_funding_history_normalizes_sorting_and_identical_duplicates():
    rows = [
        {"timepoint": 8 * H, "fundingRate": "0.0001"},
        {"timepoint": 0, "fundingRate": -0.0002},
        {"timepoint": 8 * H, "fundingRate": 0.0001},
    ]
    assert normalize_funding_history(rows, 0, 8 * H) == [(0, -0.0002), (8 * H, 0.0001)]


@pytest.mark.parametrize("rows", [
    {},
    [None],
    [{"timepoint": 1}],
    [{"fundingRate": 0.0001}],
    [{"timepoint": " ", "fundingRate": 0.0001}],
    [{"timepoint": 1, "fundingRate": ""}],
    [{"timepoint": True, "fundingRate": 0.0001}],
])
def test_funding_history_rejects_missing_or_malformed_rows(rows):
    with pytest.raises(ExchangeError):
        normalize_funding_history(rows, 0, 8 * H)


@pytest.mark.parametrize("rows", [
    [{"timepoint": 9 * H, "fundingRate": 0.0001}],
    [{"timepoint": 1.5, "fundingRate": 0.0001}],
    [{"timepoint": 1, "fundingRate": "not-a-rate"}],
    [{"timepoint": 1, "fundingRate": float("nan")}],
    [{"timepoint": 1, "fundingRate": float("inf")}],
])
def test_funding_history_rejects_out_of_range_and_non_finite_values(rows):
    with pytest.raises(ExchangeError):
        normalize_funding_history(rows, 0, 8 * H)


def test_funding_history_rejects_conflicting_duplicate_timestamps():
    rows = [
        {"timepoint": H, "fundingRate": 0.0001},
        {"timepoint": H, "fundingRate": 0.0002},
    ]
    with pytest.raises(ExchangeError, match="conflicting funding rates"):
        normalize_funding_history(rows, 0, 8 * H)
