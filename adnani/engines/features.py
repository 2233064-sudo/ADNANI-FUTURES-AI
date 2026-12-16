"""Causal per-bar features for the multi-engine research harness.

Every feature at index ``i`` is computed from ``candles[..i]`` (all closed) and from higher-timeframe candles whose
*close time* is <= the close time of bar ``i``. ``test_engines.py`` checks this by mutating the future and asserting
that past features do not change (look-ahead test).

Definitions (all dimensionless so they transfer across symbols):

* ``atr``          Wilder ATR(14)
* ``ret_z``        log return of bar i divided by the stdev of the previous 100 log returns
* ``mom``          (close_i - close_{i-10}) / (ATR_i * sqrt(10))           -- volatility-normalised momentum
* ``er``           Kaufman efficiency ratio over 20 bars (0 = noise, 1 = straight line)
* ``updown``       (sum of bullish bodies - bearish bodies) / sum of bodies, last 20 bars  (-1..1)
* ``compression``  mean TR(5) / mean TR(50)   (<1 = contraction, >1 = expansion)
* ``breakout``     +1 close above the prior 20-bar high, -1 below the prior 20-bar low, else 0
* ``abnormal``     1 if |ret_z| > 4 or TR_i > 4 * ATR_{i-1}
* ``vol_cluster``  lag-1 autocorrelation of |log return| over 100 bars (volatility clustering)
* ``ac1``          lag-1 autocorrelation of log returns over 100 bars (momentum > 0, mean reversion < 0)
* ``z50``          (close - SMA50) / stdev50
* ``hh_hl``        +1 last two *confirmed* fractal swings are HH and HL, -1 LH and LL, else 0 (fractal 3/3,
                   a swing at j is only known from bar j+3)
* ``hh_hl_prev``   hh_hl five bars earlier (structure change detection)
* ``range_pos``    position of close inside the 100-bar range (0 = low, 1 = high) -- premium/discount
* ``atr_pct``      percentile rank of ATR/close among the previous 200 bars
* ``ema20_cross``  +1 close crossed above EMA20 on this bar, -1 crossed below, else 0
* ``htf:<tf>``     bias of a higher timeframe: +1 EMA20>EMA50 and close>EMA20 and EMA20 rising (3 bars), -1 mirror,
                   0 otherwise; only HTF candles closed at or before bar i's close are used.
"""
from __future__ import annotations

import bisect
import math

from .. import indicators as ind
from ..exchange.kucoin import Candle, tf_ms

FEATURE_KEYS = ("mom", "er", "updown", "compression", "breakout", "abnormal", "vol_cluster", "ac1", "z50", "hh_hl",
                "hh_hl_prev", "range_pos", "atr_pct", "ema20_cross", "ret_z")


def _autocorr(x: list[float]) -> float:
    n = len(x)
    if n < 10:
        return 0.0
    m = sum(x) / n
    num = sum((x[k] - m) * (x[k - 1] - m) for k in range(1, n))
    den = sum((v - m) ** 2 for v in x)
    return num / den if den > 0 else 0.0


def _swings(candles: list[Candle], left: int = 3, right: int = 3):
    """Fractal swings with confirmation index (j + right)."""
    hs, ls = [], []
    for j in range(left, len(candles) - right):
        h, lo = candles[j].high, candles[j].low
        if all(h > candles[k].high for k in range(j - left, j)) and all(h >= candles[k].high for k in range(j + 1, j + right + 1)):
            hs.append((j + right, h))
        if all(lo < candles[k].low for k in range(j - left, j)) and all(lo <= candles[k].low for k in range(j + 1, j + right + 1)):
            ls.append((j + right, lo))
    return hs, ls


def htf_bias_series(htf: list[Candle]) -> list[int]:
    closes = [c.close for c in htf]
    e20, e50 = ind.ema(closes, 20), ind.ema(closes, 50)
    out = []
    for k in range(len(htf)):
        if k < 53 or e20[k] is None or e50[k] is None or e20[k - 3] is None:
            out.append(0)
            continue
        up = e20[k] > e50[k] and closes[k] > e20[k] and e20[k] > e20[k - 3]
        dn = e20[k] < e50[k] and closes[k] < e20[k] and e20[k] < e20[k - 3]
        out.append(1 if up else -1 if dn else 0)
    return out


