"""Writes cloudflare/test/expected_engines.json: Python reference features / regime / rule-engine outputs on real
KuCoin XBTUSDTM candles, for the JS port parity test (cloudflare/test/engines.test.js).
Run from the repo root:  python cloudflare/test/gen_expected_engines.py"""
import json
from pathlib import Path

from adnani.engines import features as F
from adnani.engines import rules as R
from adnani.exchange.kucoin import Candle

ROOT = Path(__file__).resolve().parents[2]
fx = json.loads((ROOT / "tests/fixtures/xbtusdtm_real.json").read_text())
c1 = [Candle(*r) for r in fx["1h"]]
c4 = [Candle(*r) for r in fx["4h"]]
# deterministic vote patterns covering sweep/confirmation/order-flow branches
KEYS = ["liquidity_sweep", "bos_choch", "fvg", "order_block", "smc", "volume_delta", "cvd", "open_interest", "funding_rate"]


def votes_for(i):
    return {k: ((i * 7 + j * 13 + (i // 3) * j) % 3) - 1 for j, k in enumerate(KEYS)}


cases = []
for i in range(400, len(c1)):
    sl = c1[i - 399:i + 1]
    f = F.compute(sl, "1h", {"4h": c4, "1d": []})[-1]
    v = votes_for(i)
    base = ["LONG", "SHORT", None][i % 3]
    keys = ("4h",) if i % 2 else ("4h", "1d")
    out = {"A": R.engine_a(f, v, None), "B": R.engine_b(f, v, None), "C": R.engine_c(f, v, None),
           "D": R.engine_d(f, v, None), "E": R.engine_e(f, v, None, keys), "center": R.decision_center(f, v, None, base, keys)}
    cases.append({"i": i, "features": f, "regime": R.regime(f), "votes": v, "baseline": base, "keys": list(keys),
                  "out": {k: [d, s] for k, (d, s, _) in out.items()}})
(ROOT / "cloudflare/test/expected_engines.json").write_text(json.dumps({"feature_keys": list(F.FEATURE_KEYS), "cases": cases}))
print(len(cases), "cases;", sum(1 for c in cases if c["features"] is None), "without features")
