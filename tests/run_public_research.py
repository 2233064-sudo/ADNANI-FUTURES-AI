"""Run a bounded public-KuCoin OOS matrix in an isolated temporary SQLite DB."""
from __future__ import annotations

import json
import tempfile
from pathlib import Path

from adnani import db as dbm
from adnani.exchange.kucoin import KuCoinFuturesClient
from adnani.research.runner import research
from adnani.settings_store import SettingsStore


def main() -> None:
    # Five liquid contracts. One year is retained for 1h; the 4h sample is
    # extended to two years to test whether promising low-count observations
    # survive a larger out-of-sample trade sample.
    symbols = ("XBTUSDTM", "ETHUSDTM", "SOLUSDTM", "XRPUSDTM", "DOGEUSDTM")
    timeframes = ("1h", "4h")
    results = []
    with tempfile.TemporaryDirectory(prefix="adnani-public-research-") as temp:
        db_path = Path(temp) / "research.sqlite"
        dbm.migrate(db_path)
        SettingsStore(db_path).init_defaults()
        client = KuCoinFuturesClient(timeout=15, retries=2, min_interval=0.2)
        for timeframe in timeframes:
            days = 365 if timeframe == "1h" else 730
            for symbol in symbols:
                try:
                    rep = research(db_path, client, symbol, timeframe, days=days, folds=4,
                                   is_ratio=0.5, with_ablation=False, with_grid=False)
                    gate = rep["adx_regime_experiment"]
                    next_open = rep["adx_regime_experiment_next_open"]
                    rvol_sweep = rep["rvol_sweep_next_open"]
                    rsi_slope_sweep = rep["rsi_slope_sweep_next_open"]
                    results.append({
                        "symbol": symbol,
                        "timeframe": timeframe,
                        "period_days": days,
                        "candles": rep["candles"],
                        "bars_evaluated": rep["bars_evaluated"],
                        "funding_points": rep["funding_points"],
                        "baseline_oos": rep["oos"],
                        "adx_trend_gate_oos": gate["adx_trend_gate"],
                        "next_open_baseline_oos": next_open["baseline"],
                        "next_open_adx_trend_gate_oos": next_open["adx_trend_gate"],
                        "next_open_gate_status": next_open["status"],
                        "rvol_sweep_next_open": rvol_sweep,
                        "rsi_slope_sweep_next_open": rsi_slope_sweep,
                        "gate_status": gate["status"],
                        "regime_bar_counts": gate["regime_bar_counts"],
                        "folds_where_gate_beats_baseline": gate["folds_where_gate_beats_baseline"],
                        "folds": gate["folds"],
                        "execution_model": gate["execution_model"],
                        "verdict": rep["verdict"],
                    })
                except Exception as exc:  # public API/rate-limit failures are recorded per case
                    results.append({
                        "symbol": symbol,
                        "timeframe": timeframe,
                        "period_days": days,
                        "error": f"{type(exc).__name__}: {exc}",
                    })
    completed = sum("error" not in row for row in results)
    print("ADNANI_PUBLIC_KUCOIN_RESEARCH_JSON=" + json.dumps({
        "period_days_by_timeframe": {"1h": 365, "4h": 730},
        "timeframes": list(timeframes),
        "symbols": list(symbols),
        "expected_cases": len(symbols) * len(timeframes),
        "completed_cases": completed,
        "failed_cases": len(results) - completed,
        "matrix_complete": completed == len(symbols) * len(timeframes),
        "data_source": "KuCoin public Futures REST",
        "database": "temporary SQLite only; deleted at process exit",
        "production_changes": False,
        "results": results,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
