"""All trading filters. Each filter has one measurable job (see docs/FILTERS.md)."""
from __future__ import annotations

from .. import indicators as ind
from ..analysis import price_action as pa
from ..analysis import quant as qt
from ..analysis import smc
from ..engine.context import MarketContext
from ..exchange.kucoin import tf_ms
from .base import FilterResult, NoData, register


def R(vote: int = 0, strength: float = 0.0, reason: str = "", blocks: list[str] | None = None, **metrics) -> FilterResult:
    return FilterResult("", "", vote=vote, strength=max(0.0, min(1.0, float(strength))), reason=reason,
                        blocks=blocks or [], metrics=metrics)


def need(ctx: MarketContext, bars: int) -> None:
    if len(ctx.candles) < bars:
        raise NoData(f"need {bars} closed candles, have {len(ctx.candles)}")


def need_atr(ctx: MarketContext, period: int = 14) -> float:
    a = ctx.atr(period)
    if not a or a <= 0:
        raise NoData("ATR not available")
    return a


I = lambda d, lo, hi, h="": {"type": "int", "default": d, "min": lo, "max": hi, "help": h}  # noqa: E731
F = lambda d, lo, hi, h="": {"type": "float", "default": d, "min": lo, "max": hi, "help": h}  # noqa: E731
B = lambda d, h="": {"type": "bool", "default": d, "help": h}  # noqa: E731


# =========================================================== indicators (E)
@register("ema", "EMA Trend", "روند EMA", "indicator",
          {"fast": I(21, 2, 200, "Fast EMA period"), "slow": I(50, 3, 400, "Slow EMA period"),
           "trend": I(200, 0, 500, "Long-term EMA (0 = off). Blocks trades against it")},
          description="Fast/slow EMA alignment and price location.")
def f_ema(ctx: MarketContext, p: dict) -> FilterResult:
    if p["fast"] >= p["slow"]:
        raise ValueError("fast period must be < slow period")
    need(ctx, max(p["slow"], p["trend"]) + 2)
    a = need_atr(ctx)
    ef, es = ind.last(ctx.ema(p["fast"])), ind.last(ctx.ema(p["slow"]))
    c = ctx.last.close
    blocks = []
    et = None
    if p["trend"]:
        et = ind.last(ctx.ema(p["trend"]))
        blocks = ["SHORT"] if c > et else ["LONG"]
    sep = abs(ef - es) / a
    if ef > es and c > ef:
        return R(1, min(1, sep / 1.5), f"EMA{p['fast']} > EMA{p['slow']}, price above", blocks, ema_fast=ef, ema_slow=es, ema_trend=et, sep_atr=sep)
    if ef < es and c < ef:
        return R(-1, min(1, sep / 1.5), f"EMA{p['fast']} < EMA{p['slow']}, price below", blocks, ema_fast=ef, ema_slow=es, ema_trend=et, sep_atr=sep)
    return R(0, 0, "EMAs not aligned with price", blocks, ema_fast=ef, ema_slow=es, ema_trend=et, sep_atr=sep)


@register("rsi", "RSI Momentum", "مومنتوم RSI", "indicator",
          {"period": I(14, 2, 100), "bull_level": F(55, 50, 90), "bear_level": F(45, 10, 50),
           "overbought": F(75, 55, 100, "Blocks LONG above"), "oversold": F(25, 0, 45, "Blocks SHORT below")})
def f_rsi(ctx, p):
    need(ctx, p["period"] + 2)
    r = ind.last(ind.rsi(ctx.closes, p["period"]))
    if r is None:
        raise NoData("RSI warm-up")
    blocks = (["LONG"] if r >= p["overbought"] else []) + (["SHORT"] if r <= p["oversold"] else [])
    if p["bull_level"] <= r < p["overbought"]:
        return R(1, (r - p["bull_level"]) / max(1e-9, p["overbought"] - p["bull_level"]) * 0.5 + 0.5, f"RSI {r:.1f} bullish momentum", blocks, rsi=r)
    if p["oversold"] < r <= p["bear_level"]:
        return R(-1, (p["bear_level"] - r) / max(1e-9, p["bear_level"] - p["oversold"]) * 0.5 + 0.5, f"RSI {r:.1f} bearish momentum", blocks, rsi=r)
    return R(0, 0, f"RSI {r:.1f} neutral/extreme", blocks, rsi=r)


