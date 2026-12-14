# Architecture

> Production runs the JavaScript port in `cloudflare/` on Cloudflare Workers (see [CLOUDFLARE.md](CLOUDFLARE.md)). The Python package below is the reference implementation the port is verified against; it is no longer deployed on a phone.

```
KuCoin Futures public REST ──> exchange/kucoin.py (rate limit 4 req/s, retry+backoff, TTL cache, validation, closed candles only)
        │
        ▼
marketdata.py ──> SQLite (instance/adnani_futures.db, WAL)  <── settings_store.py (settings, filter_settings, settings_audit)
        │                                                     ▲
        ▼                                                     │
engine/context.py (MarketContext) ─> filters/library.py (20 filters) ─> engine/signal_engine.py (decide)
        │                                                     │
        ▼                                                     ▼
risk.py (levels, costs, sizing ≤1%, portfolio gate)      engine/confidence.py (empirical only)
        │
        ▼
engine/service.py (dedup, conflict, cooldown, immutable signal rows, tracking) ─> formatting.py
        │
        ├── scanner.py (loop on candle close, heartbeat, scan_log)
        ├── telegram/bot.py (long polling, roles, FA/EN)
        └── dashboard/app.py (Flask, 127.0.0.1, 15 pages)
backtest/ (sim.py shared exit model, engine.py backtest/optimise/walk-forward, metrics.py, runner.py)
```

## Decision pipeline
1. Only closed candles are used (`closed_only`, bar end ≤ server time). Minimum 60 bars.
2. Each enabled filter returns OK/NO_DATA/ERROR. NO_DATA/ERROR never count as votes; they are shown with the reason.
3. NO TRADE if: fewer than `min_active_directional` valid directional filters; any filter blocks the direction; a `required` filter disagrees; agreeing filters < `min_agree`; opposing > `max_opposing`; setup score < `min_score`; structural stop wider than `sl_max_atr`·ATR; net RR after fees/slippage < `min_net_rr`.
4. Levels: entry = close of signal bar; SL = beyond the recent swing (`sl_lookback`) plus ATR buffer; TP1/TP2 = `rr_tp1`/`rr_tp2` × risk.
5. Service layer: duplicate (same symbol/tf/bar), conflict (opposite open signal), cooldown, max concurrent, daily loss, drawdown and pause checks; position size so that loss at SL incl. costs ≤ risk_pct (≤1%) of hypothetical equity.
6. Signal rows are immutable (SQLite trigger); only status/outcome columns can change. A correction would be a new signal ID.

## Exit model (backtest = forward tracking)
50 % closed at TP1 and the stop moved to break-even; remainder at TP2. If one bar touches both stop and target, the stop is assumed first (conservative). Unfilled signals expire after `expiry_bars` and close at market. Fees + slippage on every fill; funding charged every 8 h from real historical funding rates.

## Walk-forward
The period is split into folds. For each fold a small parameter grid is optimised on the in-sample part only and evaluated on the following out-of-sample part. Reported: IS vs OOS metrics per fold, aggregated OOS, and overfitting flags (OOS expectancy much lower than IS, or OOS negative while IS positive, or too few trades).

## Data tables
`candles`, `funding_rates`, `oi_snapshots`, `signals`, `scan_log`, `backtest_runs`, `settings`, `filter_settings`, `settings_audit`, `telegram_users`, `system_logs`, `heartbeats`, `schema_migrations`. Migrations in `adnani/migrations/*.sql`; a backup is written automatically before any pending migration.
