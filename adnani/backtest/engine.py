"""Event-driven backtester, walk-forward / out-of-sample validation,
parameter optimisation and overfitting detection.

No look-ahead:
  * at bar i the context holds only candles[..i] (all closed)
  * HTF candles are included only if they closed at or before bar i's close
  * funding rate used is the last one published at or before bar i's close
  * the trade is simulated on candles[i+1..] only
Order-flow filters needing the live trade tape / OI history report NO_DATA.
"""
from __future__ import annotations

import bisect
import itertools
import logging
from dataclasses import dataclass

from ..engine.context import MarketContext
from ..engine.signal_engine import MIN_BARS, compute_results, decide
from ..exchange.kucoin import Candle, tf_ms
from .metrics import metrics
from .sim import simulate

log = logging.getLogger(__name__)


@dataclass
class PrecomputedBar:
    i: int
    ctx: MarketContext
    results: list


def precompute(symbol: str, tf: str, candles: list[Candle], htf: dict[str, list[Candle]], funding: list[tuple[int, float]],
               filters_cfg: dict, window: int = 300, start: int | None = None, end: int | None = None,
               progress=None) -> list[PrecomputedBar]:
    """Run all filters bar-by-bar (expensive part, done once per filter configuration)."""
    step = tf_ms(tf)
    f_ts = [t for t, _ in funding]
    htf_ts = {k: [c.ts + tf_ms(k) for c in v] for k, v in htf.items()}  # close times
    first = max(MIN_BARS, window if start is None else start)
    last = min(len(candles) - 2, end if end is not None else len(candles) - 2)
    out = []
    for i in range(first, last + 1):
        close_ms = candles[i].ts + step
        h = {k: v[max(0, bisect.bisect_right(htf_ts[k], close_ms) - 400):bisect.bisect_right(htf_ts[k], close_ms)] for k, v in htf.items()}
        fi = bisect.bisect_right(f_ts, close_ms) - 1
        ctx = MarketContext(symbol, tf, candles[max(0, i - window + 1):i + 1], htf_candles=h,
                            funding_rate=funding[fi][1] if fi >= 0 else None, mode="backtest")
        results = compute_results(ctx, filters_cfg)
        # keep memory small: decide() only needs last candles + ATR14
        atr14 = ctx.atr(14)
        ctx.candles = ctx.candles[-100:]
        ctx.htf_candles = {}
        ctx._cache = {"atr14": [atr14]}
        out.append(PrecomputedBar(i, ctx, results))
        if progress and (i - first) % 200 == 0:
            progress(i - first, last - first + 1)
    return out


def simulate_run(candles: list[Candle], bars: list[PrecomputedBar], settings: dict, funding: list[tuple[int, float]],
                 tf: str, end_index_exclusive: int | None = None) -> list[dict]:
    """Fast stage: apply engine settings to precomputed filter results and simulate trades."""
    trades: list[dict] = []
    end_index_exclusive = len(candles) if end_index_exclusive is None else min(end_index_exclusive, len(candles))
    busy_until = -1
    day_r: dict[str, float] = {}
    step = tf_ms(tf)
    for b in bars:
        if b.i <= busy_until:
            continue
        day = _day(candles[b.i].ts)
        if day_r.get(day, 0.0) <= -abs(settings["max_daily_loss_r"]):
            continue
        d = decide(b.ctx, b.results, settings)
        if not d.is_signal:
            continue
        lv = d.levels
        future = candles[b.i + 1:end_index_exclusive]
        r = simulate(d.decision, lv.entry, lv.stop_loss, lv.tp1, lv.tp2, candles[b.i].ts + step, future,
                     settings["signal_expiry_bars"], settings["taker_fee"], settings["slippage_bps"], funding)
        if r.result_r is None:  # ran out of data: not counted (would need future info)
            break
        exit_i = b.i + r.bars_held
        trades.append({"entry_ts": candles[b.i].ts + step, "exit_ts": r.exit_ts, "direction": d.decision,
                       "entry": lv.entry, "stop_loss": lv.stop_loss, "tp1": lv.tp1, "tp2": lv.tp2, "status": r.status,
                       "result_r": r.result_r, "funding_paid": r.funding,
                       "funding_price_basis": r.funding_price_basis, "bars": r.bars_held, "score": d.setup_score, "quality": d.quality,
                       "bar_index": b.i, "agree": d.agree})
        exit_day = _day(r.exit_ts)
        day_r[exit_day] = day_r.get(exit_day, 0.0) + r.result_r
        busy_until = exit_i + settings["cooldown_bars"]
    return trades