@register("macd", "MACD", "MACD", "indicator", {"fast": I(12, 2, 100), "slow": I(26, 3, 200), "signal": I(9, 2, 50)})
def f_macd(ctx, p):
    if p["fast"] >= p["slow"]:
        raise ValueError("fast must be < slow")
    need(ctx, p["slow"] + p["signal"] + 2)
    a = need_atr(ctx)
    line, sig, hist = ind.macd(ctx.closes, p["fast"], p["slow"], p["signal"])
    h0, h1 = ind.last(hist), ind.last(hist, 1)
    if h0 is None or h1 is None:
        raise NoData("MACD warm-up")
    s = min(1.0, abs(h0) / (0.3 * a))
    if h0 > 0 and h0 >= h1:
        return R(1, s, "MACD histogram positive and rising", macd=ind.last(line), hist=h0)
    if h0 < 0 and h0 <= h1:
        return R(-1, s, "MACD histogram negative and falling", macd=ind.last(line), hist=h0)
    return R(0, 0, "MACD momentum fading", macd=ind.last(line), hist=h0)


@register("stochastic", "Stochastic", "استوکاستیک", "indicator",
          {"k_period": I(14, 3, 100), "d_period": I(3, 1, 20), "smooth": I(3, 1, 20),
           "upper": F(80, 50, 100), "lower": F(20, 0, 50)}, default_weight=0.5)
def f_stoch(ctx, p):
    need(ctx, p["k_period"] + p["d_period"] + p["smooth"] + 2)
    k, d = ind.stochastic(ctx.highs, ctx.lows, ctx.closes, p["k_period"], p["d_period"], p["smooth"])
    k0, d0, k1, d1 = ind.last(k), ind.last(d), ind.last(k, 1), ind.last(d, 1)
    if None in (k0, d0, k1, d1):
        raise NoData("Stochastic warm-up")
    if k1 <= d1 and k0 > d0 and k1 < p["lower"] + 10:
        return R(1, 1.0, f"%K crossed above %D from oversold ({k0:.0f})", k=k0, d=d0)
    if k1 >= d1 and k0 < d0 and k1 > p["upper"] - 10:
        return R(-1, 1.0, f"%K crossed below %D from overbought ({k0:.0f})", k=k0, d=d0)
    if k0 > d0 and k0 < p["upper"]:
        return R(1, 0.4, "%K above %D", k=k0, d=d0)
    if k0 < d0 and k0 > p["lower"]:
        return R(-1, 0.4, "%K below %D", k=k0, d=d0)
    return R(0, 0, "Stochastic at extreme without cross", k=k0, d=d0)


@register("volume", "Relative Volume", "حجم نسبی", "indicator",
          {"period": I(20, 5, 200), "threshold": F(1.3, 1.0, 10, "RVOL that counts as participation"),
           "min_rvol": F(0.4, 0, 1, "Block all trades below this RVOL (0 = off)")}, default_weight=0.75)
def f_volume(ctx, p):
    need(ctx, p["period"] + 1)
    v = ctx.volumes
    avg = sum(v[-p["period"] - 1:-1]) / p["period"]
    if avg <= 0:
        raise NoData("zero average volume")
    rvol = v[-1] / avg
    blocks = ["LONG", "SHORT"] if p["min_rvol"] and rvol < p["min_rvol"] else []
    c = ctx.last
    if rvol >= p["threshold"] and c.close != c.open:
        d = 1 if c.close > c.open else -1
        return R(d, min(1.0, (rvol - 1) / max(0.01, p["threshold"])), f"RVOL {rvol:.2f} on {'bull' if d > 0 else 'bear'} candle", blocks, rvol=rvol)
    return R(0, 0, f"RVOL {rvol:.2f}" + (" too low" if blocks else ""), blocks, rvol=rvol)


