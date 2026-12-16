"""Research optimiser: produces PROPOSALS only. Nothing here writes settings.

Pipeline for each candidate (IS-selected, never OOS-selected):
  1. choose on in-sample data of every fold (purged),
  2. evaluate frozen on the following OOS fold,
  3. require: enough OOS trades, OOS expectancy > baseline in >= 75% of folds, overall OOS PF > 1 and expectancy > 0,
     and the same candidate chosen in a majority of folds (parameter stability),
  4. status APPROVABLE means "may be put into SHADOW mode by an admin"; never "apply".
"""
from __future__ import annotations

import itertools
import math

from ..backtest.metrics import MIN_SAMPLE_TRADES, metrics
from .validation import run_segment, short

GRID = {"min_score": [30.0, 40.0, 50.0, 60.0], "min_agree": [3, 4, 5], "rr_tp1": [1.5, 2.0]}


def propose(candles, bars, folds, settings, funding, tf, grid: dict | None = None) -> dict:
    grid = grid or GRID
    keys = list(grid)
    combos = [dict(zip(keys, c)) for c in itertools.product(*[grid[k] for k in keys])]
    chosen, fold_rows, cand_oos, base_oos = [], [], [], []
    for f in folds:
        best = None
        for p in combos:
            s = dict(settings, **p)
            m = metrics(run_segment(candles, bars, f["is"], s, funding, tf))
            if m["total_trades"] >= 10 and m["expectancy_r"] is not None and (best is None or m["expectancy_r"] > best[1]["expectancy_r"]):
                best = (p, m)
        b_o = run_segment(candles, bars, f["oos"], settings, funding, tf)
        base_oos += b_o
        if best is None:
            fold_rows.append({"fold": f["fold"], "chosen": None, "note": "no IS candidate with >= 10 trades", "baseline_oos": short(metrics(b_o))})
            continue
        c_o = run_segment(candles, bars, f["oos"], dict(settings, **best[0]), funding, tf)
        cand_oos += c_o
        chosen.append(best[0])
        fold_rows.append({"fold": f["fold"], "chosen": best[0], "is": short(best[1]), "candidate_oos": short(metrics(c_o)), "baseline_oos": short(metrics(b_o))})
    mc, mb = metrics(cand_oos), metrics(base_oos)
    better = sum(1 for r in fold_rows if r.get("candidate_oos") and (r["candidate_oos"]["expectancy_r"] or -9) > (r["baseline_oos"]["expectancy_r"] or -9))
    modal = max(({str(c): c for c in chosen}.values()), key=lambda c: sum(1 for x in chosen if x == c), default=None)
    modal_share = (sum(1 for x in chosen if x == modal) / len(folds)) if modal else 0
    reasons = []
    if mc["total_trades"] < MIN_SAMPLE_TRADES:
        reasons.append(f"only {mc['total_trades']} OOS trades")
    if not (mc["profit_factor"] and mc["profit_factor"] > 1 and (mc["expectancy_r"] or 0) > 0):
        reasons.append("candidate OOS PF/expectancy not positive")
    if better < math.ceil(0.75 * len(folds)):
        reasons.append(f"beats baseline OOS in only {better}/{len(folds)} folds")
    if modal_share <= 0.5:
        reasons.append(f"unstable: the most frequent IS choice won only {modal_share:.0%} of folds")
    return {"status": "APPROVABLE_FOR_SHADOW" if not reasons else "REJECTED", "applied": False,
            "candidate": modal, "candidate_oos": short(mc), "baseline_oos": short(mb), "folds": fold_rows, "reasons": reasons,
            "next_steps": "If APPROVABLE: save as a configuration version, run it in SHADOW mode, re-check OOS after new data, "
                          "then an admin may restore it (a rollback version is created automatically)."}
