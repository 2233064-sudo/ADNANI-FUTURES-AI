import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import { startPatternBacktest, processPatternBacktest, patternBacktestStatus, patternBacktestHistory, recordPatternBacktestHistory, formatPatternBacktestHistory } from "../src/pattern_backtest_job.js";
import { updatePatternConfig } from "../src/pattern_mode.js";
import { extendPatternBacktestUniverse } from "../src/pattern_backtest_job.js";

test("backtest data download is deferred without consuming attempts when request budget is low", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  let downloads = 0;
  try {
    await startPatternBacktest(db, ["XBTUSDTM"], "test-admin");
    const result = await processPatternBacktest(db, {
      calls: 31,
      async klinesChunk() { downloads++; throw new Error("must not download in this invocation"); },
    }, Date.now());

    assert.equal(result.deferred, true);
    assert.equal(result.active, true);
    assert.equal(result.completed, false);
    assert.equal(downloads, 0);
    assert.equal(result.attempts, undefined);

    const saved = await patternBacktestStatus(db);
    assert.equal(saved.active, true);
    assert.equal(saved.index, 0);
    assert.deepEqual(saved.attempts || {}, {});
    assert.deepEqual(saved.errors || {}, {});
  } finally {
    db.raw.close();
  }
});



test("research backtests can retain downloaded candles for paired A/B runs", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await startPatternBacktest(db, ["XBTUSDTM"], "research-test", { keepDataset: true });
    const job = await patternBacktestStatus(db);
    assert.equal(job.keepDataset, true);
  } finally {
    db.raw.close();
  }
});

test("pattern backtest persists candle pages and resumes from the saved cursor", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  const { kvGet } = await import("../src/store.js");
  try {
    await startPatternBacktest(db, ["XBTUSDTM"], "test-admin");
    const makeClient = () => ({
      calls: 20,
      async klinesChunk(symbol, timeframe, startMs, endMs, { maxPages }) {
        const step = timeframe === "5m" ? 300000 : 60000;
        const count = Math.min(maxPages * 200, Math.floor((endMs - startMs) / step) + 1);
        const candles = Array.from({ length: count }, (_, i) => {
          const ts = startMs + i * step;
          const base = 100 + Math.sin(i / 17) * 2 + i * 0.0001;
          return { ts, open: base, high: base + 0.2, low: base - 0.2, close: base + Math.sin(i / 5) * 0.05, volume: 100, turnover: 10000 };
        });
        const nextStart = startMs + count * step;
        return { candles, nextStart, pages: Math.ceil(count / 200), done: nextStart > endMs };
      },
      async fundingHistory() { this.calls++; return []; },
    });

    const first = await processPatternBacktest(db, makeClient(), Date.now());
    assert.equal(first.downloading, "XBTUSDTM");
    assert.equal(first.candles, 2000);
    const savedJob = await patternBacktestStatus(db);
    assert.equal(savedJob.timeframe, "5m");
    assert.equal(savedJob.config.timeframe, "1m", "live pattern scan must stay on 1m");
    assert.equal(savedJob.config.backtestTimeframe, "5m", "backtest must use its independent 5m timeframe");
    const firstPartial = await kvGet(db, "pattern:backtest:download:5m:XBTUSDTM", null);
    assert.equal(firstPartial.candles.length, 2000);
    const firstCursor = firstPartial.nextStart;

    const second = await processPatternBacktest(db, makeClient(), Date.now() + 60000);
    assert.equal(second.downloading, "XBTUSDTM");
    assert.equal(second.candles, 4000);
    const secondPartial = await kvGet(db, "pattern:backtest:download:5m:XBTUSDTM", null);
    assert.ok(secondPartial.nextStart > firstCursor);
    assert.equal(secondPartial.candles.length, 4000);

    const third = await processPatternBacktest(db, makeClient(), Date.now() + 120000);
    assert.equal(third.processing, "XBTUSDTM");
    assert.equal(third.index, 0);
    const dataset = await kvGet(db, "pattern:backtest:data:5m:XBTUSDTM", null);
    assert.equal(dataset.candles.length, 5000);
    assert.deepEqual(dataset.funding, []);
    assert.equal(await kvGet(db, "pattern:backtest:download:5m:XBTUSDTM", null), null);
  } finally {
    db.raw.close();
  }
});

