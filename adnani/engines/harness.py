"""Engine competition harness (research only; never sends orders, never writes settings).

All engines share *exactly* the same execution path as the production baseline:
levels = ``risk.structural_levels`` (same settings), net-RR gate after taker fee + slippage + funding, exit model
``backtest.sim.simulate`` (50% at TP1 -> break-even, stop-first on ambiguous candles, gap fills at the open),
daily-loss stop, one position at a time per symbol and the cooldown. Only the *direction choice* differs.
``test_engines.py`` asserts that the harness reproduces ``simulate_run`` trade-for-trade for the baseline.
"""
from __future__ import annotations

import math
import random

from .. import risk as rk
from ..backtest.engine import BARS_PER_YEAR, _day
from ..backtest.metrics import metrics
from ..backtest.sim import simulate
from ..engine.signal_engine import decide
from ..exchange.kucoin import tf_ms
from ..filters import OK
from ..research import validation as v
from . import rules

ORDERFLOW = {"volume_delta", "cvd", "open_interest", "funding_rate"}


# ------------------------------------------------------------------ levels identical to decide()
def levels_for(ctx, direction: str, s: dict):
    atr = ctx.atr(14)
    lv = rk.structural_levels(direction, ctx.last.close, ctx.candles, atr, s)
    hold_h = s["signal_expiry_bars"] * (ctx.bar_close_ms - ctx.last.ts) / 3_600_000 / 2
    fund = (ctx.funding_rate or 0) * lv.entry * hold_h / 8
    nrr = rk.net_rr(direction, lv.entry, lv.stop_loss, (lv.tp1 + lv.tp2) / 2, s["taker_fee"], s["slippage_bps"], fund)
    if nrr < s["min_net_rr"]:
        raise rk.RiskError(f"net RR {nrr:.2f} < {s['min_net_rr']}")
    return lv


def run_engine(candles, bars, rng, picker, s, funding, tf, meta=None) -> list[dict]:
    """Simulate one engine over bars[rng[0]:rng[1]]; trades resolve inside the segment only."""
    seg = bars[rng[0]:rng[1]]
    end = bars[rng[1]].i if rng[1] < len(bars) else len(candles)
    step = tf_ms(tf)
    trades, busy, day_r = [], -1, {}
    for b in seg:
        if b.i <= busy:
            continue
        day = _day(candles[b.i].ts)
        if day_r.get(day, 0.0) <= -abs(s["max_daily_loss_r"]):
            continue
        d, score, why = picker(b)
        if not d:
            continue
        try:
            lv = levels_for(b.ctx, d, s)
        except rk.RiskError:
            continue
        r = simulate(d, lv.entry, lv.stop_loss, lv.tp1, lv.tp2, candles[b.i].ts + step, candles[b.i + 1:end],
                     s["signal_expiry_bars"], s["taker_fee"], s["slippage_bps"], funding)
        if r.result_r is None:
            break
        t = {"entry_ts": candles[b.i].ts + step, "exit_ts": r.exit_ts, "direction": d, "entry": lv.entry,
             "stop_loss": lv.stop_loss, "tp1": lv.tp1, "tp2": lv.tp2, "status": r.status, "result_r": r.result_r,
             "bars": r.bars_held, "bar_index": b.i, "score": round(100 * score, 1), "why": why}
        if meta:
            t.update(meta(b))
        trades.append(t)
        ed = _day(r.exit_ts)
        day_r[ed] = day_r.get(ed, 0.0) + r.result_r
        busy = b.i + r.bars_held + s["cooldown_bars"]
    return trades


# ------------------------------------------------------------------ pickers
def baseline_picker(s):
    def p(b):
        d = decide(b.ctx, b.results, s)
        return (d.decision if d.is_signal else None), d.setup_score / 100, "baseline"
    return p


def baseline_direction(b, s) -> str | None:
    d = decide(b.ctx, b.results, s)
    return d.decision if d.is_signal else None


def rule_picker(fn, feats, s, **kw):
    def p(b):
        return fn(feats[b.i], rules.votes(b.results), s, **kw)
    return p


