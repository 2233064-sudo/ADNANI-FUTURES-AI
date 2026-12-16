-- Legacy Telegram/membership tables used by src/legacy/telegram-ui.mjs, src/telegram.js and src/api.js.
-- They were created outside this repo on the original staging D1, so any fresh D1 failed with
-- "no such table: bot_admins". Schema copied verbatim (read-only) from the active D1 on 2026-12-16.
-- IF NOT EXISTS everywhere: on a database that already has them this migration is a no-op.
CREATE TABLE IF NOT EXISTS scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  completed_at TEXT NOT NULL,
  scanned_count INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('COMPLETED','COMPLETED_WITH_GAPS'))
, eligible_count INTEGER NOT NULL DEFAULT 0, universe_count INTEGER NOT NULL DEFAULT 0, batch_offset INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS scan_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('WATCH_LONG','WATCH_SHORT','NO_CONFLUENCE','DATA_UNAVAILABLE')),
  trends_json TEXT NOT NULL,
  last_price REAL,
  turnover_24h REAL,
  reason TEXT
);
CREATE TABLE IF NOT EXISTS latest_watchlist (
  symbol TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('WATCH_LONG','WATCH_SHORT')),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_admins (telegram_user_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, claimed_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bot_users (
 telegram_user_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, username TEXT, first_name TEXT,
 status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACTIVE','REJECTED','BLOCKED')),
 joined_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscription_plans (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '', price_minor INTEGER NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
 currency TEXT NOT NULL DEFAULT 'USD', duration_days INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 3650),
 features_json TEXT NOT NULL DEFAULT '[]', is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS membership_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_user_id TEXT NOT NULL REFERENCES bot_users(telegram_user_id),
 plan_id INTEGER NOT NULL REFERENCES subscription_plans(id),
 status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
 requested_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, admin_note TEXT
);
CREATE TABLE IF NOT EXISTS user_subscriptions (
 id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_user_id TEXT NOT NULL REFERENCES bot_users(telegram_user_id),
 plan_id INTEGER NOT NULL REFERENCES subscription_plans(id),
 status TEXT NOT NULL CHECK (status IN ('ACTIVE','EXPIRED','CANCELLED')),
 starts_at TEXT NOT NULL, expires_at TEXT NOT NULL, price_minor_at_purchase INTEGER NOT NULL,
 currency_at_purchase TEXT NOT NULL, approved_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_broadcasts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, created_by TEXT NOT NULL,
 audience TEXT NOT NULL CHECK (audience IN ('ALL_ACTIVE','PLAN','USER')), audience_ref TEXT,
 message_text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('DRAFT','QUEUED','SENDING','COMPLETED','PARTIAL','FAILED','CANCELLED')),
 total_count INTEGER NOT NULL DEFAULT 0, sent_count INTEGER NOT NULL DEFAULT 0, failed_count INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL, completed_at TEXT
);
CREATE TABLE IF NOT EXISTS broadcast_deliveries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, broadcast_id INTEGER NOT NULL REFERENCES admin_broadcasts(id) ON DELETE CASCADE,
 telegram_user_id TEXT NOT NULL REFERENCES bot_users(telegram_user_id),
 status TEXT NOT NULL CHECK (status IN ('PENDING','SENT','FAILED')), attempts INTEGER NOT NULL DEFAULT 0,
 last_error TEXT, sent_at TEXT, UNIQUE (broadcast_id, telegram_user_id)
);
CREATE TABLE IF NOT EXISTS admin_audit_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT, admin_telegram_user_id TEXT NOT NULL, action TEXT NOT NULL,
 target_ref TEXT, details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS telegram_ui_state (
 telegram_user_id TEXT PRIMARY KEY, state TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signal_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('LONG','SHORT')),
  status TEXT NOT NULL CHECK (status IN ('MONITORING','PENDING','STARTED','FINISHED')),
  outcome TEXT CHECK (outcome IN ('SUCCESS','FAILED','NEUTRAL')),
  entry_price REAL, stop_loss REAL, take_profit_1 REAL, take_profit_2 REAL,
  take_profit_3 REAL, take_profit_4 REAL, exit_price REAL, realized_r REAL,
  reason TEXT NOT NULL DEFAULT '', strategy_version TEXT NOT NULL DEFAULT 'v1',
  source_scan_id INTEGER, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
  updated_at TEXT NOT NULL, leverage REAL NOT NULL DEFAULT 3 CHECK (leverage >= 1 AND leverage <= 20),
  CHECK (entry_price IS NULL OR entry_price > 0),
  CHECK (stop_loss IS NULL OR stop_loss > 0),
  CHECK (exit_price IS NULL OR exit_price > 0)
);
CREATE TABLE IF NOT EXISTS scan_locks (
 id INTEGER PRIMARY KEY CHECK (id=1),
 locked_until TEXT NOT NULL,
 owner_token TEXT
);
CREATE TABLE IF NOT EXISTS scan_cursor (id INTEGER PRIMARY KEY CHECK (id=1), next_offset INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS signal_shadow_observations (id INTEGER PRIMARY KEY AUTOINCREMENT, scan_id INTEGER NOT NULL, symbol TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('LONG','SHORT')), observed_at TEXT NOT NULL, setup_valid INTEGER NOT NULL CHECK(setup_valid IN (0,1)), quality_score INTEGER NOT NULL CHECK(quality_score BETWEEN 0 AND 100), features_json TEXT NOT NULL, rejection_reason TEXT, strategy_version TEXT NOT NULL, created_at TEXT NOT NULL, candle_timestamp INTEGER, UNIQUE(scan_id,symbol));
CREATE TABLE IF NOT EXISTS signal_shadow_outcomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  observation_id INTEGER NOT NULL UNIQUE REFERENCES signal_shadow_observations(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('WAITING_ENTRY','IN_TRADE','FINISHED')),
  entry_price REAL NOT NULL,
  stop_price REAL NOT NULL,
  target_price REAL NOT NULL,
  entry_at TEXT,
  exit_at TEXT,
  exit_price REAL,
  realized_r REAL,
  outcome TEXT CHECK(outcome IN ('SUCCESS','FAILED','NEUTRAL')),
  reason TEXT,
  last_candle_timestamp INTEGER,
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
 );
CREATE INDEX IF NOT EXISTS idx_scan_runs_completed ON scan_runs(completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_scan_items_run ON scan_items(run_id);
CREATE INDEX IF NOT EXISTS idx_bot_users_status ON bot_users(status, joined_at DESC);
CREATE INDEX IF NOT EXISTS idx_membership_requests_status ON membership_requests(status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_subscriptions_user ON user_subscriptions(telegram_user_id, status, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_broadcasts_created ON admin_broadcasts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_broadcast_deliveries_status ON broadcast_deliveries(broadcast_id, status);
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created ON admin_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signal_events_status_created ON signal_events(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signal_events_outcome_created ON signal_events(outcome, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signal_events_symbol_status ON signal_events(symbol, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signal_events_one_active_per_symbol ON signal_events(symbol) WHERE status IN ('MONITORING','PENDING','STARTED');
CREATE UNIQUE INDEX IF NOT EXISTS idx_shadow_symbol_candle ON signal_shadow_observations(symbol,candle_timestamp);
