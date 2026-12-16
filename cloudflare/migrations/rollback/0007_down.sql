-- Manual rollback of 0007 (never run automatically). Drops only objects created by 0007.
ALTER TABLE af_settings_audit DROP COLUMN reason;
DROP TRIGGER IF EXISTS af_engine_shadow_no_reopen;
DROP TRIGGER IF EXISTS af_engine_shadow_frozen;
DROP INDEX IF EXISTS af_engine_shadow_engine;
DROP INDEX IF EXISTS af_engine_shadow_open;
DROP TABLE IF EXISTS af_engine_shadow;
DROP INDEX IF EXISTS af_engine_reports_k;
DROP TABLE IF EXISTS af_engine_reports;
-- then (on D1 only): DELETE FROM d1_migrations WHERE name='0007_engine_shadow.sql';
