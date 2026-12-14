"""Generates the Python reference results that the JS port must reproduce exactly.
Run: python cloudflare/test/gen_expected.py  (from repo root)"""
import json, sys, copy
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from adnani.exchange.kucoin import Candle
from adnani.engine.context import MarketContext
from adnani.engine.signal_engine import compute_results, decide
from adnani.filters import REGISTRY
from adnani.settings_store import GLOBAL_SCHEMA
from adnani.backtest.sim import simulate

fx = json.loads((Path(__file__).resolve().parents[2] / "tests/fixtures/xbtusdtm_real.json").read_text())
C = lambda rows: [Candle(*r) for r in rows]
c1, c4 = C(fx["1h"]), C(fx["4h"])
settings = {k: s["default"] for k, s in GLOBAL_SCHEMA.items()}
base_filters = {fid: {"enabled": True, "params": spec.defaults()} for fid, spec in REGISTRY.items()}
variant = copy.deepcopy(base_filters)
variant["smc"]["params"]["block_wrong_zone"] = True
variant["ema"]["params"]["required"] = True
variant["rsi"]["params"].update(period=9, weight=2.0)
variant["htf"]["params"]["timeframe"] = "1d"
variant["stochastic"]["enabled"] = False
variant["volatility"]["params"]["min_percentile"] = 0.2

def tape(i):  # deterministic synthetic tape for logic parity only (never used in production)
    out = []
    for j, c in enumerate(c1[max(0, i - 40):i + 1]):
        out.append({"ts": c.ts + j, "side": "buy" if c.close >= c.open else "sell", "size": c.volume / 1000, "price": c.close})
    return out

def oi(i):
    return [(c.ts, 1e6 + (k * 37 % 101) * 1000 + c.close, c.close) for k, c in enumerate(c1[max(0, i - 30):i + 1])]

def res_dict(r):
    return {k: getattr(r, k) for k in ("filter_id", "status", "vote", "strength", "reason", "blocks", "contribution")}

cases = []
for name, filters, mode in (("default_backtest", base_filters, "backtest"), ("variant_live", variant, "live")):
    for i in range(55, len(c1), 3):
        win = c1[max(0, i - 399):i + 1]
        kw = dict(symbol="XBTUSDTM", timeframe="1h", candles=win, htf_candles={"4h": c4, "1d": []}, funding_rate=0.0001 * ((i % 7) - 3), mode=mode)
        if mode == "live":
            kw.update(trades=tape(i), oi_series=oi(i))
            if i % 11 == 0:
                kw["data_errors"] = {"funding": "HTTP 500"}
        ctx = MarketContext(**kw)
        if len(win) < 60:
            continue
        results = compute_results(ctx, filters)
        d = decide(ctx, results, settings)
        case = {"case": name, "i": i, "decision": d.decision, "setup_score": d.setup_score, "quality": d.quality, "agree": d.agree,
                "oppose": d.oppose, "net_rr": d.net_rr, "rejections": d.rejections, "reasons": d.reasons,
                "levels": d.levels.__dict__ if d.levels else None, "results": [res_dict(r) for r in d.results]}
        if d.levels and i + 1 < len(c1):
            lv = d.levels
            s = simulate(d.decision if d.is_signal else ("LONG" if d.raw_score > 0 else "SHORT"), lv.entry, lv.stop_loss, lv.tp1, lv.tp2,
                         c1[i].ts, c1[i + 1:], settings["signal_expiry_bars"], settings["taker_fee"], settings["slippage_bps"],
                         [(c1[i].ts + 3600_000 * 5, 0.0001), (c1[i].ts + 3600_000 * 13, -0.0002)])
            case["sim"] = {"status": s.status, "exit_ts": s.exit_ts, "result_r": s.result_r, "bars_held": s.bars_held}
        cases.append(case)
out = Path(__file__).with_name("expected.json")
out.write_text(json.dumps({"settings": settings, "base_filters": base_filters, "variant": variant, "cases": cases}))
print("cases", len(cases), "signals", sum(c["decision"] != "NO_TRADE" for c in cases))
