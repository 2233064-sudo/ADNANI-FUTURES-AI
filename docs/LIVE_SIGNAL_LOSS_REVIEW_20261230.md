# Live signal loss review — 2026-12-30

## Data source and scope

Read-only review of the D1 database `adnani-kucoin-staging` attached to the Worker `adnani-kucoin-staging`. This is the active Worker database visible in the repository's `cloudflare/wrangler.toml`; it is not the isolated research database. No rows were changed.

## Recorded forward-signal outcomes

- 38 signal records: 37 closed with a realized R result and 1 still open.
- Closed: 15 winners, 22 losers; win rate 40.5%.
- Gross wins: +24.93R; gross losses: -22.42R; net: +2.51R; profit factor approximately 1.11.
- The 21 stop-loss exits contributed -22.42R. Positive outcomes came from 9 TP1/TP2, 3 TP1/BE, 1 TP1/expired and 2 positive expiries.
- Earlier mode: 26 closed, 9 wins / 17 losses, -1.59R net.
- Current MTF scalp5 mode, activated 2026-12-27 21:52 UTC: 11 closed, 6 wins / 5 losses, 54.5% win rate, +4.09R net, PF approximately 1.75. This is a small sample and is not statistically conclusive.

## Current MTF design gaps observed in source

The active mode is `scalp5`: 4h trend to 5m entry. The 20 legacy filters are disabled while MTF mode is active, and the MTF signal rows store an empty legacy-filter list. Therefore editing legacy EMA/RSI/MACD/SMC filter settings would not affect current MTF signals.

The current MTF strategy requires:
- 4h EMA20/EMA50 alignment and 4h market-structure direction;
- a 5m close beyond the prior five-candle range;
- either a recent structure event or a strong/reversal candle;
- a structural stop between 0.5 and 3.5 entry-timeframe ATR;
- net RR of at least 1.5 after estimated fees and slippage.

The strategy does not currently require relative-volume expansion, cap the distance from the breakout level, or check where the candle closes within its range. The MTF score is a constant 70, so it does not rank setup quality.

## Experimental branch change

This branch adds four fail-closed MTF quality gates:
- 4h EMA separation at least 0.12 of 4h ATR;
- entry-candle relative volume at least 1.05 versus the prior 20 closed candles;
- breakout extension no more than 0.80 of 5m ATR;
- close location in the directional end of the candle (top 38% for LONG, bottom 38% for SHORT).

These are conservative research thresholds, not proven optimal parameters. They have not been evaluated against a full historical MTF candle replay. They must not be merged or deployed until tests pass and a same-data walk-forward comparison demonstrates better net R, PF and drawdown without collapsing the trade sample.

## Deployment status

No production Worker, D1 settings, Telegram bot, risk limit, order setting, or active signal was changed. The changes exist only on `research/reduce-losses-20261230`.