def center_picker(feats, s, keys):
    def p(b):
        return rules.decision_center(feats[b.i], rules.votes(b.results), s, baseline_direction(b, s), keys)
    return p


# ------------------------------------------------------------------ ML (engine G)
def feature_vector(b, f, sign: int, keys) -> list[float] | None:
    if f is None:
        return None
    vs = []
    for r in sorted(b.results, key=lambda x: x.filter_id):
        if not r.directional or r.filter_id in ORDERFLOW:
            continue
        vs.append(sign * r.vote * r.strength if r.status == OK else 0.0)
    rg = rules.regime(f)
    return vs + [sign * f["mom"], sign * f["updown"], sign * f["hh_hl"], sign * f["breakout"], sign * f["z50"],
                 sign * (2 * f["range_pos"] - 1), sign * f["ema20_cross"], f["er"], f["compression"], f["atr_pct"],
                 f["ac1"], f["vol_cluster"], f["abnormal"], abs(f["ret_z"])] + \
        [sign * f.get(f"htf:{k}", 0) for k in keys] + [1.0 if rg == x else 0.0 for x in rules.REGIMES]


_LABELS: dict = {}


def labels(candles, bars, rng, feats, s, funding, tf, keys):
    """Hypothetical outcome (R, after costs) of a LONG and of a SHORT at every bar of the range, resolved inside it."""
    key = (id(bars), tuple(rng), id(s), tuple(keys))
    if key in _LABELS:
        return _LABELS[key]
    _LABELS[key] = res = _labels(candles, bars, rng, feats, s, funding, tf, keys)
    return res


def _labels(candles, bars, rng, feats, s, funding, tf, keys):
    seg = bars[rng[0]:rng[1]]
    end = bars[rng[1]].i if rng[1] < len(bars) else len(candles)
    step = tf_ms(tf)
    X, y, idx = [], [], []
    for b in seg:
        for sign, d in ((1, "LONG"), (-1, "SHORT")):
            x = feature_vector(b, feats[b.i], sign, keys)
            if x is None:
                continue
            try:
                lv = levels_for(b.ctx, d, s)
            except rk.RiskError:
                continue
            r = simulate(d, lv.entry, lv.stop_loss, lv.tp1, lv.tp2, candles[b.i].ts + step, candles[b.i + 1:end],
                         s["signal_expiry_bars"], s["taker_fee"], s["slippage_bps"], funding)
            if r.result_r is None:
                continue
            X.append(x)
            y.append(r.result_r)
            idx.append((b.i, d))
    return X, y, idx


def _fit(kind: str, X, y):
    import numpy as np
    Xa, ya = np.asarray(X, dtype=float), np.asarray(y, dtype=float)
    if kind == "lgbm":
        import lightgbm as lgb
        m = lgb.LGBMRegressor(n_estimators=200, learning_rate=0.03, num_leaves=8, min_child_samples=50,
                              subsample=0.8, subsample_freq=1, colsample_bytree=0.8, reg_lambda=5.0, random_state=7,
                              verbose=-1)
        m.fit(Xa, ya)
        return m
    if kind == "rf":
        from sklearn.ensemble import RandomForestRegressor
        m = RandomForestRegressor(n_estimators=200, max_depth=5, min_samples_leaf=50, random_state=7, n_jobs=-1)
        m.fit(Xa, ya)
        return m
    if kind == "logit":
        from sklearn.linear_model import LogisticRegression
        from sklearn.pipeline import make_pipeline
        from sklearn.preprocessing import StandardScaler
        m = make_pipeline(StandardScaler(), LogisticRegression(C=0.1, max_iter=2000))
        m.fit(Xa, (ya > 0).astype(int))
        return m
    raise ValueError(kind)


def _predict(kind, m, X):
    import numpy as np
    Xa = np.asarray(X, dtype=float)
    if kind == "logit":
        return list(m.predict_proba(Xa)[:, 1])
    return list(m.predict(Xa))


