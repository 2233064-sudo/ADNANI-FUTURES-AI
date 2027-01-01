-- The Council selects the latest MTF scan row per symbol and timeframe every minute.
-- This index narrows that lookup to the requested timeframe and supports grouping by symbol/latest id.
CREATE INDEX IF NOT EXISTS idx_af_scan_log_timeframe_symbol_id ON af_scan_log(timeframe, symbol, id DESC);