# ======================================================= market structure (A)
SWING = {"swing_left": I(3, 1, 10), "swing_right": I(3, 1, 10)}


@register("market_structure", "Market Structure", "ساختار بازار", "structure", dict(SWING),
          default_weight=1.5, description="HH/HL vs LH/LL trend from confirmed swings")
def f_structure(ctx, p):
    need(ctx, 40)
    s = ctx.structure(p["swing_left"], p["swing_right"])
    hs = [x.label for x in s.swings if x.kind == "H" and x.label][-2:]
    ls = [x.label for x in s.swings if x.kind == "L" and x.label][-2:]
    bull = hs.count("HH") + ls.count("HL")
    bear = hs.count("LH") + ls.count("LL")
    labels = ",".join(hs + ls)
    if s.trend == "bull" and bull >= bear:
        return R(1, 0.5 + 0.125 * bull, f"Bullish structure ({labels})", trend=s.trend, swings=labels)
    if s.trend == "bear" and bear >= bull:
        return R(-1, 0.5 + 0.125 * bear, f"Bearish structure ({labels})", trend=s.trend, swings=labels)
    return R(0, 0, f"Mixed structure ({s.trend}; {labels})", trend=s.trend, swings=labels)


@register("bos_choch", "BOS / CHoCH", "شکست ساختار BOS/CHoCH", "structure",
          dict(SWING, max_age=I(12, 1, 100, "Max bars since the break")), default_weight=1.25)
def f_bos(ctx, p):
    need(ctx, 40)
    s = ctx.structure(p["swing_left"], p["swing_right"])
    ev = s.last_event
    if ev is None:
        return R(0, 0, "No structure break yet")
    age = len(ctx.candles) - 1 - ev.idx
    if age > p["max_age"]:
        return R(0, 0, f"Last {ev.kind} is {age} bars old", age=age, kind=ev.kind)
    d = 1 if ev.direction == "bull" else -1
    strength = (1.0 if ev.kind == "BOS" else 0.8) * (1 - age / (p["max_age"] + 1) * 0.5)
    return R(d, strength, f"{ev.direction} {ev.kind} at {ev.level:g} ({age} bars ago)", kind=ev.kind, level=ev.level, age=age)


@register("liquidity_sweep", "Liquidity Sweep", "جاروی نقدینگی", "structure",
          dict(SWING, lookback=I(3, 1, 20, "Bars to look back for the sweep")))
def f_sweep(ctx, p):
    need(ctx, 40)
    s = ctx.structure(p["swing_left"], p["swing_right"])
    from ..analysis.structure import detect_sweep
    sw = detect_sweep(ctx.candles, s.swings, p["swing_right"], p["lookback"])
    if not sw:
        return R(0, 0, "No recent liquidity sweep")
    d = 1 if sw["direction"] == "bull" else -1
    return R(d, 1.0, f"{sw['side']} liquidity swept at {sw['level']:g}", **sw)


# ================================================== smart money concepts (B)
@register("order_block", "Order Block", "اردر بلاک", "smc", dict(SWING, ob_lookback=I(10, 2, 50)))
def f_ob(ctx, p):
    need(ctx, 40)
    s = ctx.structure(p["swing_left"], p["swing_right"])
    obs = [z for z in smc.order_blocks(ctx.candles, s, p["ob_lookback"]) if not z.mitigated]
    c = ctx.last
    for z in reversed(obs):
        if z.idx >= len(ctx.candles) - 1:
            continue
        if smc.touching(z, c):
            if z.direction == "bull" and c.close > z.bottom:
                return R(1, 1.0, f"Reacting from bullish OB {z.bottom:g}-{z.top:g}", top=z.top, bottom=z.bottom)
            if z.direction == "bear" and c.close < z.top:
                return R(-1, 1.0, f"Reacting from bearish OB {z.bottom:g}-{z.top:g}", top=z.top, bottom=z.bottom)
    return R(0, 0, f"No active order block touched ({len(obs)} unmitigated)", active=len(obs))


