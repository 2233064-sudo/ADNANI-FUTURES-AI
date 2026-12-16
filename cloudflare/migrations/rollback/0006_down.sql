-- Rollback of 0006_lifecycle_groups_cleanup.sql. NOT applied automatically (outside the migrations folder scan).
-- Run manually ONLY after a D1 Time Travel bookmark / export, and only if 0006 must be removed:
--   wrangler d1 time-travel info <DB>        (record the bookmark first)
--   wrangler d1 execute <DB> --remote --file migrations/rollback/0006_down.sql
--   then: DELETE FROM d1_migrations WHERE name='0006_lifecycle_groups_cleanup.sql';
-- Signals, outcomes, archive rows and events written before 0006 are untouched. Data created by 0006 features
-- (groups, roles, cleanup runs, versions, shadow log, delivery log, admin states) is dropped: export it first.
DROP TRIGGER IF EXISTS af_signals_no_reopen;
DROP TRIGGER IF EXISTS af_signals_admin_state_once;
DROP TRIGGER IF EXISTS af_signal_events_nodelete;
DROP TRIGGER IF EXISTS af_signal_events_noupdate;
DROP TRIGGER IF EXISTS af_signal_archive_nodelete;
DROP TRIGGER IF EXISTS af_group_settings_history_ro;
DROP TRIGGER IF EXISTS af_group_settings_history_nodelete;
DROP TRIGGER IF EXISTS af_config_versions_snapshot_ro;
DROP TABLE IF EXISTS af_shadow_log;
DROP TABLE IF EXISTS af_config_versions;
DROP TABLE IF EXISTS af_cleanup_runs;
DROP TABLE IF EXISTS af_delivery_log;
DROP TABLE IF EXISTS af_user_roles;
DROP TABLE IF EXISTS af_group_members;
DROP TABLE IF EXISTS af_group_settings_history;
DROP TABLE IF EXISTS af_groups;
DROP INDEX IF EXISTS af_signal_events_uid;
DROP INDEX IF EXISTS af_signal_events_sig;
ALTER TABLE af_signal_events DROP COLUMN actor;
ALTER TABLE af_signal_events DROP COLUMN reason;
ALTER TABLE af_signal_events DROP COLUMN price;
ALTER TABLE af_signal_events DROP COLUMN event_uid;
ALTER TABLE af_signals DROP COLUMN admin_by;
ALTER TABLE af_signals DROP COLUMN admin_at;
ALTER TABLE af_signals DROP COLUMN admin_reason;
ALTER TABLE af_signals DROP COLUMN admin_state;
