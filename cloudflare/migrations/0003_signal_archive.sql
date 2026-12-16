-- Preserve immutable signal records while allowing the Telegram list to be reset.
-- Archived rows remain available to forward-performance metrics and audit queries.
CREATE TABLE IF NOT EXISTS af_signal_archive (
  signal_id TEXT PRIMARY KEY,
  archived_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS af_signal_archive_time ON af_signal_archive(archived_at);