@register("fvg", "Fair Value Gap", "شکاف ارزش منصفانه FVG", "smc",
          {"min_size_atr": F(0.2, 0, 5, "Minimum gap size in ATR"), "lookback": I(40, 5, 300)})
def f_fvg(ctx, p):
    need(ctx, 30)
    a = need_atr(ctx)
    zones = smc.fair_value_gaps(ctx.candles, p["min_size_atr"], a, p["lookback"])
    c, n = ctx.last, len(ctx.candles)
    fresh = [z for z in zones if z.idx >= n - 2]
    if fresh:
        z = fresh[-1]
        d = 1 if z.direction == "bull" else -1
        return R(d, 0.7, f"New {z.direction} FVG (displacement) {z.bottom:g}-{z.top:g}", top=z.top, bottom=z.bottom)
    for z in reversed([z for z in zones if not z.mitigated and z.idx < n - 1]):
        if smc.touching(z, c):
            d = 1 if z.direction == "bull" else -1
            return R(d, 1.0, f"Price retesting {z.direction} FVG {z.bottom:g}-{z.top:g}", top=z.top, bottom=z.bottom)
    return R(0, 0, f"No FVG interaction ({len(zones)} gaps)")


@register("smc", "SMC Premium/Discount", "SMC پریمیوم/دیسکانت", "smc",
          dict(SWING, block_wrong_zone=B(False, "Block LONG in premium and SHORT in discount"),
               liquidity_tolerance_atr=F(0.15, 0.01, 2, "Equal highs/lows tolerance (ATR)")))
def f_smc(ctx, p):
    need(ctx, 40)
    a = need_atr(ctx)
    s = ctx.structure(p["swing_left"], p["swing_right"])
    pdz = smc.premium_discount(s, ctx.last.close)
    if pdz is None:
        raise NoData("no dealing range yet")
    pools = smc.liquidity_pools(s.swings, p["liquidity_tolerance_atr"] * a)
    idm = smc.inducement(s)
    blocks = []
    if p["block_wrong_zone"]:
        blocks = ["LONG"] if pdz["zone"] == "premium" else ["SHORT"]
    m = dict(zone=pdz["zone"], position=pdz["position"], pools=len(pools), inducement=idm["level"] if idm else None)
    if pdz["zone"] == "discount" and s.trend == "bull":
        return R(1, 1 - pdz["position"], f"Bull trend, price in discount ({pdz['position']:.0%})", blocks, **m)
    if pdz["zone"] == "premium" and s.trend == "bear":
        return R(-1, pdz["position"], f"Bear trend, price in premium ({pdz['position']:.0%})", blocks, **m)
    return R(0, 0, f"Price in {pdz['zone']} ({pdz['position']:.0%}), trend {s.trend}", blocks, **m)


# ===================================================== price action (C)
@register("price_action", "Price Action", "پرایس اکشن", "price_action",
          {"body_ratio": F(0.6, 0.3, 1), "range_atr": F(1.2, 0.5, 5)})
def f_pa(ctx, p):
    need(ctx, 20)
    a = need_atr(ctx)
    prev, c = ctx.candles[-2], ctx.candles[-1]
    pat = pa.reversal_pattern(prev, c)
    sc = pa.strong_candle(c, a, p["body_ratio"], p["range_atr"])
    if pat:
        d = 1 if pat[0] == "bull" else -1
        return R(d, 0.8 + (0.2 if sc == pat[0] else 0), pat[1].replace("_", " "), pattern=pat[1], strong=sc)
    if sc:
        return R(1 if sc == "bull" else -1, 0.7, f"Strong {sc} candle", strong=sc)
    return R(0, 0, "No actionable candle")


@register("support_resistance", "Support / Resistance", "حمایت و مقاومت", "price_action",
          dict(SWING, tolerance_atr=F(0.3, 0.05, 3), min_touches=I(2, 1, 10),
               min_room_atr=F(0.75, 0, 10, "Block if the opposing level is closer than this (ATR)")))