def ml_fold(kind, candles, bars, fold, feats, s, funding, tf, keys, horizon, min_trades=15):
    """Train on IS only. Threshold chosen on a purged inner validation split (last 30% of IS); if the inner
    validation expectancy is not positive the model abstains in this fold (NO TRADE). Returns predictions for OOS bars."""
    i0, i1 = fold["is"]
    cut = i0 + int((i1 - i0) * 0.7)
    tr_rng, va_rng = (i0, max(i0, cut - horizon)), (cut, i1)
    Xt, yt, _ = labels(candles, bars, tr_rng, feats, s, funding, tf, keys)
    Xv, yv, iv = labels(candles, bars, va_rng, feats, s, funding, tf, keys)
    info = {"train_n": len(Xt), "valid_n": len(Xv)}
    if len(Xt) < 400 or len(Xv) < 100:
        return None, dict(info, status="INSUFFICIENT_DATA")
    m = _fit(kind, Xt, yt)
    pv = _predict(kind, m, Xv)
    qs = sorted(pv)
    cands = [qs[int(len(qs) * q)] for q in (0.80, 0.85, 0.90, 0.95, 0.975)]
    best = None
    for tau in cands:
        # validation trades through the real harness (non-overlapping, costs, daily stop)
        pred = {}
        for (bi, d), p in zip(iv, pv):
            pred.setdefault(bi, {})[d] = p
        tr = run_engine(candles, bars, va_rng, _pred_picker(pred, tau), s, funding, tf)
        mm = metrics(tr)
        if mm["total_trades"] >= min_trades and mm["expectancy_r"] is not None and (best is None or mm["expectancy_r"] > best[1]):
            best = (tau, mm["expectancy_r"], mm["total_trades"])
    if best is None or best[1] <= 0:
        return None, dict(info, status="ABSTAIN_NO_POSITIVE_VALIDATION", best=best)
    Xa, ya, _ = labels(candles, bars, (i0, i1), feats, s, funding, tf, keys)
    m = _fit(kind, Xa, ya)
    Xo, _, io = [], [], []
    for b in bars[fold["oos"][0]:fold["oos"][1]]:
        for sign, d in ((1, "LONG"), (-1, "SHORT")):
            x = feature_vector(b, feats[b.i], sign, keys)
            if x is not None:
                Xo.append(x)
                io.append((b.i, d))
    po = _predict(kind, m, Xo) if Xo else []
    pred = {}
    for (bi, d), p in zip(io, po):
        pred.setdefault(bi, {})[d] = p
    return (pred, best[0]), dict(info, status="TRADED", tau=round(best[0], 4), valid_expectancy=round(best[1], 4), valid_trades=best[2])


def _pred_picker(pred, tau):
    def p(b):
        x = pred.get(b.i)
        if not x:
            return None, 0.0, "no prediction"
        d = max(x, key=x.get)
        if x[d] <= tau:
            return None, 0.0, "below threshold"
        return d, min(1.0, max(0.0, x[d])), f"model {x[d]:.3f} > {tau:.3f}"
    return p


# ------------------------------------------------------------------ evaluation & statistics
def evaluate(candles, bars, folds, picker_for_fold, s, funding, tf, regime_of_i):
    rows, oos, is_last = [], [], []
    for f in folds:
        pk, extra = picker_for_fold(f)
        to = run_engine(candles, bars, f["oos"], pk, s, funding, tf) if pk else []
        ti = run_engine(candles, bars, f["is"], pk, s, funding, tf) if pk and extra.get("is_eval", True) else []
        for t in to:
            t["fold"] = f["fold"]
            t["regime"] = regime_of_i(t["bar_index"])
        rows.append({"fold": f["fold"], "is": v.short(metrics(ti)), "oos": v.short(metrics(to)), **{k: x for k, x in extra.items() if k != "is_eval"}})
        oos += to
        is_last = ti
    m = metrics(oos, s["account_equity"], s["risk_pct"], BARS_PER_YEAR(tf), sum(f["oos"][1] - f["oos"][0] for f in folds))
    return {"folds": rows, "oos": m, "is_last": v.short(metrics(is_last)), "trades": oos}


