-- Council checks recent error counts every minute. Without this composite index,
-- each check scans the full retained af_logs table and burns the D1 rows-read quota.
CREATE INDEX IF NOT EXISTS idx_af_logs_level_created_at ON af_logs(level, created_at);