def f_sr(ctx, p):
    need(ctx, 50)
    a = need_atr(ctx)
    s = ctx.structure(p["swing_left"], p["swing_right"])
    levels = pa.sr_levels(s.swings, p["tolerance_atr"] * a, p["min_touches"])
    if not levels:
        return R(0, 0, "No S/R levels with enough touches")
    c = ctx.last.close
    above = [lv["level"] for lv in levels if lv["level"] > c]
    below = [lv["level"] for lv in levels if lv["level"] < c]
    blocks = []
    room_up = (min(above) - c) / a if above else None
    room_dn = (c - max(below)) / a if below else None
    if p["min_room_atr"]:
        if room_up is not None and room_up < p["min_room_atr"]:
            blocks.append("LONG")
        if room_dn is not None and room_dn < p["min_room_atr"]:
            blocks.append("SHORT")
    it = pa.level_interaction(ctx.candles, levels, p["tolerance_atr"] * a)
    m = dict(levels=len(levels), room_up_atr=room_up, room_down_atr=room_dn)
    note = ""
    if "LONG" in blocks:
        note += f"; resistance only {room_up:.2f} ATR above (< {p['min_room_atr']}) - LONG blocked"
    if "SHORT" in blocks:
        note += f"; support only {room_dn:.2f} ATR below (< {p['min_room_atr']}) - SHORT blocked"
    if it:
        d = 1 if it["direction"] == "bull" else -1
        return R(d, min(1.0, 0.6 + 0.1 * it["touches"]), f"{it['type'].replace('_', ' ')} @ {it['level']:g}" + note, blocks, **m)
    return R(0, 0, "No level interaction" + note, blocks, **m)


# ================================================ quantitative / math (D)
@register("mathematical", "Quant / Mathematical", "فیلتر ریاضی و کمی", "quant",
          {"er_period": I(20, 5, 200, "Efficiency ratio period"), "min_er": F(0.10, 0, 1, "Block when market is less efficient"),
           "momentum_period": I(10, 2, 100), "z_threshold": F(0.8, 0, 5, "Momentum z-score to vote"),
           "hurst_min": F(0.0, 0, 1, "Block when Hurst is below this (0 = off)")}, default_weight=1.0)
def f_math(ctx, p):
    need(ctx, max(130, p["er_period"] + 2))
    er = qt.efficiency_ratio(ctx.closes, p["er_period"])
    mz = qt.momentum_z(ctx.closes, p["momentum_period"])
    if er is None or mz is None:
        raise NoData("insufficient history")
    hurst = qt.hurst_rs(ctx.closes[-257:])
    s = ctx.structure()
    m = dict(efficiency_ratio=er, momentum_z=mz, hurst=hurst, displacement_z=qt.displacement_z(ctx.candles),
             range_expansion=qt.range_expansion(ctx.candles), geometry=(qt.pivot_geometry(s.swings) or {}).get("shape"),
             skew=(qt.return_distribution(ctx.closes) or {}).get("skew"))
    blocks = []
    if er < p["min_er"]:
        blocks = ["LONG", "SHORT"]
    if p["hurst_min"] and hurst is not None and hurst < p["hurst_min"]:
        blocks = ["LONG", "SHORT"]
    if abs(mz) >= p["z_threshold"]:
        d = 1 if mz > 0 else -1
        return R(d, min(1.0, abs(mz) / (2 * max(p["z_threshold"], 0.1))) * (0.5 + er / 2), f"Momentum z={mz:.2f}, ER={er:.2f}", blocks, **m)
    return R(0, 0, f"Weak momentum z={mz:.2f}, ER={er:.2f}", blocks, **m)


@register("volatility", "Volatility Regime", "رژیم نوسان", "quant",
          {"atr_period": I(14, 2, 100), "lookback": I(200, 50, 1000),
           "min_percentile": F(0.10, 0, 1, "Block in dead markets"), "max_percentile": F(0.97, 0, 1, "Block in chaotic markets")},
          directional=False)