def _day(ms: int) -> str:
    import datetime as dt
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%d")


BARS_PER_YEAR = lambda tf: 365 * 24 * 3_600_000 / tf_ms(tf)  # noqa: E731


def backtest(symbol: str, tf: str, candles: list[Candle], htf: dict, funding: list, snapshot: dict,
             window: int = 300, progress=None, start: int | None = None) -> dict:
    """Backtest from an explicit first evaluation index; earlier candles are warm-up only."""
    bars = precompute(symbol, tf, candles, htf, funding, snapshot["filters"], window, start=start, progress=progress)
    trades = simulate_run(candles, bars, snapshot["settings"], funding, tf)
    s = snapshot["settings"]
    m = metrics(trades, s["account_equity"], s["risk_pct"], BARS_PER_YEAR(tf), len(bars))
    m["bars_evaluated"] = len(bars)
    m["filter_status_counts"] = _status_counts(bars)
    return {"metrics": m, "trades": trades}


def _status_counts(bars: list[PrecomputedBar]) -> dict:
    out: dict = {}
    for b in bars[-1:]:
        for r in b.results:
            out[r.filter_id] = r.status
    return out


DEFAULT_GRID = {"min_score": [30.0, 40.0, 50.0], "min_agree": [3, 4], "rr_tp1": [1.5, 2.0]}


def optimise(candles, bars, settings, funding, tf, grid: dict | None = None, min_trades: int = 10,
             end_index_exclusive: int | None = None):
    """Grid-search engine settings on in-sample bars. Objective: expectancy (R) with min trade count."""
    grid = grid or DEFAULT_GRID
    keys = list(grid)
    best, tried = None, []
    for combo in itertools.product(*[grid[k] for k in keys]):
        s = dict(settings, **dict(zip(keys, combo)))
        trades = simulate_run(candles, bars, s, funding, tf, end_index_exclusive)
        m = metrics(trades, s["account_equity"], s["risk_pct"])
        score = m["expectancy_r"] if m["total_trades"] >= min_trades and m["expectancy_r"] is not None else float("-inf")
        tried.append({"params": dict(zip(keys, combo)), "trades": m["total_trades"], "expectancy_r": m["expectancy_r"],
                      "profit_factor": m["profit_factor"]})
        if score != float("-inf") and (best is None or score > best[0]):
            best = (score, dict(zip(keys, combo)), m)
    return best, tried


