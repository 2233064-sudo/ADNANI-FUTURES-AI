"""Python reference backtest + walk-forward results for the JS parity test."""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from adnani.exchange.kucoin import Candle
from adnani.backtest.engine import backtest, walk_forward
from adnani.filters import REGISTRY
from adnani.settings_store import GLOBAL_SCHEMA

fx = json.loads((Path(__file__).resolve().parents[2] / "tests/fixtures/xbtusdtm_real.json").read_text())
c1 = [Candle(*r) for r in fx["1h"]]; c4 = [Candle(*r) for r in fx["4h"]]
settings = {k: s["default"] for k, s in GLOBAL_SCHEMA.items()}
settings.update(min_score=15.0, min_agree=2, min_net_rr=1.0)
snap = {"settings": settings, "filters": {f: {"enabled": True, "params": s.defaults()} for f, s in REGISTRY.items()}}
funding = [(c1[0].ts + k * 8 * 3600_000, 0.0001 * ((k % 5) - 2)) for k in range(80)]
bt = backtest("XBTUSDTM", "1h", c1, {"4h": c4}, funding, snap)
wf = walk_forward("XBTUSDTM", "1h", c1, {"4h": c4}, funding, snap, folds=3)
Path(__file__).with_name("expected_bt.json").write_text(json.dumps({"snapshot": snap, "funding": funding, "backtest": bt, "walk_forward": wf}))
print("bt trades", bt["metrics"]["total_trades"], "net", bt["metrics"]["net_r"], "| wf oos", wf["metrics"]["total_trades"], wf["overfitting"]["flags"])