def f_vol(ctx, p):
    need(ctx, p["atr_period"] + 40)
    reg = qt.volatility_regime(ctx.atr_series(p["atr_period"]), p["lookback"])
    if reg is None:
        raise NoData("not enough ATR history")
    blocks = ["LONG", "SHORT"] if not (p["min_percentile"] <= reg["percentile"] <= p["max_percentile"]) else []
    return R(0, 0, f"ATR percentile {reg['percentile']:.0%} ({reg['regime']})" + (" - trading blocked" if blocks else ""), blocks, **reg)


# ===================================================== higher timeframe
HTF_MAP = {"1m": "5m", "5m": "15m", "15m": "1h", "30m": "2h", "1h": "4h", "2h": "8h", "4h": "1d", "8h": "1d", "12h": "1d", "1d": "1w"}


@register("htf", "Higher Timeframe Confirmation", "تأیید تایم‌فریم بالاتر", "structure",
          {"timeframe": {"type": "choice", "default": "auto", "choices": ["auto", "5m", "15m", "1h", "2h", "4h", "8h", "1d", "1w"]},
           "ema_period": I(50, 5, 300), "block_counter_trend": B(True, "Block trades against the HTF trend")}, default_weight=1.5)
def f_htf(ctx, p):
    htf = HTF_MAP.get(ctx.timeframe) if p["timeframe"] == "auto" else p["timeframe"]
    if not htf or tf_ms(htf) <= tf_ms(ctx.timeframe):
        raise ValueError(f"HTF {htf} must be higher than {ctx.timeframe}")
    ctx.require("htf")
    raw = ctx.htf_candles.get(htf)
    if not raw:
        raise NoData(f"no {htf} candles")
    # only HTF candles fully closed at the evaluation time (no look-ahead)
    cs = [c for c in raw if c.ts + tf_ms(htf) <= ctx.bar_close_ms]
    if len(cs) < p["ema_period"] + 5:
        raise NoData(f"need {p['ema_period'] + 5} closed {htf} candles, have {len(cs)}")
    from ..analysis.structure import analyze
    closes = [c.close for c in cs]
    e = ind.ema(closes, p["ema_period"])
    e0, e3 = e[-1], e[-4]
    trend = analyze(cs).trend
    up = closes[-1] > e0 and e0 > e3
    dn = closes[-1] < e0 and e0 < e3
    m = dict(htf=htf, ema=e0, structure=trend)
    if up and trend != "bear":
        return R(1, 1.0 if trend == "bull" else 0.6, f"{htf} uptrend (EMA{p['ema_period']} rising, {trend})", ["SHORT"] if p["block_counter_trend"] else [], **m)
    if dn and trend != "bull":
        return R(-1, 1.0 if trend == "bear" else 0.6, f"{htf} downtrend (EMA{p['ema_period']} falling, {trend})", ["LONG"] if p["block_counter_trend"] else [], **m)
    return R(0, 0, f"{htf} undecided ({trend})", **m)


# ====================================================== order flow (F)
def _trades(ctx: MarketContext) -> list[dict]:
    if ctx.mode == "backtest":
        raise NoData("historical trade tape is not available from KuCoin public REST")
    ctx.require("trades")
    if not ctx.trades:
        raise NoData("no recent trades")
    return ctx.trades


@register("volume_delta", "Volume Delta (taker flow)", "دلتای حجم", "orderflow",
          {"threshold": F(0.15, 0.01, 1, "|buy-sell|/total needed to vote")}, default_weight=0.75)
def f_delta(ctx, p):
    tr = _trades(ctx)
    buy = sum(float(t["size"]) for t in tr if t.get("side") == "buy")
    sell = sum(float(t["size"]) for t in tr if t.get("side") == "sell")
    tot = buy + sell
    if tot <= 0:
        raise NoData("zero traded size")
    ratio = (buy - sell) / tot
    m = dict(buy=buy, sell=sell, delta_ratio=ratio, trades=len(tr))
    if abs(ratio) >= p["threshold"]:
        return R(1 if ratio > 0 else -1, min(1.0, abs(ratio) / (2 * p["threshold"])), f"Taker delta {ratio:+.0%} over last {len(tr)} trades", **m)
    return R(0, 0, f"Balanced taker flow {ratio:+.0%}", **m)


