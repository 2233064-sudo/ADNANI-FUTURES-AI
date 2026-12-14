-- ADNANI Futures AI engine tables (prefix af_). Additive only: existing tables are never altered or dropped.
CREATE TABLE IF NOT EXISTS af_settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_by TEXT);
CREATE TABLE IF NOT EXISTS af_filter_settings (
  filter_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, params TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_by TEXT);
CREATE TABLE IF NOT EXISTS af_settings_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, target TEXT NOT NULL, old_value TEXT, new_value TEXT,
  actor TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS af_signals (
  id TEXT PRIMARY KEY, symbol TEXT NOT NULL, timeframe TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('LONG','SHORT')),
  entry REAL NOT NULL, stop_loss REAL NOT NULL, tp1 REAL NOT NULL, tp2 REAL, rr REAL NOT NULL, setup_score REAL NOT NULL,
  quality TEXT NOT NULL, confidence TEXT, reasons TEXT, filters TEXT, risk TEXT, bar_time INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE', status_updated_at TEXT, closed_at TEXT, exit_price REAL, result_r REAL,
  last_tracked_bar INTEGER, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (symbol, timeframe, bar_time));
CREATE INDEX IF NOT EXISTS af_signals_status ON af_signals(status);
CREATE INDEX IF NOT EXISTS af_signals_pair ON af_signals(symbol, timeframe, bar_time);
-- Published levels can never change silently.
CREATE TRIGGER IF NOT EXISTS af_signals_immutable BEFORE UPDATE OF id, symbol, timeframe, direction, entry, stop_loss, tp1, tp2, rr, bar_time, setup_score, quality ON af_signals
BEGIN SELECT RAISE(ABORT, 'published signal levels are immutable'); END;
CREATE TRIGGER IF NOT EXISTS af_signals_nodelete BEFORE DELETE ON af_signals
BEGIN SELECT RAISE(ABORT, 'signals are append-only'); END;
CREATE TABLE IF NOT EXISTS af_signal_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, signal_id TEXT NOT NULL, event TEXT NOT NULL, details TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS af_scan_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT NOT NULL, timeframe TEXT NOT NULL, bar_time INTEGER NOT NULL,
  decision TEXT NOT NULL, score REAL, details TEXT, elapsed_ms REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE INDEX IF NOT EXISTS af_scan_log_pair ON af_scan_log(symbol, timeframe, id);
CREATE TABLE IF NOT EXISTS af_pair_state (
  symbol TEXT NOT NULL, timeframe TEXT NOT NULL, last_bar INTEGER, last_eval_at TEXT, last_decision TEXT, last_error TEXT,
  PRIMARY KEY (symbol, timeframe));
CREATE TABLE IF NOT EXISTS af_oi_snapshots (
  symbol TEXT NOT NULL, ts INTEGER NOT NULL, open_interest REAL NOT NULL, mark_price REAL, PRIMARY KEY (symbol, ts));
CREATE TABLE IF NOT EXISTS af_backtest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('backtest','walkforward')), symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL, start_ms INTEGER, end_ms INTEGER, bars INTEGER, settings TEXT, metrics TEXT NOT NULL,
  trades TEXT NOT NULL, extra TEXT, engine TEXT NOT NULL, data_sha256 TEXT, created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS af_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, level TEXT NOT NULL, source TEXT NOT NULL, message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS af_kv (
  key TEXT PRIMARY KEY, value TEXT, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS af_sessions (
  token_hash TEXT PRIMARY KEY, telegram_user_id TEXT NOT NULL, csrf TEXT NOT NULL, kind TEXT NOT NULL,
  expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS af_rate (
  key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL);
