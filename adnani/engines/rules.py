"""Engine F (market regime) and the rule engines A, B, C, D, E plus the decision center.

The rules are fixed *before* looking at OOS data (classic textbook definitions, no tuned thresholds) so the research
comparison is not a disguised optimisation. Each engine returns ``(direction | None, score, why)`` where direction is
"LONG"/"SHORT"; ``None`` means NO TRADE for that engine. Levels, costs and the exit model are applied afterwards by
the harness exactly as for the baseline engine.
"""
from __future__ import annotations

from ..filters import OK

REGIMES = ("ABNORMAL", "BREAKOUT", "REVERSAL", "TRENDING", "CHOPPY", "HIGH_VOLATILITY", "LOW_VOLATILITY", "RANGING")


def regime(f: dict | None) -> str:
    """Engine F: one primary regime label per bar (priority order as listed in REGIMES)."""
    if f is None:
        return "UNKNOWN"
    if f["abnormal"]:
        return "ABNORMAL"
    if f["breakout"] != 0 and f["compression_prev"] < 0.8:
        return "BREAKOUT"
    if f["hh_hl"] != 0 and f["hh_hl_prev"] == -f["hh_hl"]:
        return "REVERSAL"
    if f["er"] >= 0.35:
        return "TRENDING"
    if f["er"] < 0.12:
        return "CHOPPY"
    if f["atr_pct"] >= 0.8:
        return "HIGH_VOLATILITY"
    if f["atr_pct"] <= 0.2:
        return "LOW_VOLATILITY"
    return "RANGING"


def _d(x: int) -> str | None:
    return "LONG" if x > 0 else "SHORT" if x < 0 else None


def votes(results) -> dict:
    """Filter votes from the (parity-tested) filter library; NO_DATA / ERROR / DISABLED count as 0, never as a confirmation."""
    return {r.filter_id: (r.vote if r.status == OK and r.directional else 0) for r in results}


# --------------------------------------------------------------------------- A: mathematical price action
def engine_a(f, v, s):
    """Trend continuation: confirmed HH/HL (or LH/LL) structure, volatility-normalised momentum > 0.5 and a
    body-balance (updown) in the same direction; no abnormal bar."""
    if f is None or f["abnormal"]:
        return None, 0.0, "no data / abnormal"
    d = f["hh_hl"]
    if d == 0 or f["mom"] * d <= 0.5 or f["updown"] * d <= 0:
        return None, 0.0, "structure/momentum not aligned"
    return _d(d), min(1.0, abs(f["mom"]) / 3), f"structure {d:+d}, mom {f['mom']:.2f}, updown {f['updown']:.2f}"


# --------------------------------------------------------------------------- B: smart money / liquidity
def engine_b(f, v, s):
    """Liquidity-sweep reversal: a sweep of a swing extreme, confirmed by BOS/CHoCH, an FVG or an order block in the same
    direction, while the premium/discount filter does not oppose."""
    sw = v.get("liquidity_sweep", 0)
    if sw == 0:
        return None, 0.0, "no liquidity sweep"
    conf = [k for k in ("bos_choch", "fvg", "order_block") if v.get(k, 0) == sw]
    if not conf or v.get("smc", 0) == -sw:
        return None, 0.0, "sweep without confirmation or against premium/discount"
    return _d(sw), len(conf) / 3, "sweep + " + ",".join(conf)


# --------------------------------------------------------------------------- C: quantitative
def engine_c(f, v, s):
    """Regime-dependent statistics: momentum when the efficiency ratio is high (>= 0.30) and |mom| > 1; mean reversion
    when ER < 0.20, |z50| > 2 and return autocorrelation is negative."""
    if f is None or f["abnormal"]:
        return None, 0.0, "no data / abnormal"
    if f["er"] >= 0.30 and abs(f["mom"]) > 1:
        return _d(1 if f["mom"] > 0 else -1), min(1.0, abs(f["mom"]) / 3), f"momentum er {f['er']:.2f}"
    if f["er"] < 0.20 and abs(f["z50"]) > 2 and f["ac1"] < 0:
        return _d(-1 if f["z50"] > 0 else 1), min(1.0, abs(f["z50"]) / 4), f"mean reversion z {f['z50']:.2f}"
    return None, 0.0, "no statistical setup"


# --------------------------------------------------------------------------- D: order flow / derivatives
def engine_d(f, v, s):
    """Volume delta, CVD, open interest and funding. Historical tape/OI is not available from KuCoin REST, so in
    backtests these filters are NO_DATA and the engine abstains (it is evaluated live in shadow mode only)."""
    of = [v.get(k, 0) for k in ("volume_delta", "cvd", "open_interest", "funding_rate")]
    nz = [x for x in of if x]
    if len(nz) < 2 or len(set(nz)) > 1:
        return None, 0.0, "order-flow data missing or conflicting"
    return _d(nz[0]), len(nz) / 4, "order flow aligned"


# --------------------------------------------------------------------------- E: multi-timeframe
def htf_bias(f, keys) -> int:
    """+1/-1 only when every listed higher timeframe agrees, else 0."""
    if f is None:
        return 0
    b = [f.get(f"htf:{k}", 0) for k in keys]
    if b and all(x == 1 for x in b):
        return 1
    if b and all(x == -1 for x in b):
        return -1
    return 0


def engine_e(f, v, s, keys=("4h", "1d")):
    """Top-down: higher timeframes (e.g. 1D + 4H) give direction and regime; the entry timeframe only provides the
    trigger -- close crossing back over EMA20 in the HTF direction (end of a pullback)."""
    b = htf_bias(f, keys)
    if b == 0:
        return None, 0.0, "higher timeframes not aligned"
    if f["abnormal"] or f["ema20_cross"] != b:
        return None, 0.0, "no entry trigger"
    return _d(b), 0.5, f"HTF {'/'.join(keys)} {b:+d}, EMA20 re-cross"


# --------------------------------------------------------------------------- decision center
def decision_center(f, v, s, baseline_dir: str | None, keys=("4h", "1d")):
    """Combines engines: HTF direction required; at least two of {A, B, C, baseline} agree with it and none
    oppose; regime must not be CHOPPY or ABNORMAL. Otherwise NO TRADE."""
    if f is None:
        return None, 0.0, "no data"
    rg = regime(f)
    if rg in ("CHOPPY", "ABNORMAL"):
        return None, 0.0, f"regime {rg}"
    b = htf_bias(f, keys)
    if b == 0:
        return None, 0.0, "no HTF direction"
    want = _d(b)
    ds = [engine_a(f, v, s)[0], engine_b(f, v, s)[0], engine_c(f, v, s)[0], baseline_dir]
    agree = sum(1 for x in ds if x == want)
    oppose = sum(1 for x in ds if x and x != want)
    if agree < 2 or oppose:
        return None, 0.0, f"consensus {agree} agree / {oppose} oppose"
    return want, agree / 4, f"HTF {b:+d}, {agree}/4 engines agree, regime {rg}"


RULE_ENGINES = {"A_math": engine_a, "B_smc": engine_b, "C_quant": engine_c, "D_orderflow": engine_d}