def bootstrap_mean_p(rs: list[float], n: int = 10000, seed: int = 11) -> float | None:
    """One-sided bootstrap p-value for mean(R) > 0 (share of resampled means <= 0)."""
    if len(rs) < 10:
        return None
    rnd = random.Random(seed)
    k = len(rs)
    le = sum(1 for _ in range(n) if sum(rs[rnd.randrange(k)] for _ in range(k)) <= 0)
    return round(le / n, 4)


def bootstrap_mean_ci(rs: list[float], n: int = 10000, seed: int = 17) -> dict | None:
    """Percentile 95% bootstrap CI for mean trade expectancy in R."""
    if len(rs) < 10:
        return None
    rnd = random.Random(seed)
    k = len(rs)
    means = sorted(sum(rs[rnd.randrange(k)] for _ in range(k)) / k for _ in range(n))
    return {"lower": round(means[int(0.025 * n)], 4), "upper": round(means[min(n - 1, int(0.975 * n))], 4),
            "mean": round(sum(rs) / k, 4), "n": k, "resamples": n, "method": "iid_trade_percentile_bootstrap"}


def _fold_block_samples(trades: list[dict], n: int, seed: int):
    """Yield fold-stratified circular block resamples ordered by OOS entry bar."""
    groups = {}
    for trade in trades:
        groups.setdefault(int(trade.get("fold", 0)), []).append(trade)
    groups = [sorted(rows, key=lambda row: int(row.get("bar_index", 0))) for _, rows in sorted(groups.items()) if rows]
    if not groups:
        return
    rnd = random.Random(seed)
    block = max(1, int(math.sqrt(max(len(rows) for rows in groups))))
    for _ in range(n):
        sample = []
        for rows in groups:
            size = len(rows)
            picked = []
            while len(picked) < size:
                start = rnd.randrange(size)
                picked.extend(rows[(start + offset) % size] for offset in range(min(block, size)))
            sample.extend(float(row["result_r"]) for row in picked[:size])
        yield sample, block


def bootstrap_trade_mean_ci(trades: list[dict], n: int = 10000, seed: int = 17) -> dict | None:
    """95% CI for mean trade R using circular blocks within each purged OOS fold."""
    if len(trades) < 10:
        return None
    means = sorted(sum(sample) / len(sample) for sample, _ in _fold_block_samples(trades, n, seed))
    values = [float(row["result_r"]) for row in trades]
    return {"lower": round(means[int(0.025 * n)], 4), "upper": round(means[min(n - 1, int(0.975 * n))], 4),
            "mean": round(sum(values) / len(values), 4), "n": len(values), "resamples": n,
            "block_trades": max(1, int(math.sqrt(max(sum(1 for row in trades if int(row.get("fold", 0)) == fold)
                for fold in {int(row.get("fold", 0)) for row in trades})))), "method": "fold_stratified_circular_block_bootstrap"}


def bootstrap_trade_mean_p(trades: list[dict], n: int = 10000, seed: int = 11) -> float | None:
    """One-sided block-bootstrap p-value for mean trade R > 0."""
    if len(trades) < 10:
        return None
    samples = (sum(sample) / len(sample) for sample, _ in _fold_block_samples(trades, n, seed))
    return round(sum(1 for value in samples if value <= 0) / n, 4)


