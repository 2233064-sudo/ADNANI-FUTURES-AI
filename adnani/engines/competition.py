"""`python -m adnani compete SYMBOL TF` -- engine competition on real, locally cached KuCoin data.

Each engine (baseline, A..E rule engines, decision center, ML models G) is evaluated with the *same* purged
walk-forward folds, costs and exit model. Output: per-engine OOS metrics, IS (last fold) shown separately, fold
stability verdict, bootstrap significance, difference vs. baseline, regime / direction breakdowns, Monte Carlo and a
risk-parameter sensitivity grid. An engine is only ``ELIGIBLE_FOR_SHADOW_PROMOTION`` when it passes every check; nothing
is ever applied automatically.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from .. import marketdata as md
from ..backtest.engine import precompute
from ..backtest.metrics import metrics
from ..exchange.kucoin import KuCoinFuturesClient, tf_ms
from ..filters.library import HTF_MAP
from ..research import validation as v
from ..settings_store import SettingsStore
from . import features as fz
from . import harness as h
from . import rules

DEFAULT_DAYS = {"1h": 365, "15m": 180, "5m": 60}
MTF_KEYS = {"1h": ("4h", "1d"), "15m": ("1h", "4h", "1d"), "5m": ("1h", "4h", "1d")}
TF_ROLE = {"1d": "direction / regime", "4h": "direction / regime", "1h": "setup (entry on 1h runs)",
           "15m": "entry trigger", "5m": "entry trigger (precision)"}
ML_KINDS = ("lgbm", "rf", "logit")


def load(db_path: Path, symbol: str, tf: str, days: int, client=None):
    keys = MTF_KEYS.get(tf, ("4h", "1d"))
    htf_keys = sorted(k for k in set(keys) | {HTF_MAP.get(tf)} if k)
    if client is not None:
        # Explicit refresh path for auditable OOS runs. Never anchor a report to
        # an old cache tail: use exchange server time and refill every required
        # timeframe plus funding before computing folds.
        end = client.server_time()
        start = end - days * 86_400_000
        candles = md.history(client, db_path, symbol, tf, start - 300 * tf_ms(tf), end)
        if not candles:
            raise ValueError(f"KuCoin returned no {symbol} {tf} candles for refreshed research")
        htf = {
            k: md.history(client, db_path, symbol, k, start - 300 * tf_ms(k), end)
            for k in htf_keys
        }
        funding = md.sync_funding(client, db_path, symbol, candles[0].ts - 86_400_000, end + tf_ms(tf))
        return candles, htf, funding, keys, start
    c_all = md.load_candles(db_path, symbol, tf)
    if not c_all:
        raise ValueError(f"no cached {symbol} {tf} candles; use --refresh to fetch first")
    end = c_all[-1].ts
    start = end - days * 86_400_000
    candles = [c for c in c_all if c.ts >= start - 300 * tf_ms(tf)]
    htf = {k: md.load_candles(db_path, symbol, k) for k in htf_keys}
    funding = md.load_funding(db_path, symbol, candles[0].ts - 86_400_000, end + tf_ms(tf))
    return candles, htf, funding, keys, start


def verdict(ev, base_rs, paired_cmp=None, p_bonf_alpha: float = 0.05, n_tests: int = 1) -> dict:
    vd = v.stability_verdict(ev)
    rs = [t["result_r"] for t in ev["trades"]]
    p = h.bootstrap_trade_mean_p(ev["trades"])
    ci = h.bootstrap_trade_mean_ci(ev["trades"])
    cmp = h.diff_vs_baseline(rs, base_rs)
    reasons = list(vd["reasons"])
    if p is None or p * n_tests >= p_bonf_alpha:
        reasons.append(f"not significant after Bonferroni (p={p}, tests={n_tests})")
    if ci is None or ci["lower"] <= 0:
        reasons.append("OOS expectancy 95% bootstrap CI includes zero or sample is too small")
    if cmp["delta_expectancy_r"] is None or cmp["ci95"] is None or cmp["ci95"][0] <= 0:
        reasons.append("not better than baseline with 95% confidence (trade bootstrap)")
    if paired_cmp is None or paired_cmp["ci95"] is None or paired_cmp["ci95"][0] <= 0:
        reasons.append("paired same-candle block-bootstrap does not prove positive edge over baseline")
    return dict(vd, bootstrap_p=p, bootstrap_p_adjusted=None if p is None else round(min(1.0, p * n_tests), 4),
                multiple_testing_tests=n_tests, expectancy_ci95=ci, t_stat=h.t_stat(rs), vs_baseline=cmp,
                paired_vs_baseline=paired_cmp,
                status="ELIGIBLE_FOR_SHADOW_PROMOTION" if not reasons else "REJECTED", reasons=reasons)

def run(db_path: Path, symbol: str, tf: str, days: int | None = None, folds: int = 4, is_ratio: float = 0.5,
        ml: bool = True, progress=None, n_tests: int = 6, refresh: bool = False) -> dict:
    t0 = time.time()
    days = days or DEFAULT_DAYS.get(tf, 180)
    snap = SettingsStore(db_path).snapshot()
    s = snap["settings"]
    client = KuCoinFuturesClient() if refresh else None
    candles, htf, funding, keys, start = load(db_path, symbol, tf, days, client=client)
    first = next(k for k, c in enumerate(candles) if c.ts >= start)
    filt_htf = {HTF_MAP[tf]: htf[HTF_MAP[tf]]} if HTF_MAP.get(tf) in htf else {}
    bars = precompute(symbol, tf, candles, filt_htf, funding, snap["filters"], start=max(first, 210), progress=progress)
    feats = fz.compute(candles, tf, {k: htf[k] for k in keys})
    horizon = int(s["signal_expiry_bars"]) + int(s["cooldown_bars"])
    fl = v.purged_folds(bars, folds, is_ratio, horizon, horizon)
    reg = lambda i: rules.regime(feats[i])  # noqa: E731

    static = lambda pk: (lambda f: (pk, {}))  # noqa: E731
    engines = {
        "baseline": static(h.baseline_picker(s)),
        "A_math": static(h.rule_picker(rules.engine_a, feats, s)),
        "B_smc": static(h.rule_picker(rules.engine_b, feats, s)),
        "C_quant": static(h.rule_picker(rules.engine_c, feats, s)),
        "D_orderflow": static(h.rule_picker(rules.engine_d, feats, s)),
        "E_mtf": static(h.rule_picker(rules.engine_e, feats, s, keys=keys)),
        "center": static(h.center_picker(feats, s, keys)),
    }
    ml_info = {}
    if ml:
        for kind in ML_KINDS:
            cache = {}

            def pf(f, kind=kind, cache=cache):
                res, info = h.ml_fold(kind, candles, bars, f, feats, s, funding, tf, keys, horizon)
                cache[f["fold"]] = info
                if res is None:
                    return None, dict(info, is_eval=False)
                pred, tau = res
                return h._pred_picker(pred, tau), dict(info, is_eval=False)
            engines[f"G_{kind}"] = pf
            ml_info[kind] = cache

    out = {"symbol": symbol, "timeframe": tf, "days": days, "candles": len(candles), "bars_evaluated": len(bars),
           "mtf": {"bias_timeframes": list(keys), "entry_timeframe": tf, "roles": {k: TF_ROLE.get(k) for k in (*keys, tf)}},
           "data_source": "KuCoin Futures public REST klines + funding (cached locally). Order flow (tape/CVD/OI history) "
                          "is not available historically -> NO_DATA, engine D abstains in backtests.",
           "method": {"folds": folds, "is_ratio": is_ratio, "purge_bars": horizon, "embargo_bars": horizon,
                      "costs": {"taker_fee": s["taker_fee"], "slippage_bps": s["slippage_bps"], "funding": "historical"},
                      "exit_model": "50% at TP1 then break-even, stop-first on ambiguous candles, gap fills at open"},
           "engines": {}}
    evs = {}
    for name, pf in engines.items():
        ev = h.evaluate(candles, bars, fl, pf, s, funding, tf, reg)
        evs[name] = ev
    base_rs = [t["result_r"] for t in evs["baseline"]["trades"]]
    for name, ev in evs.items():
        tr = ev["trades"]
        rs = [t["result_r"] for t in tr]
        ev["oos"]["expectancy_ci95"] = h.bootstrap_trade_mean_ci(tr)
        ev["oos"]["bootstrap_method"] = "fold_stratified_circular_block_bootstrap"
        paired = None if name == "baseline" else h.paired_bar_diff_vs_baseline(tr, evs["baseline"]["trades"], fl, bars)
        engine_verdict = (verdict(ev, base_rs, paired_cmp=paired, n_tests=n_tests) if name != "baseline"
                          else dict(v.stability_verdict(ev), bootstrap_p=h.bootstrap_trade_mean_p(tr),
                                    expectancy_ci95=h.bootstrap_trade_mean_ci(tr), t_stat=h.t_stat(base_rs)))
        if name == "D_orderflow" and not tr:
            engine_verdict = dict(engine_verdict, status="INSUFFICIENT_SAMPLE",
                                  reasons=list(engine_verdict.get("reasons", [])) +
                                  ["Historical KuCoin tape/CVD/open-interest series are unavailable; D_orderflow correctly abstains on NO_DATA and is not statistically scored."])
        out["engines"][name] = {
            "oos": ev["oos"], "is_last_fold": ev["is_last"], "folds": ev["folds"],
            "verdict": engine_verdict,
            "by_direction": h.by_key(tr, "direction"), "by_regime": h.by_key(tr, "regime"),
            "by_reason": h.by_key(tr, "why"), "by_reason_family": h.by_reason_family(tr),
            "monte_carlo": v.monte_carlo(tr) if len(tr) >= 10 else None,
        }
    # risk-parameter sensitivity: does the ranking survive small changes of the exit geometry?
    grid = []
    for rr in (1.5, 2.0):
        for lb in (6, 12):
            s2 = dict(s, rr_tp1=rr, sl_lookback=lb)
            row = {"rr_tp1": rr, "sl_lookback": lb}
            for name, mk in (("baseline", h.baseline_picker(s2)), ("A_math", h.rule_picker(rules.engine_a, feats, s2)),
                             ("B_smc", h.rule_picker(rules.engine_b, feats, s2)), ("C_quant", h.rule_picker(rules.engine_c, feats, s2)),
                             ("E_mtf", h.rule_picker(rules.engine_e, feats, s2, keys=keys)), ("center", h.center_picker(feats, s2, keys))):
                fe = []
                allt = []
                for f in fl:
                    t = h.run_engine(candles, bars, f["oos"], mk, s2, funding, tf)
                    allt += t
                    fe.append(metrics(t)["expectancy_r"])
                m = metrics(allt)
                row[name] = {"trades": m["total_trades"], "expectancy_r": m["expectancy_r"], "pf": m["profit_factor"], "fold_expectancy": fe}
            grid.append(row)
    out["sensitivity"] = grid
    out["regime_counts"] = {}
    for b in bars:
        r = rules.regime(feats[b.i])
        out["regime_counts"][r] = out["regime_counts"].get(r, 0) + 1
    out["runtime_sec"] = round(time.time() - t0, 1)
    return out


def write(rep: dict, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    p = out_dir / f"compete_{rep['symbol']}_{rep['timeframe']}_{rep['days']}d.json"
    p.write_text(json.dumps(rep, indent=1, default=str))
    return p


def summary(rep: dict) -> dict:
    return {name: {"trades": e["oos"]["total_trades"], "pf": e["oos"]["profit_factor"], "exp": e["oos"]["expectancy_r"],
                   "net_r": e["oos"]["net_r"], "status": e["verdict"].get("status", "BASELINE"),
                   "fold_exp": [f["oos"]["expectancy_r"] for f in e["folds"]]} for name, e in rep["engines"].items()}
