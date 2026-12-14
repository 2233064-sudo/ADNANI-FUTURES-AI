"""Performance metrics computed from trade results in R."""
from __future__ import annotations

import math


def metrics(trades: list[dict], equity: float = 10_000.0, risk_pct: float = 1.0, bars_per_year: float | None = None,
            span_bars: int | None = None) -> dict:
    res = [t["result_r"] for t in trades if t.get("result_r") is not None]
    n = len(res)
    wins = [r for r in res if r > 0]
    losses = [r for r in res if r <= 0]
    gross_w, gross_l = sum(wins), -sum(losses)
    eq = peak = mdd = 0.0
    for r in res:
        eq += r
        peak = max(peak, eq)
        mdd = max(mdd, peak - eq)
    mean = sum(res) / n if n else 0.0
    sd = (sum((r - mean) ** 2 for r in res) / (n - 1)) ** 0.5 if n > 1 else 0.0
    sharpe = None
    if sd > 0 and n > 1:
        per_trade = mean / sd
        if bars_per_year and span_bars:
            trades_per_year = n / span_bars * bars_per_year
            sharpe = per_trade * math.sqrt(trades_per_year)
        else:
            sharpe = per_trade * math.sqrt(n)
    risk_amt = equity * risk_pct / 100

    def side(name):
        rs = [t["result_r"] for t in trades if t.get("direction") == name and t.get("result_r") is not None]
        w = [r for r in rs if r > 0]
        return {"trades": len(rs), "win_rate": len(w) / len(rs) if rs else None, "net_r": round(sum(rs), 3),
                "expectancy_r": round(sum(rs) / len(rs), 4) if rs else None}

    return {
        "total_trades": n,
        "winning_trades": len(wins),
        "losing_trades": len(losses),
        "win_rate": round(len(wins) / n, 4) if n else None,
        "profit_factor": round(gross_w / gross_l, 3) if gross_l > 0 else None,  # undefined without losses
        "net_r": round(sum(res), 3),
        "net_profit_usdt": round(sum(res) * risk_amt, 2),
        "max_drawdown_r": round(mdd, 3),
        "max_drawdown_usdt": round(mdd * risk_amt, 2),
        "expectancy_r": round(mean, 4) if n else None,
        "avg_win_r": round(gross_w / len(wins), 4) if wins else None,
        "avg_loss_r": round(-gross_l / len(losses), 4) if losses else None,
        "sharpe": round(sharpe, 3) if sharpe is not None else None,
        "recovery_factor": round(sum(res) / mdd, 3) if mdd > 0 else None,
        "long": side("LONG"),
        "short": side("SHORT"),
        "assumption": f"fixed fractional risk {risk_pct}% of {equity:g} USDT per trade, non-compounded",
    }