test("legacy active backtests preserve their saved timeframe and reset only the stale CPU cursor", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  const { kvSet } = await import("../src/store.js");
  try {
    await startPatternBacktest(db, ["XBTUSDTM"], "test-admin");
    const legacy = await patternBacktestStatus(db);
    delete legacy.config.backtestTimeframe;
    legacy.timeframe = "1m";
    legacy.progressState = { fingerprint: "legacy-fingerprint", decisionsProcessed: 9 };
    await kvSet(db, "pattern:backtest:job", legacy);

    const now = Date.now(), step = 60000;
    const end = Math.floor(now / step) * step - step;
    const start = end - 4999 * step;
    const candles = Array.from({ length: 5000 }, (_, i) => {
      const price = 100 + i * 0.0001 + Math.sin(i / 17) * 2;
      return {
        ts: start + i * step, open: price, high: price + 0.2,
        low: price - 0.2, close: price + Math.sin(i / 5) * 0.05,
        volume: 100, turnover: 10000,
      };
    });
    await kvSet(db, "pattern:backtest:data:1m:XBTUSDTM", { candles, funding: [], saved_at: now });

    const result = await processPatternBacktest(db, { calls: 0 }, now);
    assert.equal(result.processing, "XBTUSDTM");
    const migrated = await patternBacktestStatus(db);
    assert.equal(migrated.timeframe, "1m");
    assert.equal(migrated.config.timeframe, "1m");
    assert.equal(migrated.config.backtestTimeframe, "1m");
    assert.notEqual(migrated.progressState.fingerprint, "legacy-fingerprint");
    assert.equal(migrated.index, 0, "previous symbol progress must remain intact");
  } finally {
    db.raw.close();
  }
});

test("backtest refuses configurations whose candle and funding downloads exceed the safe request budget", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await updatePatternConfig(db, "backtestTimeframe", "1d", "test-admin");
    await assert.rejects(
      () => startPatternBacktest(db, ["XBTUSDTM"], "test-admin"),
      /exceeds the safe per-run budget/,
    );
    const saved = await patternBacktestStatus(db);
    assert.equal(saved.active, false);
    const { patternConfig } = await import("../src/pattern_mode.js");
    const config = await patternConfig(db);
    assert.equal(config.timeframe, "1m", "live scan timeframe must remain unchanged");
    assert.equal(config.backtestTimeframe, "1d");
  } finally {
    db.raw.close();
  }
});


test("completed pattern backtests are retained as compact, idempotent history records", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    const job = {
      completed: true, started_at: 1700000000000, started_by: "test-admin",
      timeframe: "5m", bars: 5000, folds: 4, symbols: ["XBTUSDTM", "ETHUSDTM"],
      config: { minSimilarity: 0.8, takerFee: 0.0006 },
      reports: {
        XBTUSDTM: {
          metrics: { total_trades: 42, win_rate: 0.61, profit_factor: 1.8, net_r: 12.5, max_drawdown_r: 3.2, expectancy_r: 0.29, sample_status: "OK" },
          rejection_diagnostics: { decisions_evaluated: 300, accepted_trades: 42 },
          assumptions: { no_lookahead: true, funding_rows: 0 },
        },
      },
      skipped: { ETHUSDTM: { attempts: 3, error: "history incomplete" } },
    };
    await recordPatternBacktestHistory(db, job, 1700003600000);
    await recordPatternBacktestHistory(db, job, 1700003601000);
    const rows = await patternBacktestHistory(db);
    assert.equal(rows.length, 1, "retrying completion must not duplicate a run");
    assert.equal(rows[0].id, "1700000000000");
    assert.equal(rows[0].completed_at, 1700003601000);
    assert.equal(rows[0].results.XBTUSDTM.total_trades, 42);
    assert.equal(rows[0].results.XBTUSDTM.profit_factor, 1.8);
    assert.equal(rows[0].skipped.ETHUSDTM.attempts, 3);
    assert.equal(rows[0].assumptions.orders_sent, false);
    assert.equal(rows[0].assumptions.no_lookahead, true);
    assert.equal(rows[0].assumptions.fees_included, true);
    assert.equal(rows[0].assumptions.slippage_included, true);
    assert.equal(rows[0].assumptions.funding_included, false, "missing funding history must not be reported as included");
    assert.equal(rows[0].assumptions.funding_rows_by_symbol.XBTUSDTM, 0);
    assert.equal(job.history_recorded_at, 1700003601000);
    const formatted = formatPatternBacktestHistory(rows);
    assert.ok(formatted.includes("تاریخچه بک‌تست‌های الگو"));
    assert.ok(formatted.includes("XBTUSDTM: 42 معامله"));
    assert.ok(formatted.includes("نمادهای ردشده: ETHUSDTM"));
  } finally {
    db.raw.close();
  }
});


test("active pattern backtest expands to the discovered 50-symbol universe without resetting progress", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await startPatternBacktest(db, ["XBTUSDTM", "ETHUSDTM", "SOLUSDTM"], "test-admin");
    const before = await patternBacktestStatus(db);
    before.index = 2;
    before.reports.XBTUSDTM = { metrics: { total_trades: 0 } };
    await (await import("../src/store.js")).kvSet(db, "pattern:backtest:job", before);

    const expanded = await extendPatternBacktestUniverse(db, [
      "XBTUSDTM", "ETHUSDTM", "SOLUSDTM",
      ...Array.from({ length: 47 }, (_, i) => `COIN${String(i + 1).padStart(2, "0")}USDTM`),
    ]);
    assert.equal(expanded.symbols.length, 50);
    assert.equal(expanded.index, 2);
    assert.ok(expanded.reports.XBTUSDTM);
    assert.equal(expanded.symbols[0], "XBTUSDTM");
  } finally {
    db.raw.close();
  }
});
