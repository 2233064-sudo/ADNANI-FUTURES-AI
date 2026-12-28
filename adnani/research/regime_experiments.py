"""Research-only ADX regime-gate comparisons under close and next-open fills."""
from __future__ import annotations

import datetime as dt
from dataclasses import replace

from ..analysis.regime import adx, classify_regime, rsi_slope
from ..backtest.engine import BARS_PER_YEAR, PrecomputedBar, simulate_run
from ..backtest.metrics import metrics
from ..backtest.sim import simulate
from ..engine.signal_engine import decide
from ..exchange.kucoin import tf_ms
from .validation import run_segment, short


def _day(ms: int) -> str:
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%d")


def simulate_run_next_open(candles, bars, settings, funding, tf,
                           end_index_exclusive: int | None = None,
                           rsi_slope_threshold: float | None = None) -> list[dict]:
    """Research fill model: decide at close i, enter at open i+1, simulate that bar onward.

    Absolute structural SL/TP levels come from the signal candle. If the next
    open has already crossed the stop or TP1, the setup is treated as missed.
    No production/live code calls this helper.
    """
    trades: list[dict] = []
    end = len(candles) if end_index_exclusive is None else min(end_index_exclusive, len(candles))
    busy_until = -1
    day_r: dict[str, float] = {}
    step = tf_ms(tf)
    for bar in bars:
        if bar.i <= busy_until or bar.i + 1 >= end:
            continue
        next_bar = candles[bar.i + 1]
        day = _day(next_bar.ts)
        if day_r.get(day, 0.0) <= -abs(settings["max_daily_loss_r"]):
            continue
        decision = decide(bar.ctx, bar.results, settings)
        if not decision.is_signal:
            continue
        slope = None
        if rsi_slope_threshold is not None:
            slopes = rsi_slope(bar.ctx.closes, 14, 1)
            slope = slopes[-1] if slopes else None
            if slope is None:
                continue
            if decision.decision == "LONG" and slope < rsi_slope_threshold:
                continue
            if decision.decision == "SHORT" and slope > -rsi_slope_threshold:
                continue
        levels = decision.levels
        entry = float(next_bar.open)
        stop, tp1, tp2 = levels.stop_loss, levels.tp1, levels.tp2
        if entry <= 0 or stop is None or tp1 is None:
            continue
        if decision.decision == "LONG":
            if entry <= stop or entry >= tp1:
                continue
        elif decision.decision == "SHORT":
            if entry >= stop or entry <= tp1:
                continue
        else:
            continue

        future = candles[bar.i + 1:end]  # includes the entry candle after its open
        result = simulate(decision.decision, entry, stop, tp1, tp2, next_bar.ts, future,
                          settings["signal_expiry_bars"], settings["taker_fee"],
                          settings["slippage_bps"], funding)
        if result.result_r is None:
            break
        exit_i = bar.i + result.bars_held
        atr = bar.ctx.atr(14)
        deviation = abs(entry - levels.entry) / atr if atr and atr > 0 else None
        trades.append({
            "entry_ts": next_bar.ts,
            "signal_ts": candles[bar.i].ts + step,
            "exit_ts": result.exit_ts,
            "direction": decision.decision,
            "entry": entry,
            "planned_entry": levels.entry,
            "entry_deviation_atr": round(deviation, 4) if deviation is not None else None,
            "rsi_slope": round(slope, 4) if slope is not None else None,
            "stop_loss": stop,
            "tp1": tp1,
            "tp2": tp2,
            "status": result.status,
            "result_r": result.result_r,
            "funding_paid": result.funding,
            "funding_price_basis": result.funding_price_basis,
            "bars": result.bars_held,
            "score": decision.setup_score,
            "quality": decision.quality,
            "bar_index": bar.i,
            "agree": decision.agree,
            "fill_model": "next_bar_open",
        })
        exit_day = _day(result.exit_ts)
        day_r[exit_day] = day_r.get(exit_day, 0.0) + result.result_r
        busy_until = exit_i + settings["cooldown_bars"]
    return trades


