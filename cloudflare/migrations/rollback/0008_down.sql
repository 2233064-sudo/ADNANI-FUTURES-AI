-- Rollback for migration 0008_mtf_shadow.sql. Research-only table only.
DROP TRIGGER IF EXISTS af_mtf_shadow_frozen;
DROP INDEX IF EXISTS af_mtf_shadow_open;
DROP INDEX IF EXISTS af_mtf_shadow_results;
DROP TABLE IF EXISTS af_mtf_shadow;