def walk_forward(symbol: str, tf: str, candles: list[Candle], htf: dict, funding: list, snapshot: dict,
                 folds: int = 4, is_ratio: float = 0.7, window: int = 300, grid: dict | None = None, progress=None,
                 start: int | None = None) -> dict:
    """Rolling walk-forward: optimise on IS slice, test frozen params on the following OOS slice."""
    all_bars = precompute(symbol, tf, candles, htf, funding, snapshot["filters"], window, start=start, progress=progress)
    if len(all_bars) < folds * 50:
        raise ValueError(f"not enough bars for {folds} folds ({len(all_bars)})")
    seg = len(all_bars) // folds
    base = snapshot["settings"]
    report, oos_trades, is_exp, oos_exp = [], [], [], []
    for k in range(folds):
        chunk = all_bars[k * seg:(k + 1) * seg] if k < folds - 1 else all_bars[k * seg:]
        cut = int(len(chunk) * is_ratio)
        is_bars, oos_bars = chunk[:cut], chunk[cut:]
        fold_end_exclusive = all_bars[(k + 1) * seg].i if k < folds - 1 else len(candles)
        is_end_exclusive = oos_bars[0].i if oos_bars else fold_end_exclusive
        best, tried = optimise(candles, is_bars, base, funding, tf, grid, min_trades=5,
                               end_index_exclusive=is_end_exclusive)
        if best is None:
            # No parameter set met min_trades. Use the unmodified baseline for OOS,
            # and label the fold as insufficient rather than inventing an "optimum".
            params = {}
            s = dict(base)
            m_is = metrics(simulate_run(candles, is_bars, s, funding, tf, is_end_exclusive),
                           s["account_equity"], s["risk_pct"])
            optimization_status = "INSUFFICIENT_TRADES"
        else:
            params = best[1]
            s = dict(base, **params)
            m_is = best[2]
            optimization_status = "OPTIMIZED"
        # A trade must resolve inside its own IS/OOS segment; never borrow candles from the next segment.
        t_oos = simulate_run(candles, oos_bars, s, funding, tf, fold_end_exclusive)
        for t in t_oos:
            t["oos"], t["fold"] = True, k
        m_oos = metrics(t_oos, s["account_equity"], s["risk_pct"])
        report.append({"fold": k, "is_bars": len(is_bars), "oos_bars": len(oos_bars),
                       "best_params": params if best is not None else None, "optimization_status": optimization_status,
                       "is": _short(m_is), "oos": _short(m_oos), "combos_tested": len(tried)})
        oos_trades += t_oos
        if m_is["expectancy_r"] is not None:
            is_exp.append(m_is["expectancy_r"])
        if m_oos["expectancy_r"] is not None:
            oos_exp.append(m_oos["expectancy_r"])
    oos_span_bars = sum(f["oos_bars"] for f in report)
    agg = metrics(oos_trades, base["account_equity"], base["risk_pct"], BARS_PER_YEAR(tf), oos_span_bars)
    # Folds are independent test windows with reset portfolio state. A single
    # concatenated drawdown would falsely imply one continuous OOS equity curve.
    worst_fold_dd = max((f["oos"]["max_drawdown_r"] or 0.0) for f in report)
    risk_amt = base["account_equity"] * base["risk_pct"] / 100
    agg["max_drawdown_r"] = round(worst_fold_dd, 3)
    agg["max_drawdown_usdt"] = round(worst_fold_dd * risk_amt, 2)
    agg["recovery_factor"] = round(agg["net_r"] / worst_fold_dd, 3) if worst_fold_dd > 0 else None
    agg["oos_bars_evaluated"] = oos_span_bars
    agg["max_drawdown_scope"] = "worst_single_oos_fold"
    agg["sharpe_scope"] = "aggregate_oos_trades_across_disjoint_folds"
    mis = sum(is_exp) / len(is_exp) if is_exp else None
    moos = sum(oos_exp) / len(oos_exp) if oos_exp else None
    flags = []
    if mis is not None and moos is not None:
        if mis > 0 and moos <= 0:
            flags.append("OVERFIT: in-sample positive but out-of-sample expectancy <= 0")
        elif mis > 0 and moos < 0.5 * mis:
            flags.append("DEGRADATION: OOS expectancy < 50% of in-sample")
    if any(f["optimization_status"] == "INSUFFICIENT_TRADES" for f in report):
        flags.append("INSUFFICIENT IS SAMPLE: one or more folds had no eligible optimizer candidate; baseline parameters used")
    if agg["total_trades"] < 30:
        flags.append(f"LOW SAMPLE: only {agg['total_trades']} OOS trades - not statistically meaningful")
    params_seen = {str(f["best_params"]) for f in report}
    if len(params_seen) == folds and folds > 2:
        flags.append("UNSTABLE PARAMS: best parameters differ in every fold")
    return {"metrics": agg, "trades": oos_trades, "folds": report,
            "overfitting": {"mean_is_expectancy": mis, "mean_oos_expectancy": moos, "flags": flags}}


def _short(m: dict) -> dict:
    return {k: m[k] for k in ("total_trades", "win_rate", "profit_factor", "net_r", "expectancy_r", "max_drawdown_r")}
