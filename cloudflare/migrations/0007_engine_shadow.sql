-- 0007: multi-engine shadow competition + reason for settings changes. Additive only: two new tables and one new
-- nullable column; nothing existing is altered or deleted.
-- Rollback: migrations/rollback/0007_down.sql (drops only these two tables).

-- One row per engine per evaluated closed candle. Hypothetical only: never issued, never delivered, no portfolio
-- gates, so every engine is measured on exactly the same candles. Levels are frozen at insert time.
CREATE TABLE IF NOT EXISTS af_engine_shadow (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engine TEXT NOT NULL,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  bar_time INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('LONG','SHORT','NO_TRADE')),
  score REAL,
  regime TEXT,
  reason TEXT,
  entry REAL, stop_loss REAL, tp1 REAL, tp2 REAL,
  expiry_bars INTEGER,
  status TEXT NOT NULL DEFAULT 'NONE',      -- NONE (no trade) / OPEN / SL / TP1_BE / TP1_TP2 / TP2 / EXPIRED / TP1_EXPIRED / UNRESOLVED
  result_r REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  UNIQUE (engine, symbol, timeframe, bar_time)
);
CREATE INDEX IF NOT EXISTS af_engine_shadow_open ON af_engine_shadow(symbol, timeframe, status, bar_time);
CREATE INDEX IF NOT EXISTS af_engine_shadow_engine ON af_engine_shadow(engine, status);

-- Levels of a shadow trade can never change after insert (audit).
CREATE TRIGGER IF NOT EXISTS af_engine_shadow_frozen
BEFORE UPDATE OF entry, stop_loss, tp1, tp2, decision, engine, symbol, timeframe, bar_time ON af_engine_shadow
BEGIN SELECT RAISE(ABORT, 'shadow levels are frozen'); END;
-- A resolved shadow trade can never be re-opened.
CREATE TRIGGER IF NOT EXISTS af_engine_shadow_no_reopen
BEFORE UPDATE OF status ON af_engine_shadow
WHEN OLD.status NOT IN ('OPEN') AND NEW.status IS NOT OLD.status
BEGIN SELECT RAISE(ABORT, 'resolved shadow trades cannot change'); END;

-- Offline research reports (python -m adnani compete ...) uploaded by an admin: OOS evidence per engine.
-- Promotion of an engine to live is refused by the API unless its latest report says ELIGIBLE_FOR_SHADOW_PROMOTION.
CREATE TABLE IF NOT EXISTS af_engine_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engine TEXT NOT NULL,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  days INTEGER,
  status TEXT NOT NULL,
  oos TEXT NOT NULL,            -- JSON: trades, pf, expectancy, net_r, max dd, folds
  verdict TEXT,                 -- JSON
  source_sha TEXT,              -- SHA-256 of the uploaded file
  uploaded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS af_engine_reports_k ON af_engine_reports(engine, symbol, timeframe, id);

-- Change history: the reason given by the admin for a setting / filter change (old/new value and user already exist).
ALTER TABLE af_settings_audit ADD COLUMN reason TEXT;
