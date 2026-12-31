-- 0008: independent MTF strategy Shadow evaluation and outcomes.
-- Research-only: no row in this table can create or deliver a live signal.
CREATE TABLE IF NOT EXISTS af_mtf_shadow (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL,
  profile TEXT NOT NULL,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  bar_time INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('LONG','SHORT','NO_TRADE')),
  score REAL,
  reason TEXT,
  entry REAL, stop_loss REAL, tp1 REAL, tp2 REAL,
  expiry_bars INTEGER NOT NULL DEFAULT 48,
  status TEXT NOT NULL DEFAULT 'NONE',
  result_r REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  UNIQUE (version_id, profile, symbol, timeframe, bar_time)
);
CREATE INDEX IF NOT EXISTS af_mtf_shadow_open ON af_mtf_shadow(version_id, profile, symbol, timeframe, status, bar_time);
CREATE INDEX IF NOT EXISTS af_mtf_shadow_results ON af_mtf_shadow(version_id, status, result_r);
CREATE TRIGGER IF NOT EXISTS af_mtf_shadow_frozen
BEFORE UPDATE OF version_id, profile, symbol, timeframe, bar_time, decision, entry, stop_loss, tp1, tp2, expiry_bars ON af_mtf_shadow
BEGIN SELECT RAISE(ABORT, 'MTF shadow levels are frozen'); END;