-- Freeze each signal's expiry rule at issuance.
-- Existing active signals are backfilled from the currently configured expiry.
ALTER TABLE af_signals ADD COLUMN expiry_bars INTEGER;
ALTER TABLE af_signals ADD COLUMN valid_until INTEGER;

UPDATE af_signals
SET expiry_bars = COALESCE(
  (SELECT CAST(json_extract(value, '$') AS INTEGER)
   FROM af_settings
   WHERE key = 'signal_expiry_bars'),
  24
)
WHERE status IN ('ACTIVE','TP1_OPEN') AND expiry_bars IS NULL;

UPDATE af_signals
SET valid_until = bar_time + (expiry_bars + 1) * CASE timeframe
  WHEN '1m' THEN 60000
  WHEN '5m' THEN 300000
  WHEN '15m' THEN 900000
  WHEN '30m' THEN 1800000
  WHEN '1h' THEN 3600000
  WHEN '2h' THEN 7200000
  WHEN '4h' THEN 14400000
  WHEN '8h' THEN 28800000
  WHEN '12h' THEN 43200000
  WHEN '1d' THEN 86400000
  WHEN '1w' THEN 604800000
  ELSE 3600000
END
WHERE status IN ('ACTIVE','TP1_OPEN') AND valid_until IS NULL AND expiry_bars IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS af_signals_expiry_immutable
BEFORE UPDATE OF expiry_bars, valid_until ON af_signals
WHEN OLD.expiry_bars IS NOT NULL AND (
  NEW.expiry_bars IS NOT OLD.expiry_bars OR NEW.valid_until IS NOT OLD.valid_until
)
BEGIN
  SELECT RAISE(ABORT, 'signal expiry is immutable');
END;
