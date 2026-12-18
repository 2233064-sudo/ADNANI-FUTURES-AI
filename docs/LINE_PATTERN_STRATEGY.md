# Lines + Bars Pattern strategy

This module is isolated from the legacy filter engine. It does not place exchange orders.

## Telegram commands (admin only)

- `/pattern` — view current mode and activation confirmation.
- `/pattern set timeframe 1m` — change the strategy timeframe.
- `/pattern set minSimilarity 0.85` — change a strategy threshold.
- `/pattern backtest start` — queue a resumable walk-forward paper backtest for the configured symbol list.
- `/pattern backtest status` — view per-symbol win rate, profit factor, maximum drawdown and trade count.
- `/pattern backtest history` — review the latest 12 completed runs with the config snapshot, per-symbol metrics, skipped symbols and explicit research-only assumptions.
- Button `🎯 استراتژی الگو` — show and confirm activation.
- Button `↩️ بازگشت به حالت قبل` — confirm exact filter restoration.

Activation snapshots each filter's enabled state and parameters into D1, disables the legacy signal filters, and persists the independent mode flag. Risk, position sizing, leverage, concurrency limits, active-position tracking and expiry gates remain in the existing signal lifecycle. Restore reloads the exact saved filter snapshot.

## Default parameters

| Setting | Default |
|---|---:|
| Timeframe | 1m |
| Closed history bars | 3000 |
| Pattern window | 60 |
| Maximum non-overlapping matches | 20 |
| Minimum qualified matches | 10 of up to 20 selected matches |
| Minimum Pearson similarity | 0.65 (0.80 is an optional strict research baseline) |
| Dominant scenario | 60% |
| Projection horizon | 200 |
| Confirmed pivot left/right | 5 / 5 |
| Line lookback | 300 |
| Minimum horizontal touches | 2 |
| Level tolerance | 0.25 ATR(14) |
| Break distance | 0.10 ATR |
| Stop buffer | 0.10 ATR |
| Break-retest lookback | 5 closed bars for the retest; break must precede it within 5 bars |
| Minimum net RR | 2.5 (video example is about 1.71; lower values require OOS validation) |
| Minimum signal score | 70 |
| Score weights | 40 / 25 / 15 / 20 |
| Path invalidation | 10 bars, correlation below 0.30 |
| Live refresh and analysis budget | 2 symbols per cron tick by default (maximum 4) |
| KuCoin public request spacing | 300ms minimum between serialized requests |
| Maximum signal age | 15 bars |
| Maximum entry drift | 0.25 ATR |
| Backtest sample | 5000 bars, 4 folds, every 10th bar |
| Backtest CPU budget | 3 decisions per cron tick by default (resumable; configurable up to 10 after isolated timing validation) |

All values above are stored in the strategy config in `line_pattern_strategy.js` and can be overridden persistently with `/pattern set KEY VALUE`. The current strategy config is also stored in D1.

## Data and execution safety

- Only closed candles enter live analysis.
- Each symbol's history cache is bootstrapped in bounded batches (up to 4 symbols per cron tick, 3 pages per symbol) and then incrementally refreshed.
- Pattern analysis is cached per symbol and recalculated only when its latest closed candle or strategy configuration changes. Live refresh and analysis are bounded to 2 symbols per cron tick by default to avoid long-running Worker invocations.
- A best-of-market signal is withheld until at least 3 configured symbols have complete, gap-free history and a current analysis; symbols with gaps or stale analysis are excluded.
- A cache with missing bars or a gap is rejected rather than filled with synthetic candles.
- Historical match continuations must finish before the current query window.
- Similarity is currently calculated from normalized log-close shape; OHLC candles are used for the chart and line/setup logic, but wick/body similarity is not yet part of the match score.
- Setup A accepts a trendline wick touch/rejection within the last `retestLookbackBars` closed candles, then requires the latest closed candle to close in the trade direction. This removes the old one-candle-only touch restriction without removing confirmation.
- Setup B accepts a break followed by a retest within the configured lookback, then requires the latest closed candle to confirm direction. The stop uses the reaction extreme from the retest through confirmation.
- The 20 selected pattern windows are greedily selected by descending correlation and cannot overlap.
- Backtest entries are simulated at the next candle open; a gap through SL or TP before entry cancels the setup.
- Backtest outcomes include fees, slippage and historical funding.
- The backtest job downloads each symbol's dataset once, persists it in D1, and resumes a bounded number of walk-forward decisions per cron tick. This avoids a long CPU-heavy run in a single Worker invocation.
- Backtest history downloads are deferred without counting as failures when the current invocation has insufficient KuCoin request budget. Candle pages and 30-day funding-history windows are both counted; configurations that cannot fit the safe per-run budget are rejected before a job starts. At least 12 of the Worker Free-plan subrequests remain reserved for other scheduled work.
- The engine remains Paper / research-only. No real-order adapter or live-trading switch is added by this change.

## Important operational note

The strategy remains research-only until the complete Cloudflare build, Node tests, D1 toggle/restore/reload tests, multi-fold out-of-sample backtest, and live-data Paper forward test pass. The isolated research Worker uses a separate D1 database and has no Telegram bot token or webhook secret. Keep this branch's deployment target on `wrangler.research-staging.toml`; do not deploy it with the active `wrangler.toml` configuration.
