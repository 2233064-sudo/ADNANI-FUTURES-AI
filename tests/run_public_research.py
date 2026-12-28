"""Run a bounded public-KuCoin OOS research comparison in an isolated temporary SQLite DB."""
from __future__ import annotations

import json
import tempfile
from pathlib import Path

from adnani import db as dbm
from adnani.exchange.kucoin import KuCoinFuturesClient
from adnani.research.runner import research
from adnani.settings_store import SettingsStore


def main() -> None:
    symbols = ("XBTUSDTM", "ETHUSDTM", "SOLUSDTM")
    results = []
    with tempfile.TemporaryDirectory(prefix="adnani-public-research-") as temp:
        db_path = Path(temp) / "research.sqlite"
        dbm.migrate(db_path)
        SettingsStore(db_path).init_defaults()
        client = KuCoinFuturesClient(timeout=15, retries=2, min_interval=0.2)
        for symbol in symbols:
            try:
                rep = research(db_path, client, symbol, "1h", days=365, folds=4,
                               is_ratio=0.5, with_ablation=False, with_grid=False)
                gate = rep["adx_regime_experiment"]
                next_open = rep["adx_regime_experiment_next_open"]
                rvol_sweep = rep["rvol_sweep_next_open"]
                rsi_slope_sweep = rep["rsi_slope_sweep_next_open"]
                results.append({
                    "symbol": symbol,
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
            except Exception as exc:  # public API/rate-limit failures are recorded per symbol
                results.append({"symbol": symbol, "error": f"{type(exc).__name__}: {exc}"})
    print("ADNANI_PUBLIC_KUCOIN_RESEARCH_JSON=" + json.dumps({
        "period_days": 365,
        "timeframe": "1h",
        "symbols": list(symbols),
        "data_source": "KuCoin public Futures REST",
        "database": "temporary SQLite only; deleted at process exit",
        "production_changes": False,
        "results": results,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
