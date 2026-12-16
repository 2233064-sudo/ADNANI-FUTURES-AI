"""Out-of-sample research toolkit (pure functions, no network, no database writes).

Everything here re-uses the production decision path (``decide`` + ``simulate``) on precomputed, look-ahead-free
filter results, so a research number is exactly what the live engine would have produced, net of taker fees,
slippage and funding.

Methods
-------
* purged walk-forward: anchored, chronologically ordered folds. The last ``horizon`` IS bars are *purged* (their
  trades could still be open when the OOS window starts) and the first ``embargo`` OOS bars are skipped, so
  information cannot leak across the boundary (Lopez de Prado, Advances in Financial ML, ch. 7).
* per-filter ablation and additions, evaluated OOS only.
* per-filter and per-filter-pair confirmation statistics on OOS trades.
* regime breakdown (bull / bear / range) defined from closed candles only.
* score-bucket calibration with Brier score and Brier skill score (fit on IS, scored on OOS).
* Monte Carlo resampling of the OOS trade sequence (drawdown and net-R distribution).
* parameter-stability grid: an optimum is only "stable" if its neighbours are also positive in every fold.
"""
from __future__ import annotations

import itertools
import math
import random
from dataclasses import replace

from ..backtest.engine import BARS_PER_YEAR, PrecomputedBar, simulate_run
from ..backtest.metrics import MIN_SAMPLE_TRADES, metrics

WIN_STATUSES = {"TP1_TP2", "TP1_BE", "TP1_EXPIRED", "TP1", "TP2"}


# ------------------------------------------------------------------ folds
def purged_folds(bars: list[PrecomputedBar], folds: int, is_ratio: float, horizon: int, embargo: int) -> list[dict]:
    """Anchored walk-forward folds over ``bars`` with purge + embargo. Returns index ranges into ``bars``."""
    if folds < 2:
        raise ValueError("folds must be >= 2")
    n = len(bars)
    first_oos = int(n * is_ratio)
    seg = (n - first_oos) // folds
    if seg < 50:
        raise ValueError(f"not enough bars for {folds} OOS folds ({n} bars, {seg} per fold)")
    out = []
    for k in range(folds):
        o0 = first_oos + k * seg
        o1 = first_oos + (k + 1) * seg if k < folds - 1 else n
        is_end = max(0, o0 - horizon)              # purge: IS trades must be able to resolve before OOS starts
        out.append({"fold": k, "is": (0, is_end), "oos": (min(o0 + embargo, o1), o1)})
    return out


def _slice(bars, rng):
    return bars[rng[0]:rng[1]]


def _end_idx(bars, rng, candles_len):
    return bars[rng[1]].i if rng[1] < len(bars) else candles_len


def run_segment(candles, bars, rng, settings, funding, tf, drop: frozenset = frozenset()) -> list[dict]:
    seg = _slice(bars, rng)
    if drop:
        seg = [replace(b, results=[r for r in b.results if r.filter_id not in drop]) for b in seg]
    return simulate_run(candles, seg, settings, funding, tf, _end_idx(bars, rng, len(candles)))


def short(m: dict) -> dict:
    return {k: m.get(k) for k in ("total_trades", "win_rate", "profit_factor", "net_r", "expectancy_r", "max_drawdown_r")}


def oos_evaluation(candles, bars, folds, settings, funding, tf, drop: frozenset = frozenset()) -> dict:
    """Frozen settings (no optimisation) evaluated on every OOS fold; IS shown separately."""
    rows, oos_trades, is_trades = [], [], []
    for f in folds:
        ti = run_segment(candles, bars, f["is"], settings, funding, tf, drop)
        to = run_segment(candles, bars, f["oos"], settings, funding, tf, drop)
        for t in to:
            t["fold"] = f["fold"]
        rows.append({"fold": f["fold"], "is": short(metrics(ti)), "oos": short(metrics(to))})
        oos_trades += to
        is_trades = ti  # anchored: the last fold's IS contains all earlier IS bars
    m = metrics(oos_trades, settings["account_equity"], settings["risk_pct"], BARS_PER_YEAR(tf),
                sum(f["oos"][1] - f["oos"][0] for f in folds))
    return {"folds": rows, "oos": m, "is_last": short(metrics(is_trades)), "trades": oos_trades}