def _rvol_threshold_bars(bars, threshold: float):
    """Clone precomputed results and re-score only the existing volume filter."""
    if threshold <= 0:
        raise ValueError("RVOL threshold must be > 0")
    out = []
    for bar in bars:
        results = []
        candle = bar.ctx.last
        for result in bar.results:
            if result.filter_id != "volume" or result.status != "OK":
                results.append(result)
                continue
            rvol = result.metrics.get("rvol")
            if rvol is None:
                results.append(result)
                continue
            vote = (1 if candle.close > candle.open else -1) if rvol >= threshold and candle.close != candle.open else 0
            strength = min(1.0, (rvol - 1.0) / max(0.01, threshold)) if vote else 0.0
            reason = (f"RVOL {rvol:.2f} on {'bull' if vote > 0 else 'bear'} candle"
                      if vote else f"RVOL {rvol:.2f}")
            results.append(replace(result, vote=vote, strength=strength, reason=reason, contribution=0.0))
        out.append(PrecomputedBar(bar.i, bar.ctx, results))
    return out


def compare_rvol_sweep(candles, bars, folds, settings, funding, tf,
                       thresholds=(1.0, 1.3, 1.5, 1.75, 2.0)) -> dict:
    """Sweep the existing volume filter threshold without recomputing indicators."""
    thresholds = tuple(float(value) for value in thresholds)
    if not thresholds or any(value <= 0 for value in thresholds):
        raise ValueError("thresholds must be non-empty positive values")
    oos_span = sum(max(0, fold["oos"][1] - fold["oos"][0]) for fold in folds)
    variants = []
    baseline_metrics = None
    baseline_folds = []
    pending = []
    for threshold in thresholds:
        all_trades = []
        fold_rows = []
        for fold in folds:
            lo, hi = fold["oos"]
            segment = bars[lo:hi]
            if not segment:
                continue
            end_index = bars[hi].i if hi < len(bars) else len(candles)
            variant_bars = _rvol_threshold_bars(segment, threshold)
            trades = simulate_run_next_open(candles, variant_bars, settings, funding, tf, end_index)
            all_trades.extend(trades)
            fold_rows.append({
                "fold": fold["fold"],
                "oos_bars": len(segment),
                "metrics": short(metrics(trades, settings["account_equity"], settings["risk_pct"])),
            })
        aggregate = metrics(all_trades, settings["account_equity"], settings["risk_pct"],
                            BARS_PER_YEAR(tf), oos_span)
        if threshold == 1.3:
            baseline_metrics = aggregate
            baseline_folds = fold_rows
        pending.append((threshold, aggregate, fold_rows))

    for threshold, aggregate, fold_rows in pending:
        beat = sum(
            1 for row in fold_rows
            if row["metrics"]["expectancy_r"] is not None
            and next((base["metrics"]["expectancy_r"] for base in baseline_folds
                      if base["fold"] == row["fold"]), None) is not None
            and row["metrics"]["expectancy_r"] > next(base["metrics"]["expectancy_r"]
                                                       for base in baseline_folds if base["fold"] == row["fold"])
        ) if baseline_folds else 0
        enough = aggregate["total_trades"] >= 30
        positive = aggregate["profit_factor"] is not None and aggregate["profit_factor"] > 1 and (aggregate["expectancy_r"] or 0) > 0
        stable = bool(fold_rows) and beat >= max(1, int(len(fold_rows) * 0.75 + 0.999))
        status = "PRELIMINARY_CANDIDATE" if enough and positive and stable else (
            "INSUFFICIENT_SAMPLE" if not enough else "NOT_SUPPORTED"
        )
        variants.append({
            "threshold": threshold,
            "metrics": aggregate,
            "folds": fold_rows,
            "folds_where_beats_1_3": beat,
            "status": status,
        })
    return {
        "applied": False,
        "fill_model": "next_bar_open",
        "baseline_threshold": 1.3,
        "baseline": baseline_metrics,
        "variants": variants,
        "note": ("Only the existing volume filter's RVOL vote threshold changes. "
                 "The period, min_rvol blocker, weights, other filters and signal settings remain unchanged. "
                 "This is research-only and does not change production defaults."),
    }



