# Filters / فیلترها

Every filter is independent, registered in `adnani/filters/library.py`, and stored in table `filter_settings` (enabled, params JSON, version). A filter returns one of `OK` (vote LONG/SHORT/NEUTRAL with strength 0–1 and a reason), `NO_DATA` (insufficient/unavailable data – never counted as a vote), or `ERROR` (fetch/compute failure – recorded, never counted). A disabled filter is skipped completely.

Common parameters for every filter: `weight` (default 1.0, contribution to setup score) and `required` (if true, the filter must agree with the trade direction, otherwise NO TRADE; for gates: gate must pass).

Setup score = 100·|Σ wᵢ·voteᵢ·strengthᵢ| / Σ wᵢ over valid directional filters. It is a measure of agreement, **not** a probability of success.

| ID | نام | Layer | Type | Default | Parameters (defaults) | Logic |
|---|---|---|---|---|---|---|
| `ema` | روند EMA | indicator | directional | on | fast=21, slow=50, trend=200 | Fast/slow EMA alignment and price location. |
| `rsi` | مومنتوم RSI | indicator | directional | on | period=14, bull_level=55, bear_level=45, overbought=75, oversold=25 | RSI in [bull_level, overbought) → LONG, in (oversold, bear_level] → SHORT; RSI ≥ overbought blocks LONG, ≤ oversold blocks SHORT. |
| `macd` | MACD | indicator | directional | on | fast=12, slow=26, signal=9 | MACD vs signal line and histogram slope. |
| `stochastic` | استوکاستیک | indicator | directional | on | k_period=14, d_period=3, smooth=3, upper=80, lower=20, weight=0.5 | %K/%D cross and position vs upper/lower bands. |
| `volume` | حجم نسبی | indicator | directional | on | period=20, threshold=1.3, min_rvol=0.4, weight=0.75 | RVOL = last volume / mean of previous `period` bars. RVOL < min_rvol blocks both directions; RVOL ≥ threshold votes in the candle's direction. |
| `market_structure` | ساختار بازار | structure | directional | on | swing_left=3, swing_right=3, weight=1.5 | HH/HL vs LH/LL trend from confirmed swings |
| `bos_choch` | شکست ساختار BOS/CHoCH | structure | directional | on | swing_left=3, swing_right=3, max_age=12, weight=1.25 | Latest Break of Structure / Change of Character within max_age bars, on confirmed swings only. |
| `liquidity_sweep` | جاروی نقدینگی | structure | directional | on | swing_left=3, swing_right=3, lookback=3 | Wick beyond a prior swing high/low with close back inside within lookback bars (stop hunt). |
| `order_block` | اردر بلاک | smc | directional | on | swing_left=3, swing_right=3, ob_lookback=10 | Price retesting last opposite candle before a displacement leg (bullish/bearish OB), unmitigated. |
| `fvg` | شکاف ارزش منصفانه FVG | smc | directional | on | min_size_atr=0.2, lookback=40 | Unfilled 3-candle fair value gaps ≥ min_size_atr·ATR; price inside/near the gap. |
| `smc` | SMC پریمیوم/دیسکانت | smc | directional | on | swing_left=3, swing_right=3, block_wrong_zone=False, liquidity_tolerance_atr=0.15 | Premium/discount of current dealing range + equal highs/lows liquidity pools; block_wrong_zone forbids longs in premium/shorts in discount. |
| `price_action` | پرایس اکشن | price_action | directional | on | body_ratio=0.6, range_atr=1.2 | Engulfing / pin bar / displacement candle classification using body_ratio and range_atr. |
| `support_resistance` | حمایت و مقاومت | price_action | directional | on | swing_left=3, swing_right=3, tolerance_atr=0.3, min_touches=2, min_room_atr=0.75 | Clustered swing levels (≥min_touches); blocks a trade if the next opposing level is closer than min_room_atr·ATR. |
| `mathematical` | فیلتر ریاضی و کمی | quant | directional | on | er_period=20, min_er=0.1, momentum_period=10, z_threshold=0.8, hurst_min=0.0, weight=1.0 | Kaufman efficiency ratio, momentum z-score, optional Hurst minimum; low efficiency (chop) → no vote. |
| `volatility` | رژیم نوسان | quant | gate | on | atr_period=14, lookback=200, min_percentile=0.1, max_percentile=0.97 | Gate: ATR percentile over lookback must be between min/max percentile. |
| `htf` | تأیید تایم‌فریم بالاتر | structure | directional | on | timeframe=auto, ema_period=50, block_counter_trend=True, weight=1.5 | Higher timeframe (1h→4h, 4h→1d, auto) EMA trend using only HTF candles closed before the LTF bar (no look-ahead); can block counter-trend trades. |
| `volume_delta` | دلتای حجم | orderflow | directional | on | threshold=0.15, weight=0.75 | Buy minus sell volume from KuCoin recent public trades (live only; NO_DATA in backtest). |
| `cvd` | CVD | orderflow | directional | on | min_trades=30, divergence_block=True, weight=0.75 | Cumulative volume delta trend and price/CVD divergence (live only). |
| `open_interest` | اوپن اینترست | orderflow | directional | on | lookback_minutes=240, min_change_pct=0.5, weight=0.75 | OI change ≥ min_change_pct over lookback_minutes (snapshots collected by the live scanner) votes with price direction. NO_DATA until enough snapshots exist and always in backtest. |
| `funding_rate` | نرخ فاندینگ | orderflow | directional | on | extreme=0.0005, weight=0.5 | Funding ≥ extreme → votes SHORT and blocks LONG (crowded longs); ≤ −extreme → votes LONG and blocks SHORT. |

## Not implemented
- Liquidation data: KuCoin offers no reliable public liquidation feed; no unofficial source is used, so there is no liquidation filter.
- Order-flow filters cannot be backtested honestly (no public historical trade tape); they return NO_DATA in backtests.

## Management
Dashboard → Filter Management, Telegram `/enable /disable /set /reset /filter`, or CLI `python -m adnani filters ...`. Every change is validated against the schema (type, min, max, choices), versioned (stale edits are rejected) and written to `settings_audit`.
