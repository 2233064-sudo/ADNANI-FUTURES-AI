import test from "node:test";
import assert from "node:assert/strict";
import { buildDataset, sha256, assertNoCandleGaps } from "../web/dataset.js";

test("backtest refuses discontinuous candles rather than bridging missing bars", () => {
  assert.doesNotThrow(() => assertNoCandleGaps([]));
  assert.throws(
    () => assertNoCandleGaps([[0, 7200000]]),
    /Backtest aborted: 1 candle gap/,
  );
  assert.throws(() => assertNoCandleGaps(null), /invalid candle gap metadata/);
});

test("research dataset export preserves exact candles and independently verifiable hashes", async () => {
  const candles = Array.from({ length: 5 }, (_, i) => ({
    ts: i * 3600000, open: 100 + i, high: 102 + i, low: 99 + i,
    close: 101 + i, volume: 10 + i, turnover: 1000 + i,
  }));
  const htf = { "4h": [{ ts: 0, open: 90, high: 110, low: 89, close: 105, volume: 40, turnover: 4000 }] };
  const input = {
    symbol: "XBTUSDTM", timeframe: "1h", startMs: candles[2].ts, endMs: candles[4].ts,
    runMode: "backtest", folds: null, requestedDays: 0,
    requestedStartMs: candles[2].ts, requestedEndMs: candles[4].ts,
    warmupBars: 2, candles, htf, funding: [[8 * 3600000, 0.0001]],
    settings: { risk_pct: 1 }, filters: { rsi: { enabled: true } },
    result: { metrics: { bars_evaluated: 2 }, trades: [{ result_r: 1 }] },
    gaps: [[0, 7200000]],
  };
  const dataset = await buildDataset(input);
  assert.equal(dataset.format, "adnani-backtest-dataset-v1");
  assert.equal(dataset.engine_version, "adnani-js-2.0");
  assert.equal(dataset.warmup_bars, 2);
  assert.equal(dataset.data_candle_count, 5);
  assert.equal(dataset.evaluation_candle_count, 3);
  assert.equal(dataset.evaluation_entry_bar_count, 2);
  assert.deepEqual(dataset.candles[0], [0, 100, 102, 99, 101, 10, 1000]);
  assert.deepEqual(dataset.candles, candles.map((c) => [c.ts, c.open, c.high, c.low, c.close, c.volume, c.turnover]));
  assert.deepEqual(dataset.data_gaps, input.gaps);
  assert.equal(dataset.candles_sha256, await sha256(dataset.candles));
  assert.equal(dataset.evaluation_candles_sha256, await sha256(dataset.candles.slice(2)));
  const { dataset_sha256, ...unsigned } = dataset;
  assert.equal(dataset_sha256, await sha256(unsigned));
  assert.equal(dataset_sha256, (await buildDataset(input)).dataset_sha256);
});