def compute(candles: list[Candle], tf: str, htf: dict[str, list[Candle]] | None = None) -> list[dict | None]:
    """Feature dict per bar (None during warm-up)."""
    n = len(candles)
    hi = [c.high for c in candles]
    lo = [c.low for c in candles]
    cl = [c.close for c in candles]
    op = [c.open for c in candles]
    atr = ind.atr(hi, lo, cl, 14)
    tr = ind.true_range(hi, lo, cl)
    e20 = ind.ema(cl, 20)
    lr = [0.0] + [math.log(cl[k] / cl[k - 1]) if cl[k - 1] > 0 and cl[k] > 0 else 0.0 for k in range(1, n)]
    hs, ls = _swings(candles)
    hs_conf, ls_conf = [h[0] for h in hs], [x[0] for x in ls]
    step = tf_ms(tf)
    htf = htf or {}
    hmaps = {}
    for k, v in htf.items():
        hmaps[k] = ([c.ts + tf_ms(k) for c in v], htf_bias_series(v))
    out: list[dict | None] = []
    hh_hist: list[int] = []
    for i in range(n):
        if i < 210 or atr[i] is None or atr[i] <= 0 or atr[i - 1] is None:
            out.append(None)
            hh_hist.append(0)
            continue
        a = atr[i]
        prev = lr[i - 100:i]
        sd = ind.stdev(prev)
        ret_z = lr[i] / sd if sd > 0 else 0.0
        mom = (cl[i] - cl[i - 10]) / (a * math.sqrt(10))
        path = sum(abs(cl[k] - cl[k - 1]) for k in range(i - 19, i + 1))
        er = abs(cl[i] - cl[i - 20]) / path if path > 0 else 0.0
        bodies = [cl[k] - op[k] for k in range(i - 19, i + 1)]
        bsum = sum(abs(b) for b in bodies)
        updown = sum(bodies) / bsum if bsum > 0 else 0.0
        tr5, tr50 = sum(tr[i - 4:i + 1]) / 5, sum(tr[i - 49:i + 1]) / 50
        compression = tr5 / tr50 if tr50 > 0 else 1.0
        h20, l20 = max(hi[i - 20:i]), min(lo[i - 20:i])
        breakout = 1 if cl[i] > h20 else -1 if cl[i] < l20 else 0
        abnormal = 1 if abs(ret_z) > 4 or tr[i] > 4 * atr[i - 1] else 0
        absr = [abs(x) for x in lr[i - 99:i + 1]]
        w50 = cl[i - 49:i + 1]
        m50 = sum(w50) / 50
        s50 = ind.stdev(w50)
        z50 = (cl[i] - m50) / s50 if s50 > 0 else 0.0
        # confirmed swings only
        kh = bisect.bisect_right(hs_conf, i)
        kl = bisect.bisect_right(ls_conf, i)
        hh_hl = 0
        if kh >= 2 and kl >= 2:
            h1, h0 = hs[kh - 1][1], hs[kh - 2][1]
            l1, l0 = ls[kl - 1][1], ls[kl - 2][1]
            hh_hl = 1 if h1 > h0 and l1 > l0 else -1 if h1 < h0 and l1 < l0 else 0
        hh_hist.append(hh_hl)
        h100, l100 = max(hi[i - 99:i + 1]), min(lo[i - 99:i + 1])
        range_pos = (cl[i] - l100) / (h100 - l100) if h100 > l100 else 0.5
        ap = [atr[k] / cl[k] for k in range(i - 200, i) if atr[k] is not None and cl[k] > 0]
        cur = a / cl[i]
        atr_pct = sum(1 for x in ap if x < cur) / len(ap) if ap else 0.5
        cross = 0
        if e20[i] is not None and e20[i - 1] is not None:
            if cl[i] > e20[i] and cl[i - 1] <= e20[i - 1]:
                cross = 1
            elif cl[i] < e20[i] and cl[i - 1] >= e20[i - 1]:
                cross = -1
        f = {"i": i, "atr": a, "ret_z": ret_z, "mom": mom, "er": er, "updown": updown, "compression": compression,
             "compression_prev": (sum(tr[i - 5:i]) / 5) / (sum(tr[i - 50:i]) / 50) if sum(tr[i - 50:i]) > 0 else 1.0,
             "breakout": breakout, "abnormal": abnormal, "vol_cluster": _autocorr(absr), "ac1": _autocorr(lr[i - 99:i + 1]),
             "z50": z50, "hh_hl": hh_hl, "hh_hl_prev": hh_hist[i - 5], "range_pos": range_pos, "atr_pct": atr_pct,
             "ema20_cross": cross}
        close_ms = candles[i].ts + step
        for k, (ts, bias) in hmaps.items():
            j = bisect.bisect_right(ts, close_ms) - 1
            f[f"htf:{k}"] = bias[j] if j >= 0 else 0
        out.append(f)
    return out
