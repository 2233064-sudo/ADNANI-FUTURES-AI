"""Research-only ADX regime-gate comparison; never changes live settings."""
from __future__ import annotations

from ..analysis.regime import adx, classify_regime
from ..backtest.engine import BARS_PER_YEAR, simulate_run
from ..backtest.metrics import metrics
from .validation import run_segment, short


def compare_adx_trend_gate(candles, bars, folds, settings, funding, tf,
                           period: int = 14, range_below: float = 20.0,
                           trend_above: float = 25.0) -> dict:
    """Compare baseline OOS trades with a diagnostic ADX>trend_above entry gate.

    Only bars in each fold's OOS slice are considered. Each ADX value is
    calculated from that bar's own closed-candle context. The gate is not
    connected to the production engine. No mean-reversion strategy is assumed.
    """
    baseline_all, gated_all = [], []
    regime_counts = {"range": 0, "transition": 0, "trend": 0, "unknown": 0}
    baseline_by_regime = {key: [] for key in regime_counts}
    fold_rows = []
    oos_span = 0

    for fold in folds:
        lo, hi = fold["oos"]
        segment = bars[lo:hi]
        if not segment:
            continue
        oos_span += len(segment)
        tags: dict[int, str] = {}
        for bar in segment:
            _, _, values = adx(bar.ctx.highs, bar.ctx.lows, bar.ctx.closes, period)
            value = values[-1] if values else None
            tag = classify_regime(value, range_below, trend_above)
            tags[bar.i] = tag
            regime_counts[tag] += 1

        end_index = bars[hi].i if hi < len(bars) else len(candles)
        baseline = run_segment(candles, bars, (lo, hi), settings, funding, tf)
        trend_bars = [bar for bar in segment if tags[bar.i] == "trend"]
        gated = simulate_run(candles, trend_bars, settings, funding, tf, end_index)

        for trade in baseline:
            tag = tags.get(trade["bar_index"], "unknown")
            trade["adx_regime"] = tag
            baseline_by_regime[tag].append(trade)
        baseline_all.extend(baseline)
        gated_all.extend(gated)

        bm = metrics(baseline, settings["account_equity"], settings["risk_pct"])
        gm = metrics(gated, settings["account_equity"], settings["risk_pct"])
        fold_rows.append({
            "fold": fold["fold"],
            "oos_bars": len(segment),
            "regime_bars": {key: sum(1 for value in tags.values() if value == key) for key in regime_counts},
            "baseline": short(bm),
            "adx_trend_gate": short(gm),
        })

    baseline_metrics = metrics(baseline_all, settings["account_equity"], settings["risk_pct"],
                               BARS_PER_YEAR(tf), oos_span)
    gated_metrics = metrics(gated_all, settings["account_equity"], settings["risk_pct"],
                            BARS_PER_YEAR(tf), oos_span)
    baseline_regime_metrics = {
        key: short(metrics(trades, settings["account_equity"], settings["risk_pct"]))
        for key, trades in baseline_by_regime.items()
    }
    beat_folds = sum(
        1 for row in fold_rows
        if row["adx_trend_gate"]["expectancy_r"] is not None
        and row["baseline"]["expectancy_r"] is not None
        and row["adx_trend_gate"]["expectancy_r"] > row["baseline"]["expectancy_r"]
    )
    enough = gated_metrics["total_trades"] >= 30
    positive = (gated_metrics["profit_factor"] is not None
                and gated_metrics["profit_factor"] > 1
                and (gated_metrics["expectancy_r"] or 0) > 0)
    stable = bool(fold_rows) and beat_folds >= max(1, int(len(fold_rows) * 0.75 + 0.999))
    verdict = "PRELIMINARY_CANDIDATE" if enough and positive and stable else (
        "INSUFFICIENT_SAMPLE" if not enough else "NOT_SUPPORTED"
    )
    return {
        "status": verdict,
        "applied": False,
        "production_eligible": False,
        "execution_model": ("Existing backtest proxy: signal-close entry price plus configured fee/slippage; "
                            "not a next-bar-open executable fill. Compare variants only; do not treat as live-fill PnL."),
        "gate": {"indicator": "ADX", "period": period, "rule": f"ADX > {trend_above}",
                 "range_below": range_below, "transition_band": [range_below, trend_above]},
        "baseline": baseline_metrics,
        "adx_trend_gate": gated_metrics,
        "baseline_trades_by_regime": baseline_regime_metrics,
        "regime_bar_counts": regime_counts,
        "folds": fold_rows,
        "folds_where_gate_beats_baseline": beat_folds,
        "note": ("ADX is strength-only; +DI/-DI are not used to select direction. "
                 "This tests a trend-only gate, not a mean-reversion strategy. "
                 "A preliminary candidate is not proof of an edge and must pass broader multi-symbol OOS validation."),
    }
