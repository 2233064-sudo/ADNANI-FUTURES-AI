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
      calls: 11,
      async klines() { downloads++; throw new Error("must not download in this invocation"); },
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

test("backtest refuses configurations whose candle and funding downloads exceed the safe request budget", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await updatePatternConfig(db, "timeframe", "1d", "test-admin");
    await assert.rejects(
      () => startPatternBacktest(db, ["XBTUSDTM"], "test-admin"),
      /exceeds the safe per-run budget/,
    );
    const saved = await patternBacktestStatus(db);
    assert.equal(saved.active, false);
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