def stability_verdict(ev: dict) -> dict:
    """Honest verdict: an edge needs positive PF>1 and expectancy>0 overall AND in most folds, with enough trades."""
    m = ev["oos"]
    fold_exp = [f["oos"]["expectancy_r"] for f in ev["folds"] if f["oos"]["total_trades"]]
    pos = sum(1 for e in fold_exp if e is not None and e > 0)
    reasons = []
    if m["total_trades"] < MIN_SAMPLE_TRADES:
        reasons.append(f"only {m['total_trades']} OOS trades (< {MIN_SAMPLE_TRADES})")
    if not (m["profit_factor"] and m["profit_factor"] > 1):
        reasons.append(f"OOS profit factor {m['profit_factor']} <= 1")
    if not (m["expectancy_r"] and m["expectancy_r"] > 0):
        reasons.append(f"OOS expectancy {m['expectancy_r']} <= 0")
    if fold_exp and pos < math.ceil(0.75 * len(fold_exp)):
        reasons.append(f"positive expectancy in only {pos}/{len(fold_exp)} OOS folds")
    return {"edge_proven": not reasons, "positive_folds": pos, "folds_with_trades": len(fold_exp), "reasons": reasons}


# ------------------------------------------------------------------ filters
def ablation(candles, bars, folds, settings, funding, tf, enabled: list[str]) -> list[dict]:
    """OOS effect of removing each enabled filter (delta vs. the full configuration)."""
    base = oos_evaluation(candles, bars, folds, settings, funding, tf)["oos"]
    out = []
    for fid in enabled:
        m = oos_evaluation(candles, bars, folds, settings, funding, tf, frozenset([fid]))["oos"]
        out.append({"filter": fid, "oos_without": short(m),
                    "delta_expectancy_r": None if m["expectancy_r"] is None or base["expectancy_r"] is None else round(m["expectancy_r"] - base["expectancy_r"], 4),
                    "delta_trades": m["total_trades"] - base["total_trades"]})
    return out


def filter_confirmation_stats(trades: list[dict], bars_by_i: dict, min_n: int = 10) -> dict:
    """For each filter: OOS results when it confirmed the trade direction vs. when it did not (or opposed)."""
    per, pairs = {}, {}
    for t in trades:
        b = bars_by_i.get(t["bar_index"])
        if not b:
            continue
        dv = 1 if t["direction"] == "LONG" else -1
        conf = sorted(r.filter_id for r in b.results if r.status == "OK" and r.vote == dv)
        opp = {r.filter_id for r in b.results if r.status == "OK" and r.vote == -dv}
        for r in b.results:
            k = "confirm" if r.filter_id in conf else "oppose" if r.filter_id in opp else "neutral_or_no_data"
            per.setdefault(r.filter_id, {}).setdefault(k, []).append(t)
        for a, c in itertools.combinations(conf, 2):
            pairs.setdefault(f"{a}+{c}", []).append(t)
    agg = lambda ts: short(metrics(ts)) if len(ts) >= min_n else {"total_trades": len(ts), "note": f"sample < {min_n}"}  # noqa: E731
    return {"per_filter": {f: {k: agg(v) for k, v in d.items()} for f, d in sorted(per.items())},
            "top_pairs": sorted(({"pair": p, **short(metrics(ts))} for p, ts in pairs.items() if len(ts) >= min_n),
                                key=lambda x: -(x["expectancy_r"] or -9))[:10]}


# ------------------------------------------------------------------ breakdowns
def regime_of(candles, i: int, n_fast: int = 50, n_slow: int = 200, flat: float = 0.002) -> str:
    """Bull / bear / range from closed candles up to i only: SMA50 vs SMA200 and SMA200 slope over 20 bars."""
    if i < n_slow + 20:
        return "unknown"
    cl = [c.close for c in candles[i - n_slow - 20:i + 1]]
    s_slow = sum(cl[-n_slow:]) / n_slow
    s_slow_prev = sum(cl[-n_slow - 20:-20]) / n_slow
    s_fast = sum(cl[-n_fast:]) / n_fast
    slope = (s_slow - s_slow_prev) / s_slow_prev
    if s_fast > s_slow and slope > flat and cl[-1] > s_slow:
        return "bull"
    if s_fast < s_slow and slope < -flat and cl[-1] < s_slow:
        return "bear"
    return "range"