def compare_rsi_slope_sweep(candles, bars, folds, settings, funding, tf,
                            thresholds=(None, 0.0, 0.5, 1.0, 2.0)) -> dict:
    """Compare next-open OOS results with optional directional RSI-slope gates."""
    if not thresholds or any(value is not None and value < 0 for value in thresholds):
        raise ValueError("RSI slope thresholds must be non-empty and non-negative")
    oos_span = sum(max(0, fold["oos"][1] - fold["oos"][0]) for fold in folds)
    variants = []
    baseline_metrics = None
    baseline_folds = []
    pending = []
    for threshold in thresholds:
        all_trades = []
        fold_rows = []
        for fold in folds:
            lo, hi = fold["oos"]
            segment = bars[lo:hi]
            if not segment:
                continue
            end_index = bars[hi].i if hi < len(bars) else len(candles)
            trades = simulate_run_next_open(candles, segment, settings, funding, tf,
                                            end_index, rsi_slope_threshold=threshold)
            all_trades.extend(trades)
            fold_rows.append({
                "fold": fold["fold"],
                "oos_bars": len(segment),
                "metrics": short(metrics(trades, settings["account_equity"], settings["risk_pct"])),
            })
        aggregate = metrics(all_trades, settings["account_equity"], settings["risk_pct"],
                            BARS_PER_YEAR(tf), oos_span)
        if threshold is None:
            baseline_metrics = aggregate
            baseline_folds = fold_rows
        pending.append((threshold, aggregate, fold_rows))

    for threshold, aggregate, fold_rows in pending:
        beat = sum(
            1 for row in fold_rows
            if row["metrics"]["expectancy_r"] is not None
            and next((base["metrics"]["expectancy_r"] for base in baseline_folds
                      if base["fold"] == row["fold"]), None) is not None
            and row["metrics"]["expectancy_r"] > next(base["metrics"]["expectancy_r"]
                                                       for base in baseline_folds if base["fold"] == row["fold"])
        ) if baseline_folds else 0
        enough = aggregate["total_trades"] >= 30
        positive = aggregate["profit_factor"] is not None and aggregate["profit_factor"] > 1 and (aggregate["expectancy_r"] or 0) > 0
        stable = bool(fold_rows) and beat >= max(1, int(len(fold_rows) * 0.75 + 0.999))
        status = "PRELIMINARY_CANDIDATE" if enough and positive and stable else (
            "INSUFFICIENT_SAMPLE" if not enough else "NOT_SUPPORTED"
        )
        variants.append({
            "threshold": threshold,
            "metrics": aggregate,
            "folds": fold_rows,
            "folds_where_beats_no_gate": beat,
            "status": status,
        })
    return {
        "applied": False,
        "fill_model": "next_bar_open",
        "baseline": baseline_metrics,
        "variants": variants,
        "rule": "LONG requires RSI slope >= threshold; SHORT requires RSI slope <= -threshold; None means no gate.",
        "note": "RSI slope is a directional confirmation only; thresholds are research hypotheses and defaults remain unchanged.",
    }


def compare_adx_trend_gate(candles, bars, folds, settings, funding, tf,
                           period: int = 14, range_below: float = 20.0,
                           trend_above: float = 25.0,
                           fill_model: str = "signal_close") -> dict:
    """Compare baseline OOS trades with ADX>trend_above under one fill model."""
    if fill_model not in {"signal_close", "next_bar_open"}:
        raise ValueError("fill_model must be signal_close or next_bar_open")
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
        trend_bars = [bar for bar in segment if tags[bar.i] == "trend"]
        if fill_model == "signal_close":
            baseline = run_segment(candles, bars, (lo, hi), settings, funding, tf)
            gated = simulate_run(candles, trend_bars, settings, funding, tf, end_index)
        else:
            baseline = simulate_run_next_open(candles, segment, settings, funding, tf, end_index)
            gated = simulate_run_next_open(candles, trend_bars, settings, funding, tf, end_index)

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
    execution = ("Signal-close entry price plus configured fee/slippage; not a next-bar-open fill."
                 if fill_model == "signal_close" else
                 "Next candle open after signal close, entry candle included in path; configured fee/slippage and funding applied. "
                 "Absolute SL/TP levels remain those from signal candle; opens beyond SL/TP1 are skipped.")
    return {
        "status": verdict,
        "applied": False,
        "production_eligible": False,
        "fill_model": fill_model,
        "execution_model": execution,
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