def paired_bar_diff_vs_baseline(a_trades: list[dict], b_trades: list[dict], folds: list[dict], bars: list,
                                n: int = 5000, seed: int = 23) -> dict:
    """Paired circular block bootstrap of per-candle R returns; no-trade bars are zero for both engines."""
    a = {(int(t.get("fold", -1)), int(t["bar_index"])): float(t["result_r"]) for t in a_trades}
    b = {(int(t.get("fold", -1)), int(t["bar_index"])): float(t["result_r"]) for t in b_trades}
    keys = [(int(f["fold"]), int(bars[j].i)) for f in folds for j in range(f["oos"][0], f["oos"][1])]
    if len(keys) < 100:
        return {"delta_r_per_oos_bar": None, "ci95": None, "p_better": None, "bars": len(keys),
                "method": "paired_circular_block_bootstrap", "note": "insufficient common OOS bars"}
    fold_deltas = [
        [a.get((int(f["fold"]), int(bars[j].i)), 0.0) - b.get((int(f["fold"]), int(bars[j].i)), 0.0)
         for j in range(f["oos"][0], f["oos"][1])]
        for f in folds
    ]
    fold_deltas = [values for values in fold_deltas if values]
    delta = [value for values in fold_deltas for value in values]
    mean = sum(delta) / len(delta)
    block = max(2, int(math.sqrt(len(delta))))
    rnd = random.Random(seed)
    weights = [len(values) for values in fold_deltas]
    draws = []
    for _ in range(n):
        sample = []
        while len(sample) < len(delta):
            fold_index = rnd.choices(range(len(fold_deltas)), weights=weights, k=1)[0]
            values = fold_deltas[fold_index]
            start = rnd.randrange(len(values))
            sample.extend(values[(start + off) % len(values)] for off in range(min(block, len(values))))
        sample = sample[:len(delta)]
        draws.append(sum(sample) / len(sample))
    draws.sort()
    lo, hi = draws[int(0.025*n)], draws[min(n-1, int(0.975*n))]
    return {"delta_r_per_oos_bar": round(mean, 6), "ci95": [round(lo, 6), round(hi, 6)],
            "p_better": round(sum(x <= 0 for x in draws) / n, 4), "bars": len(keys), "block_bars": block,
            "resamples": n, "method": "paired_circular_block_bootstrap"}


def t_stat(rs: list[float]) -> float | None:
    if len(rs) < 3:
        return None
    m = sum(rs) / len(rs)
    sd = math.sqrt(sum((x - m) ** 2 for x in rs) / (len(rs) - 1))
    return round(m / (sd / math.sqrt(len(rs))), 3) if sd > 0 else None


def diff_vs_baseline(a: list[float], b: list[float], n: int = 5000, seed: int = 5) -> dict:
    if len(a) < 10 or len(b) < 10:
        return {"delta_expectancy_r": None, "ci95": None, "p_better": None}
    rnd = random.Random(seed)
    ds = []
    for _ in range(n):
        ma = sum(a[rnd.randrange(len(a))] for _ in range(len(a))) / len(a)
        mb = sum(b[rnd.randrange(len(b))] for _ in range(len(b))) / len(b)
        ds.append(ma - mb)
    ds.sort()
    d0 = sum(a) / len(a) - sum(b) / len(b)
    return {"delta_expectancy_r": round(d0, 4), "ci95": [round(ds[int(0.025 * n)], 4), round(ds[int(0.975 * n)], 4)],
            "p_better": round(sum(1 for x in ds if x <= 0) / n, 4)}


def by_key(trades, key) -> dict:
    out = {}
    for t in trades:
        out.setdefault(t.get(key), []).append(t)
    return {k: (v.short(metrics(x)) if len(x) >= 10 else {"total_trades": len(x), "note": "sample < 10"}) for k, x in out.items()}

def reason_family(why: str) -> str:
    """Collapse numeric reason strings into stable, auditable strategy families."""
    text = str(why or "").strip()
    if text.startswith("momentum er"):
        return "momentum_continuation"
    if text.startswith("mean reversion z"):
        return "mean_reversion"
    if text.startswith("HTF ") and "EMA20 re-cross" in text:
        return "mtf_ema20_recross"
    if text == "order flow aligned":
        return "orderflow_aligned"
    if text.startswith("sweep +"):
        return "liquidity_sweep_confirmed"
    return text[:80] or "unspecified"


def by_reason_family(trades: list[dict]) -> dict:
    grouped = {}
    for trade in trades:
        grouped.setdefault(reason_family(trade.get("why", "")), []).append(trade)
    return {key: (v.short(metrics(rows)) if len(rows) >= 10 else
                  {"total_trades": len(rows), "note": "sample < 10"})
            for key, rows in grouped.items()}
