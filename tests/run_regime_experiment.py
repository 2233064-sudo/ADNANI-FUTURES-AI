"""Print an offline, reproducible ADX trend-gate comparison on recorded KuCoin candles."""
from __future__ import annotations

import json

from adnani.backtest.engine import precompute
from adnani.exchange.kucoin import Candle
from adnani.research.regime_experiments import compare_adx_trend_gate
from adnani.research.validation import purged_folds
from tests.conftest import FIX, default_snapshot


def main() -> None:
    raw = json.loads(FIX.read_text())
    candles = {tf: [Candle(*row) for row in raw[tf]] for tf in ("1h", "4h")}
    snapshot = default_snapshot()
    settings = snapshot["settings"]
    bars = precompute("XBTUSDTM", "1h", candles["1h"], {"4h": candles["4h"]}, [],
                      snapshot["filters"])
    horizon = int(settings["signal_expiry_bars"]) + int(settings["cooldown_bars"])
    # The checked-in fixture has 298 evaluable bars, so 4 OOS folds would
    # violate the repository's 50-bars-per-fold minimum. Use 2 and disclose it.
    folds = purged_folds(bars, 2, 0.5, horizon, horizon)
    report = compare_adx_trend_gate(candles["1h"], bars, folds, settings, [], "1h")
    output = {
        "dataset": "repository-recorded KuCoin XBTUSDTM closed candles",
        "symbol": "XBTUSDTM",
        "timeframe": "1h",
        "candles_1h": len(candles["1h"]),
        "candles_4h": len(candles["4h"]),
        "bars_evaluated": len(bars),
        "folds": len(folds),
        "funding_data": "not present in this offline fixture; fee and slippage assumptions remain those in default snapshot",
        "result": report,
        "interpretation": "single-symbol, short-fixture offline diagnostic only; not sufficient for production or a general profitability claim",
    }
    print("ADNANI_ADX_EXPERIMENT_JSON=" + json.dumps(output, sort_keys=True))


if __name__ == "__main__":
    main()
