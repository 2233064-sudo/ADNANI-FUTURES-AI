# Lines + Bars Pattern strategy

This module is isolated from the legacy filter engine. It does not place exchange orders.

## Telegram commands (admin only)

- `/pattern` — view current mode and activation confirmation.
- `/pattern set timeframe 1m` — change the strategy timeframe.
- `/pattern set minSimilarity 0.85` — change a strategy threshold.
- `/pattern backtest start` — queue a resumable walk-forward paper backtest for the configured symbol list.
- `/pattern backtest status` — view per-symbol win rate, profit factor, maximum drawdown and trade count.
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
| Minimum qualified matches | 20 |
| Minimum Pearson similarity | 0.80 |
| Dominant scenario | 60% |
| Projection horizon | 200 |
| Confirmed pivot left/right | 5 / 5 |
| Line lookback | 300 |
| Minimum horizontal touches | 2 |
| Level tolerance | 0.25 ATR(14) |
| Break distance | 0.10 ATR |
| Stop buffer | 0.10 ATR |
| Minimum net RR | 2.5 |
| Minimum signal score | 70 |
| Score weights | 40 / 25 / 15 / 20 |
| Path invalidation | 10 bars, correlation below 0.30 |
| Symbol refresh batch | 2 symbols per cron tick (maximum 8) |
| KuCoin public request spacing | 300ms minimum between serialized requests |
| Maximum signal age | 15 bars |
| Maximum entry drift | 0.25 ATR |
| Backtest sample | 5000 bars, 4 folds, every 10th bar |
| Backtest CPU budget | 3 decisions per cron tick (resumable) |

All values above are stored in the strategy config in `line_pattern_strategy.js` and can be overridden persistently with `/pattern set KEY VALUE`. The current strategy config is also stored in D1.

## Data and execution safety

- Only closed candles enter live analysis.
- Each symbol's 3000-bar cache is bootstrapped one symbol per cron tick. Partial downloads are persisted and incrementally refreshed instead of being downloaded from scratch on every retry.
- Pattern analysis is cached per symbol and recalculated only when its latest closed candle or strategy configuration changes. Refresh batches are bounded to two symbols per cron invocation, and warm refresh is skipped in the same invocation as a large bootstrap to preserve the Worker request budget.
- A best-of-market signal is withheld until every configured symbol has a complete, gap-free history and a current analysis.
- A cache with missing bars or a gap is never filled with synthetic candles. That symbol stays excluded from signal ranking until its rolling history becomes complete and gap-free; incomplete symbols do not block other ready symbols.
- Historical match continuations must finish before the current query window.
- The 20 selected pattern windows are greedily selected by descending correlation and cannot overlap.
- Backtest entries are simulated at the next candle open; a gap through SL or TP before entry cancels the setup.
- Backtest outcomes include fees, slippage and historical funding.
- The backtest job downloads each symbol's dataset once, persists it in D1, and resumes a bounded number of walk-forward decisions per cron tick. This avoids a long CPU-heavy run in a single Worker invocation.
- Backtest history downloads are deferred without counting as failures when the current invocation has insufficient KuCoin request budget. Candle pages and 30-day funding-history windows are both counted; configurations that cannot fit the safe per-run budget are rejected before a job starts. At least 12 of the Worker Free-plan subrequests remain reserved for other scheduled work.
- The engine remains Paper / research-only. No real-order adapter or live-trading switch is added by this change.

## Important operational note

The strategy should remain a draft until the complete Cloudflare build, Node tests, D1 toggle/restore/reload test, and a live-data Paper forward test pass. The existing CI workflow on the base feature branch was already reporting failed jobs; the GitHub connector did not expose usable job logs for diagnosis.
