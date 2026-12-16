-- 0006: signal lifecycle hardening, groups/subgroups, roles, cleanup runs, config versions, shadow log.
-- Additive only. Nothing is dropped, no existing row is deleted, no published level is touched.
-- Rollback: see migrations/rollback/0006_down.sql (drops only the objects created here).

-- ---------------------------------------------------------------- lifecycle
-- Administrative state, separate from the measured outcome (status). A CANCELLED / INVALIDATED signal
-- leaves the active lists and is no longer delivered, but the tracker keeps measuring its real outcome,
-- so cancelling a losing signal can never improve the reported performance (no survivorship bias).
ALTER TABLE af_signals ADD COLUMN admin_state TEXT CHECK (admin_state IN ('CANCELLED','INVALIDATED'));
ALTER TABLE af_signals ADD COLUMN admin_reason TEXT;
ALTER TABLE af_signals ADD COLUMN admin_at TEXT;
ALTER TABLE af_signals ADD COLUMN admin_by TEXT;

-- Event log: every transition carries time, price, reason and a unique event id (idempotent writes).
ALTER TABLE af_signal_events ADD COLUMN event_uid TEXT;
ALTER TABLE af_signal_events ADD COLUMN price REAL;
ALTER TABLE af_signal_events ADD COLUMN reason TEXT;
ALTER TABLE af_signal_events ADD COLUMN actor TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS af_signal_events_uid ON af_signal_events(event_uid) WHERE event_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS af_signal_events_sig ON af_signal_events(signal_id, id);

-- A closed signal can never be re-opened, and TP1_OPEN can never go back to ACTIVE.
CREATE TRIGGER IF NOT EXISTS af_signals_no_reopen
BEFORE UPDATE OF status ON af_signals
WHEN NEW.status IS NOT OLD.status AND (
  OLD.status NOT IN ('ACTIVE','TP1_OPEN')
  OR (OLD.status = 'TP1_OPEN' AND NEW.status = 'ACTIVE')
)
BEGIN SELECT RAISE(ABORT, 'closed signals cannot be re-opened'); END;

-- Administrative state is write-once.
CREATE TRIGGER IF NOT EXISTS af_signals_admin_state_once
BEFORE UPDATE OF admin_state, admin_reason, admin_at, admin_by ON af_signals
WHEN OLD.admin_state IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'signal administrative state is write-once'); END;

-- Events are an audit trail: append-only.
CREATE TRIGGER IF NOT EXISTS af_signal_events_nodelete BEFORE DELETE ON af_signal_events
BEGIN SELECT RAISE(ABORT, 'signal events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS af_signal_events_noupdate BEFORE UPDATE ON af_signal_events
BEGIN SELECT RAISE(ABORT, 'signal events are append-only'); END;

-- Archive entries are permanent too (archiving only hides a closed signal from regular lists).
CREATE TRIGGER IF NOT EXISTS af_signal_archive_nodelete BEFORE DELETE ON af_signal_archive
BEGIN SELECT RAISE(ABORT, 'archive entries are permanent'); END;

-- ---------------------------------------------------------------- groups / subgroups
CREATE TABLE IF NOT EXISTS af_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES af_groups(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  settings TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by TEXT NOT NULL,
  deleted_at TEXT,
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX IF NOT EXISTS af_groups_name ON af_groups(COALESCE(parent_id, 0), name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS af_groups_parent ON af_groups(parent_id);

-- Every settings change of a group is versioned (who, when, why, full snapshot).
CREATE TABLE IF NOT EXISTS af_group_settings_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES af_groups(id),
  version INTEGER NOT NULL,
  settings TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (group_id, version)
);
CREATE TRIGGER IF NOT EXISTS af_group_settings_history_ro BEFORE UPDATE ON af_group_settings_history
BEGIN SELECT RAISE(ABORT, 'settings history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS af_group_settings_history_nodelete BEFORE DELETE ON af_group_settings_history
BEGIN SELECT RAISE(ABORT, 'settings history is append-only'); END;

-- One membership per Telegram user: the effective settings of a user are unambiguous (no cross-group leak).
CREATE TABLE IF NOT EXISTS af_group_members (
  telegram_user_id TEXT PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES af_groups(id),
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  added_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS af_group_members_group ON af_group_members(group_id);

-- Roles. SUPER_ADMIN comes only from the ADMIN_TELEGRAM_IDS environment variable and is never stored here.
CREATE TABLE IF NOT EXISTS af_user_roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN','GROUP_MANAGER','SUBGROUP_MANAGER','ANALYST','VIEWER')),
  group_id INTEGER REFERENCES af_groups(id),
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((role IN ('GROUP_MANAGER','SUBGROUP_MANAGER')) = (group_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS af_user_roles_uniq ON af_user_roles(telegram_user_id, role, COALESCE(group_id, 0));

-- Per-recipient delivery log: idempotent sends (a signal is never delivered twice) and daily caps.
CREATE TABLE IF NOT EXISTS af_delivery_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signal_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  telegram_user_id TEXT NOT NULL,
  group_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('SENT','FAILED','FILTERED')),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (signal_id, kind, telegram_user_id)
);
CREATE INDEX IF NOT EXISTS af_delivery_log_user_day ON af_delivery_log(telegram_user_id, created_at);

-- ---------------------------------------------------------------- cleanup
CREATE TABLE IF NOT EXISTS af_cleanup_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actions TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  preview TEXT,
  result TEXT,
  status TEXT NOT NULL CHECK (status IN ('PREVIEW','RUNNING','DONE','CANCELLED','FAILED','EXPIRED')),
  confirm_hash TEXT,
  hard_delete INTEGER NOT NULL DEFAULT 0,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS af_cleanup_runs_time ON af_cleanup_runs(created_at);

-- ---------------------------------------------------------------- configuration versions + shadow
CREATE TABLE IF NOT EXISTS af_config_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','auto-before-restore','optimizer','defaults')),
  status TEXT NOT NULL DEFAULT 'SAVED' CHECK (status IN ('SAVED','SHADOW','RETIRED')),
  note TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS af_config_versions_snapshot_ro BEFORE UPDATE OF snapshot, label, actor, created_at ON af_config_versions
BEGIN SELECT RAISE(ABORT, 'configuration snapshots are immutable'); END;

-- Shadow evaluations: decisions a candidate configuration WOULD have made. Never issued, never delivered.
CREATE TABLE IF NOT EXISTS af_shadow_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES af_config_versions(id),
  symbol TEXT NOT NULL, timeframe TEXT NOT NULL, bar_time INTEGER NOT NULL,
  decision TEXT NOT NULL, live_decision TEXT, score REAL, details TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (version_id, symbol, timeframe, bar_time)
);