@register("cvd", "Cumulative Volume Delta", "CVD", "orderflow",
          {"min_trades": I(30, 5, 1000), "divergence_block": B(True, "Block when CVD diverges from price")}, default_weight=0.75)
def f_cvd(ctx, p):
    tr = sorted(_trades(ctx), key=lambda t: int(t.get("ts", 0)))
    if len(tr) < p["min_trades"]:
        raise NoData(f"need {p['min_trades']} trades, have {len(tr)}")
    cvd, series = 0.0, []
    for t in tr:
        cvd += float(t["size"]) * (1 if t.get("side") == "buy" else -1)
        series.append((cvd, float(t["price"])))
    half = len(series) // 2
    d_cvd = series[-1][0] - series[half][0]
    d_px = series[-1][1] - series[half][1]
    m = dict(cvd=cvd, cvd_change=d_cvd, price_change=d_px, trades=len(tr))
    blocks = []
    if p["divergence_block"] and d_px * d_cvd < 0:
        blocks = ["LONG"] if d_px > 0 else ["SHORT"]
    if d_cvd > 0:
        return R(1, 0.7, "CVD rising", blocks, **m)
    if d_cvd < 0:
        return R(-1, 0.7, "CVD falling", blocks, **m)
    return R(0, 0, "CVD flat", blocks, **m)


@register("open_interest", "Open Interest", "اوپن اینترست", "orderflow",
          {"lookback_minutes": I(240, 5, 10080), "min_change_pct": F(0.5, 0, 50)}, default_weight=0.75)
def f_oi(ctx, p):
    if ctx.mode == "backtest":
        raise NoData("KuCoin public REST has no open-interest history")
    ctx.require("open_interest")
    s = ctx.oi_series or []
    if len(s) < 2:
        raise NoData("collecting OI snapshots (need >= 2)")
    end_ts = s[-1][0]
    base = [x for x in s if x[0] <= end_ts - p["lookback_minutes"] * 60_000]
    if not base:
        span = (end_ts - s[0][0]) / 60_000
        raise NoData(f"OI history spans {span:.0f} min, need {p['lookback_minutes']}")
    b = base[-1]
    if not b[1]:
        raise NoData("zero OI baseline")
    oi_chg = (s[-1][1] - b[1]) / b[1] * 100
    px_chg = ctx.last.close - ctx.closes[-2] if len(ctx.closes) > 1 else 0
    if b[2]:
        px_chg = ctx.last.close - float(b[2])
    m = dict(oi_change_pct=oi_chg, price_change=px_chg)
    if oi_chg >= p["min_change_pct"]:
        d = 1 if px_chg > 0 else -1
        return R(d, min(1.0, oi_chg / (4 * max(p["min_change_pct"], 0.1))), f"OI +{oi_chg:.2f}% with price {'up' if d > 0 else 'down'} (new positions)", **m)
    return R(0, 0, f"OI change {oi_chg:+.2f}% (no conviction)", **m)


@register("funding_rate", "Funding Rate", "نرخ فاندینگ", "orderflow",
          {"extreme": F(0.0005, 0.00001, 0.01, "Absolute funding considered crowded (0.0005 = 0.05%)")}, default_weight=0.5)
def f_funding(ctx, p):
    ctx.require("funding")
    fr = ctx.funding_rate
    if fr is None:
        raise NoData("funding rate unavailable")
    if fr >= p["extreme"]:
        return R(-1, 0.6, f"Funding {fr:.4%} crowded longs", ["LONG"], funding=fr)
    if fr <= -p["extreme"]:
        return R(1, 0.6, f"Funding {fr:.4%} crowded shorts", ["SHORT"], funding=fr)
    return R(0, 0, f"Funding {fr:.4%} neutral", funding=fr)
