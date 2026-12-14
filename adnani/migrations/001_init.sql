-- 001: initial schema
CREATE TABLE IF NOT EXISTS settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,           -- JSON
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS filter_settings (
    filter_id   TEXT PRIMARY KEY,
    enabled     INTEGER NOT NULL CHECK (enabled IN (0,1)),
    params      TEXT NOT NULL,           -- JSON
    version     INTEGER NOT NULL DEFAULT 1,
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS settings_audit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    scope       TEXT NOT NULL,           -- 'filter' | 'setting' | 'user'
    key         TEXT NOT NULL,
    old_value   TEXT,
    new_value   TEXT,
    actor       TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS candles (
    symbol      TEXT NOT NULL,
    timeframe   TEXT NOT NULL,
    ts          INTEGER NOT NULL,        -- open time, ms UTC
    open        REAL NOT NULL,
    high        REAL NOT NULL,
    low         REAL NOT NULL,
    close       REAL NOT NULL,
    volume      REAL NOT NULL,
    turnover    REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (symbol, timeframe, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS funding_rates (
    symbol      TEXT NOT NULL,
    ts          INTEGER NOT NULL,
    rate        REAL NOT NULL,
    PRIMARY KEY (symbol, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS signals (
    id              TEXT PRIMARY KEY,
    symbol          TEXT NOT NULL,
    timeframe       TEXT NOT NULL,
    direction       TEXT NOT NULL CHECK (direction IN ('LONG','SHORT')),
    entry           REAL NOT NULL,
    stop_loss       REAL NOT NULL,
    tp1             REAL NOT NULL,
    tp2             REAL,
    rr              REAL NOT NULL,
    setup_score     REAL NOT NULL,
    confidence      TEXT NOT NULL,       -- JSON: empirical stats + sample size
    quality         TEXT NOT NULL,
    reasons         TEXT NOT NULL,       -- JSON list
    filters         TEXT NOT NULL,       -- JSON list of filter results
    risk            TEXT NOT NULL,       -- JSON risk plan
    bar_time        INTEGER NOT NULL,    -- open time of the signal candle (ms)
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    status          TEXT NOT NULL DEFAULT 'ACTIVE',
    status_updated_at TEXT,
    closed_at       TEXT,
    exit_price      REAL,
    result_r        REAL,
    supersedes      TEXT REFERENCES signals(id),
    UNIQUE(symbol, timeframe, bar_time, direction)
);
CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status);
CREATE INDEX IF NOT EXISTS idx_signals_sym ON signals(symbol, timeframe);

-- Signal levels are immutable once issued. A correction must be a new signal.
CREATE TRIGGER IF NOT EXISTS trg_signals_immutable
BEFORE UPDATE OF symbol, timeframe, direction, entry, stop_loss, tp1, tp2, rr, setup_score, bar_time ON signals
BEGIN
    SELECT RAISE(ABORT, 'signal levels are immutable; issue a new signal instead');
END;

CREATE TABLE IF NOT EXISTS scan_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol      TEXT NOT NULL,
    timeframe   TEXT NOT NULL,
    bar_time    INTEGER,
    decision    TEXT NOT NULL,           -- LONG / SHORT / NO_TRADE / ERROR
    score       REAL,
    details     TEXT NOT NULL,           -- JSON (filter results, reasons)
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_scan_sym ON scan_log(symbol, timeframe, id);

CREATE TABLE IF NOT EXISTS backtest_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL,           -- backtest | walkforward
    symbol      TEXT NOT NULL,
    timeframe   TEXT NOT NULL,
    start_ts    INTEGER,
    end_ts      INTEGER,
    params      TEXT NOT NULL,
    metrics     TEXT NOT NULL,
    trades      TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS telegram_users (
    user_id     INTEGER PRIMARY KEY,
    username    TEXT,
    role        TEXT NOT NULL CHECK (role IN ('admin','viewer')),
    added_by    TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS system_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    level       TEXT NOT NULL,
    logger      TEXT NOT NULL,
    message     TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS heartbeats (
    component   TEXT PRIMARY KEY,
    status      TEXT NOT NULL,
    detail      TEXT,
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
