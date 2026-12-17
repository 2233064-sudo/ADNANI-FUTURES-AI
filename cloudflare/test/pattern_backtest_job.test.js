import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import { startPatternBacktest, processPatternBacktest, patternBacktestStatus } from "../src/pattern_backtest_job.js";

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
