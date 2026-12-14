-- 002: order-flow snapshots collected by the live scanner (KuCoin has no public OI history endpoint)
CREATE TABLE IF NOT EXISTS oi_snapshots (
    symbol      TEXT NOT NULL,
    ts          INTEGER NOT NULL,        -- ms UTC when sampled
    open_interest REAL NOT NULL,         -- contracts (lots)
    mark_price  REAL,
    PRIMARY KEY (symbol, ts)
) WITHOUT ROWID;