def breakdowns(trades: list[dict], candles) -> dict:
    def grp(key):
        d = {}
        for t in trades:
            d.setdefault(key(t), []).append(t)
        return {k: short(metrics(v)) for k, v in sorted(d.items(), key=lambda kv: str(kv[0]))}
    status = {}
    for t in trades:
        status[t["status"]] = status.get(t["status"], 0) + 1
    tt = [t["bars"] for t in trades if t["status"] in WIN_STATUSES]
    return {"by_direction": grp(lambda t: t["direction"]), "by_regime": grp(lambda t: regime_of(candles, t["bar_index"])),
            "by_quality": grp(lambda t: t["quality"]), "by_fold": grp(lambda t: t.get("fold")), "status_counts": status,
            "median_bars_to_tp1_or_better": sorted(tt)[len(tt) // 2] if tt else None}


# ------------------------------------------------------------------ calibration
def calibration(is_trades: list[dict], oos_trades: list[dict], edges=(0, 40, 50, 60, 70, 101), min_n: int = 10) -> dict:
    """Bucket win frequency by score on IS, score OOS with the Brier score. A 'win' is any exit that reached TP1."""
    def bucket(s):
        for a, b in zip(edges, edges[1:]):
            if a <= s < b:
                return f"{a}-{b - 1}"
        return "other"
    win = lambda t: 1.0 if t["result_r"] > 0 else 0.0  # noqa: E731
    base = sum(win(t) for t in is_trades) / len(is_trades) if is_trades else None
    tbl = {}
    for t in is_trades:
        tbl.setdefault(bucket(t["score"]), []).append(win(t))
    p_is = {k: (sum(v) / len(v), len(v)) for k, v in tbl.items()}
    rows, se, se0 = [], 0.0, 0.0
    ob = {}
    for t in oos_trades:
        ob.setdefault(bucket(t["score"]), []).append(win(t))
    for k in sorted(set(p_is) | set(ob)):
        p, n_is = p_is.get(k, (None, 0))
        o = ob.get(k, [])
        rows.append({"bucket": k, "is_n": n_is, "is_win_rate": None if p is None else round(p, 4), "oos_n": len(o),
                     "oos_win_rate": round(sum(o) / len(o), 4) if o else None, "reliable": n_is >= min_n and len(o) >= min_n})
    if base is None or not oos_trades:
        return {"buckets": rows, "brier": None, "brier_baseline": None, "brier_skill": None, "note": "insufficient trades"}
    for t in oos_trades:
        p = p_is.get(bucket(t["score"]), (base, 0))
        p = p[0] if p[1] >= min_n else base           # thin buckets fall back to the base rate
        se += (p - win(t)) ** 2
        se0 += (base - win(t)) ** 2
    n = len(oos_trades)
    brier, brier0 = se / n, se0 / n
    monotonic = all((a["oos_win_rate"] or 0) <= (b["oos_win_rate"] or 0) for a, b in zip(rows, rows[1:]) if a["reliable"] and b["reliable"])
    return {"buckets": rows, "brier": round(brier, 4), "brier_baseline": round(brier0, 4),
            "brier_skill": round(1 - brier / brier0, 4) if brier0 > 0 else None, "monotonic_reliable_buckets": monotonic,
            "note": "brier_skill > 0 means score buckets predict OOS wins better than the constant IS base rate. "
                    "Quality labels may only be presented as calibrated if brier_skill > 0 and buckets are monotonic."}


# ------------------------------------------------------------------ Monte Carlo
def monte_carlo(trades: list[dict], n: int = 5000, seed: int = 7) -> dict:
    rs = [t["result_r"] for t in trades]
    if len(rs) < 5:
        return {"note": "too few trades"}
    rnd = random.Random(seed)
    dds, nets = [], []
    for _ in range(n):
        smp = [rs[rnd.randrange(len(rs))] for _ in rs]   # bootstrap with replacement
        eq = pk = dd = 0.0
        for r in smp:
            eq += r; pk = max(pk, eq); dd = max(dd, pk - eq)
        dds.append(dd); nets.append(eq)
    dds.sort(); nets.sort()
    q = lambda a, p: round(a[min(len(a) - 1, int(p * len(a)))], 3)  # noqa: E731
    return {"runs": n, "net_r_p05": q(nets, .05), "net_r_p50": q(nets, .5), "net_r_p95": q(nets, .95),
            "prob_net_r_le_0": round(sum(1 for x in nets if x <= 0) / n, 4), "max_dd_r_p50": q(dds, .5), "max_dd_r_p95": q(dds, .95)}


# ------------------------------------------------------------------ parameter stability
def stability_grid(candles, bars, folds, settings, funding, tf, grid: dict) -> dict:
    keys = list(grid)
    cells = []
    for combo in itertools.product(*[grid[k] for k in keys]):
        s = dict(settings, **dict(zip(keys, combo)))
        ev = oos_evaluation(candles, bars, folds, s, funding, tf)
        fold_e = [f["oos"]["expectancy_r"] for f in ev["folds"]]
        cells.append({"params": dict(zip(keys, combo)), "oos": short(ev["oos"]), "fold_expectancy": fold_e,
                      "all_folds_positive": all(e is not None and e > 0 for e in fold_e)})
    ok = [c for c in cells if c["oos"]["total_trades"] >= MIN_SAMPLE_TRADES]
    stable = [c for c in ok if c["all_folds_positive"]]
    return {"cells": cells, "eligible": len(ok), "stable_cells": len(stable),
            "note": "A parameter region is stable only if neighbouring cells are also positive in every OOS fold."}
