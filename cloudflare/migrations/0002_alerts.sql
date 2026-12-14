-- Price alerts (research tool; no orders are ever placed). Also created lazily by src/market.js.
CREATE TABLE IF NOT EXISTS af_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  target REAL NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('above','below')),
  created_price REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  triggered_at TEXT,
  triggered_price REAL
);
CREATE INDEX IF NOT EXISTS af_alerts_open ON af_alerts(triggered_at, symbol);
