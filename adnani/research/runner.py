"""`python -m adnani research SYMBOL TF` – full OOS research report on real KuCoin data (read-only for settings)."""
from __future__ import annotations

import json
import time
from pathlib import Path

from .. import marketdata as md
from ..backtest.engine import precompute
from ..engine.signal_engine import MIN_BARS  # noqa: F401  (documented warm-up)
from ..exchange.kucoin import tf_ms
from ..filters.library import HTF_MAP
from ..settings_store import SettingsStore
from . import optimizer, validation as v
from .regime_experiments import compare_adx_trend_gate, compare_rvol_sweep, compare_rsi_slope_sweep


def research(db_path: Path, client, symbol: str, tf: str, days: int = 365, folds: int = 4, is_ratio: float = 0.5,
             embargo: int | None = None, with_ablation: bool = True, with_grid: bool = True, progress=None) -> dict:
    t0 = time.time()
    snap = SettingsStore(db_path).snapshot()
    s = snap["settings"]
    hcfg = snap["filters"]["htf"]["params"]["timeframe"]
    htf_tf = HTF_MAP.get(tf) if hcfg == "auto" else hcfg
    end = client.server_time()
    start = end - days * 86_400_000
    candles = md.history(client, db_path, symbol, tf, start, end)
    htf = {}
    if htf_tf and tf_ms(htf_tf) > tf_ms(tf):
        htf[htf_tf] = md.history(client, db_path, symbol, htf_tf, start - 400 * tf_ms(htf_tf), end)
    funding = md.sync_funding(client, db_path, symbol, start - 86_400_000, end)
    bars = precompute(symbol, tf, candles, htf, funding, snap["filters"], progress=progress)
    horizon = int(s["signal_expiry_bars"]) + int(s["cooldown_bars"])
    emb = horizon if embargo is None else embargo
    fl = v.purged_folds(bars, folds, is_ratio, horizon, emb)
    ev = v.oos_evaluation(candles, bars, fl, s, funding, tf)
    is_all = v.run_segment(candles, bars, fl[-1]["is"], s, funding, tf)
    enabled = [k for k, x in snap["filters"].items() if x["enabled"]]
    rep = {
        "symbol": symbol, "timeframe": tf, "days": days, "candles": len(candles), "bars_evaluated": len(bars), "funding_points": len(funding),
        "data_source": "KuCoin Futures public REST (real klines + funding); OI/CVD history unavailable in backtest -> NO_DATA, never counted as confirmation",
        "method": {"folds": folds, "is_ratio": is_ratio, "purge_bars": horizon, "embargo_bars": emb, "costs": {"taker_fee": s["taker_fee"], "slippage_bps": s["slippage_bps"], "funding": "historical, charged per settlement"}},
        "oos": v.short(ev["oos"]), "oos_full": ev["oos"], "is_last_fold": ev["is_last"], "folds": ev["folds"],
        "verdict": v.stability_verdict(ev),
        "breakdowns": v.breakdowns(ev["trades"], candles),
        "filter_confirmation": v.filter_confirmation_stats(ev["trades"], {b.i: b for b in bars}),
        "calibration": v.calibration(is_all, ev["trades"]),
        "monte_carlo": v.monte_carlo(ev["trades"]),
        "adx_regime_experiment": compare_adx_trend_gate(candles, bars, fl, s, funding, tf),
        "adx_regime_experiment_next_open": compare_adx_trend_gate(candles, bars, fl, s, funding, tf, fill_model="next_bar_open"),
        "rvol_sweep_next_open": compare_rvol_sweep(candles, bars, fl, s, funding, tf),
        "rsi_slope_sweep_next_open": compare_rsi_slope_sweep(candles, bars, fl, s, funding, tf),
    }
    if with_ablation:
        rep["ablation"] = v.ablation(candles, bars, fl, s, funding, tf, enabled)
    if with_grid:
        rep["stability_grid"] = v.stability_grid(candles, bars, fl, s, funding, tf, {"min_score": [30.0, 40.0, 50.0], "min_agree": [3, 4, 5]})
        rep["proposal"] = optimizer.propose(candles, bars, fl, s, funding, tf)
    rep["runtime_sec"] = round(time.time() - t0, 1)
    return rep


def write(rep: dict, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    p = out_dir / f"research_{rep['symbol']}_{rep['timeframe']}_{rep['days']}d.json"
    p.write_text(json.dumps(rep, indent=2, default=str))
    return p
