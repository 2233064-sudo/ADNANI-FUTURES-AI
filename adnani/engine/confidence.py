"""Empirical confidence: derived ONLY from recorded validation results.

Sources (best first):
  1. forward test  - closed live research signals for this symbol/timeframe
  2. out-of-sample - latest walk-forward run (OOS trades)
  3. backtest      - latest historical backtest
No number is shown unless it is backed by >= MIN_SAMPLE trades.
"""
from __future__ import annotations

import json
from pathlib import Path

from .. import db as dbm

MIN_SAMPLE = 30


def _stats(results: list[float]) -> dict:
    n = len(results)
    wins = [r for r in results if r > 0]
    return {"n": n, "win_rate": len(wins) / n if n else None,
            "expectancy_r": sum(results) / n if n else None}


def wilson_lower(p: float, n: int, z: float = 1.96) -> float:
    if n == 0:
        return 0.0
    den = 1 + z * z / n
    centre = p + z * z / (2 * n)
    adj = z * ((p * (1 - p) + z * z / (4 * n)) / n) ** 0.5
    return max(0.0, (centre - adj) / den)


def confidence(db_path: Path, symbol: str, timeframe: str, direction: str, quality: str) -> dict:
    sources = []
    with dbm.connect(db_path) as conn:
        fw = [r[0] for r in conn.execute(
            "SELECT result_r FROM signals WHERE symbol=? AND timeframe=? AND result_r IS NOT NULL", (symbol, timeframe))]
        sources.append(("forward", fw))
        for kind in ("walkforward", "backtest"):
            row = conn.execute("SELECT trades FROM backtest_runs WHERE symbol=? AND timeframe=? AND kind=? ORDER BY id DESC LIMIT 1",
                               (symbol, timeframe, kind)).fetchone()
            if row:
                trades = json.loads(row[0])
                if kind == "walkforward":
                    trades = [t for t in trades if t.get("oos")]
                same = [t["result_r"] for t in trades if t.get("result_r") is not None
                        and t.get("direction") == direction and t.get("quality") == quality]
                sources.append((f"{kind}:{direction}:{quality}", same))
                sources.append((kind, [t["result_r"] for t in trades if t.get("result_r") is not None]))
    for name, res in sources:
        if len(res) >= MIN_SAMPLE:
            st = _stats(res)
            st["win_rate_lower95"] = wilson_lower(st["win_rate"], st["n"])
            st.update(source=name, validated=True,
                      label=f"{st['win_rate']:.0%} win / {st['expectancy_r']:+.2f}R exp. (n={st['n']}, {name})")
            return st
    best = max(sources, key=lambda x: len(x[1]), default=("none", []))
    return {"validated": False, "source": best[0], "n": len(best[1]), "win_rate": None, "expectancy_r": None,
            "label": f"Not validated (n={len(best[1])} < {MIN_SAMPLE})"}
