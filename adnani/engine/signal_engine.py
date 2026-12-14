"""Scoring engine: runs enabled filters, aggregates votes, applies gates and
risk rules, and returns a deterministic decision (LONG / SHORT / NO_TRADE).

Setup score = 100 * |sum(w_i * vote_i * strength_i)| / sum(w_i) over directional
filters that produced valid data. It is a *setup quality* measure, NOT a
probability. Empirical confidence comes from validation (see confidence.py).
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field, replace

from .. import risk as rk
from ..filters import DISABLED, ERROR, NO_DATA, OK, REGISTRY, FilterResult, NoData
from ..filters.base import validate_params
from .context import DataFetchError, MarketContext

log = logging.getLogger(__name__)


@dataclass
class Decision:
    decision: str                  # LONG / SHORT / NO_TRADE
    symbol: str
    timeframe: str
    bar_time: int
    raw_score: float = 0.0         # signed -1..1
    setup_score: float = 0.0       # 0..100
    quality: str = "-"
    results: list[FilterResult] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    rejections: list[str] = field(default_factory=list)
    levels: rk.Levels | None = None
    net_rr: float | None = None
    agree: int = 0
    oppose: int = 0
    active_directional: int = 0
    elapsed_ms: float = 0.0

    @property
    def is_signal(self) -> bool:
        return self.decision in ("LONG", "SHORT")

    def to_dict(self) -> dict:
        return {"decision": self.decision, "symbol": self.symbol, "timeframe": self.timeframe, "bar_time": self.bar_time,
                "raw_score": self.raw_score, "setup_score": self.setup_score, "quality": self.quality,
                "results": [r.to_dict() for r in self.results], "reasons": self.reasons, "rejections": self.rejections,
                "levels": self.levels.__dict__ if self.levels else None, "net_rr": self.net_rr, "agree": self.agree,
                "oppose": self.oppose, "active_directional": self.active_directional, "elapsed_ms": self.elapsed_ms}


def run_filter(fid: str, cfg: dict, ctx: MarketContext) -> FilterResult:
    spec = REGISTRY[fid]
    params = validate_params(spec, cfg.get("params", {}), partial=False)
    base = dict(filter_id=fid, name=spec.name, weight=float(params["weight"]), required=bool(params["required"]),
                directional=spec.directional)
    if not cfg.get("enabled", False):
        return FilterResult(status=DISABLED, reason="disabled", **base)
    try:
        r = spec.func(ctx, params)
        r.filter_id, r.name, r.weight, r.required, r.directional = fid, spec.name, base["weight"], base["required"], spec.directional
        r.status = OK
        if not spec.directional:
            r.vote, r.strength = 0, 0.0
        return r
    except NoData as e:
        return FilterResult(status=NO_DATA, reason=str(e), **base)
    except DataFetchError as e:
        return FilterResult(status=ERROR, reason=f"data fetch failed: {e}", **base)
    except Exception as e:  # never let one filter break the engine
        log.warning("filter %s failed on %s %s: %s", fid, ctx.symbol, ctx.timeframe, e)
        return FilterResult(status=ERROR, reason=f"{type(e).__name__}: {e}", **base)


def quality_label(score: float, agree: int) -> str:
    if score >= 65 and agree >= 5:
        return "A"
    if score >= 50 and agree >= 4:
        return "B"
    return "C"


MIN_BARS = 60


def compute_results(ctx: MarketContext, filters_cfg: dict) -> list[FilterResult]:
    """Stage 1 (expensive): run every filter. Disabled filters are reported as DISABLED."""
    return [run_filter(fid, filters_cfg.get(fid, {"enabled": False}), ctx) for fid in REGISTRY]


def evaluate(ctx: MarketContext, snapshot: dict) -> Decision:
    if len(ctx.candles) < MIN_BARS:
        d = Decision("NO_TRADE", ctx.symbol, ctx.timeframe, ctx.candles[-1].ts if ctx.candles else 0)
        d.rejections.append(f"insufficient data: {len(ctx.candles)} closed candles (need {MIN_BARS})")
        return d
    return decide(ctx, compute_results(ctx, snapshot["filters"]), snapshot["settings"])


def decide(ctx: MarketContext, results: list[FilterResult], s: dict) -> Decision:
    """Stage 2 (cheap): aggregate filter results under engine/risk settings."""
    t0 = time.perf_counter()
    d = Decision("NO_TRADE", ctx.symbol, ctx.timeframe, ctx.candles[-1].ts)
    d.results = [replace(r) for r in results]  # contributions are per-decision
    directional = [r for r in d.results if r.status == OK and r.directional and r.weight > 0]
    d.active_directional = len(directional)
    if d.active_directional < s["min_active_directional"]:
        d.rejections.append(f"only {d.active_directional} directional filters with valid data (need {s['min_active_directional']})")
        _finish(d, t0)
        return d
    wsum = sum(r.weight for r in directional)
    raw = sum(r.weight * r.vote * r.strength for r in directional) / wsum
    for r in directional:
        r.contribution = round(100 * r.weight * r.vote * r.strength / wsum, 3)
    d.raw_score, d.setup_score = raw, round(abs(raw) * 100, 2)
    if raw == 0:
        d.rejections.append("no directional bias")
        _finish(d, t0)
        return d
    direction = "LONG" if raw > 0 else "SHORT"
    dv = 1 if raw > 0 else -1
    d.agree = sum(1 for r in directional if r.vote == dv)
    d.oppose = sum(1 for r in directional if r.vote == -dv)
    d.reasons = [f"{r.name}: {r.reason}" for r in sorted(directional, key=lambda x: -abs(x.contribution)) if r.vote == dv]

    rej = d.rejections
    if d.setup_score < s["min_score"]:
        rej.append(f"setup score {d.setup_score:.1f} < minimum {s['min_score']}")
    if d.agree < s["min_agree"]:
        rej.append(f"{d.agree} confirming filters < minimum {s['min_agree']}")
    if d.oppose > s["max_opposing"]:
        rej.append(f"{d.oppose} opposing filters > maximum {s['max_opposing']}")
    for r in d.results:
        if r.status == OK and direction in r.blocks:
            rej.append(f"blocked by {r.name}: {r.reason}")
        if r.required and r.status != DISABLED and (r.status != OK or (r.directional and r.vote != dv)):
            rej.append(f"required filter {r.name} did not confirm ({r.status}: {r.reason})")

    atr = ctx.atr(14)
    try:
        lv = rk.structural_levels(direction, ctx.last.close, ctx.candles, atr, s)
        d.levels = lv
        hold_h = s["signal_expiry_bars"] * (ctx.bar_close_ms - ctx.last.ts) / 3_600_000 / 2
        fund = abs(ctx.funding_rate or 0) * lv.entry * hold_h / 8
        d.net_rr = round(rk.net_rr(direction, lv.entry, lv.stop_loss, (lv.tp1 + lv.tp2) / 2, s["taker_fee"], s["slippage_bps"], fund), 3)
        if d.net_rr < s["min_net_rr"]:
            rej.append(f"net RR {d.net_rr:.2f} after costs < minimum {s['min_net_rr']}")
    except rk.RiskError as e:
        rej.append(f"risk: {e}")

    d.quality = quality_label(d.setup_score, d.agree)
    if not rej:
        d.decision = direction
    _finish(d, t0)
    return d


def _finish(d: Decision, t0: float) -> None:
    d.elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
