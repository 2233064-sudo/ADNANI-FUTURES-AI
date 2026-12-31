import test from "node:test";
import assert from "node:assert/strict";
import { buildMtfScanSchedule } from "../research/mtf-schedule.js";
import { selectMtfBatch, assessMtfCandleContinuity, mtfRetryDelayMs } from "../src/mtf_service.js";

const stepMs = 5 * 60 * 1000;
const bars = (count) => Array.from({ length: count }, (_, i) => ({ ts: i * stepMs }));

test("75-symbol / 10-per-minute schedule alternates 7m and 8m revisits", () => {
  const result = buildMtfScanSchedule(bars(100), "XBTUSDTM", { stepMs });
  assert.equal(result.minMinutes, 7);
  assert.equal(result.maxMinutes, 8);
  assert.equal(result.meanMinutes, 7.5);
  const gaps = result.events.slice(1, 7).map((event, i) => (event.at - result.events[i].at) / 60000);
  assert.ok(gaps.every(x => x === 7 || x === 8));
  for (let i = 1; i < gaps.length; i++) assert.notEqual(gaps[i], gaps[i - 1]);
  assert.equal(result.scheduledScans, result.events.length);
});

test("each scheduled scan uses the latest fully closed candle and never a future candle", () => {
  const candles = bars(120);
  const result = buildMtfScanSchedule(candles, "ETHUSDTM", { stepMs });
  for (const event of result.events) {
    assert.ok(candles[event.index].ts + stepMs <= event.at);
    const next = candles[event.index + 1];
    assert.ok(!next || next.ts + stepMs > event.at);
    assert.equal(result.scanDue[event.index], 1);
  }
  const indexes = result.events.map(x => x.index);
  assert.equal(new Set(indexes).size, indexes.length);
});

test("symbol phase is deterministic and bounded by the maximum revisit interval", () => {
  const first = buildMtfScanSchedule(bars(80), "SOLUSDTM", { stepMs });
  const second = buildMtfScanSchedule(bars(80), "SOLUSDTM", { stepMs });
  assert.equal(first.phaseMinutes, second.phaseMinutes);
  assert.ok(first.phaseMinutes >= 0 && first.phaseMinutes < 8);
  assert.deepEqual(first.events, second.events);
});

test("custom universe and batch sizes derive the revisit interval", () => {
  const result = buildMtfScanSchedule(bars(80), "TEST", { stepMs, universeSize: 24, batchSize: 6 });
  assert.equal(result.minMinutes, 4);
  assert.equal(result.maxMinutes, 4);
  assert.equal(result.meanMinutes, 4);
  assert.ok(result.events.every(x => x.interval_minutes === 4));
});

test("invalid candle data and scheduler dimensions fail closed", () => {
  assert.throws(() => buildMtfScanSchedule([], "BTC", { stepMs }), /non-empty/);
  assert.throws(() => buildMtfScanSchedule(bars(2), "BTC", { stepMs: 0 }), /stepMs/);
  assert.throws(() => buildMtfScanSchedule(bars(2), "BTC", { stepMs, universeSize: 10, batchSize: 11 }), /universeSize/);
  assert.throws(() => buildMtfScanSchedule([{ ts: 5 }, { ts: 5 }], "BTC", { stepMs }), /strictly increasing/);
});

test("live MTF scheduler prioritizes oldest unevaluated bars independent of turnover order", () => {
  const first = selectMtfBatch(["Z", "B", "A", "C"], {
    lastBars: { Z: 800, B: 500, A: 100, C: 700 }, expectedBar: 1000, maxSymbols: 2, cursor: 0, now: 1200,
  });
  const reordered = selectMtfBatch(["C", "A", "Z", "B"], {
    lastBars: { Z: 800, B: 500, A: 100, C: 700 }, expectedBar: 1000, maxSymbols: 2, cursor: 0, now: 1200,
  });
  assert.deepEqual(first.batch, ["A", "B"]);
  assert.deepEqual(reordered.batch, first.batch);
});

test("live MTF scheduler skips already completed bars and moves to the next due symbols", () => {
  const result = selectMtfBatch(["A", "B", "C", "D"], {
    lastBars: { A: 1000, B: 1000, C: 900, D: 800 }, expectedBar: 1000, maxSymbols: 2, now: 1200,
  });
  assert.deepEqual(result.batch, ["D", "C"]);
  assert.equal(result.dueCount, 2);
});

test("per-symbol retry cooldown prevents one missing-data symbol from starving the universe", () => {
  const result = selectMtfBatch(["A", "B", "C", "D"], {
    lastBars: { A: 100, B: 100, C: 100, D: 100 }, retryAfter: { A: 2000 }, expectedBar: 1000,
    maxSymbols: 2, now: 1200,
  });
  assert.deepEqual(result.batch, ["B", "C"]);
  assert.equal(result.dueCount, 3);
  assert.equal(result.coolingDownCount, 1);
});

test("live MTF scheduler rotates stable tie order and reports when all due symbols were selected", () => {
  const first = selectMtfBatch(["D", "C", "B", "A"], {
    expectedBar: 1000, maxSymbols: 2, cursor: 0, now: 1200,
  });
  const second = selectMtfBatch(["A", "B", "C", "D"], {
    expectedBar: 1000, maxSymbols: 2, cursor: 2, now: 1200,
  });
  assert.deepEqual(first.batch, ["A", "B"]);
  assert.deepEqual(second.batch, ["C", "D"]);
  assert.equal(second.dueCount, 4);
});

test("MTF continuity ignores sparse gaps outside the recent 60-bar strategy window", () => {
  const make = (gapAt = -1) => Array.from({ length: 70 }, (_, i) => ({
    ts: (i + (i >= gapAt && gapAt >= 0 ? 1 : 0)) * stepMs,
    open: 100, high: 101, low: 99, close: 100, volume: 1,
  }));
  const result = assessMtfCandleContinuity(make(10), make(), "5m", "5m", 60);
  assert.equal(result.recentGaps, 0);
  assert.equal(result.historicalGaps, 1);
  assert.equal(result.trendWindow.length, 60);
});

test("MTF continuity still rejects a gap inside the recent 60-bar strategy window", () => {
  const make = (gapAt = -1) => Array.from({ length: 70 }, (_, i) => ({
    ts: (i + (i >= gapAt && gapAt >= 0 ? 1 : 0)) * stepMs,
    open: 100, high: 101, low: 99, close: 100, volume: 1,
  }));
  const result = assessMtfCandleContinuity(make(20), make(), "5m", "5m", 60);
  assert.equal(result.recentGaps, 1);
  assert.equal(result.historicalGaps, 0);
});

test("MTF continuity reports historical and recent gaps separately for both timeframes", () => {
  const make = (gapAt = -1) => Array.from({ length: 70 }, (_, i) => ({
    ts: (i + (i >= gapAt && gapAt >= 0 ? 1 : 0)) * stepMs,
    open: 100, high: 101, low: 99, close: 100, volume: 1,
  }));
  const result = assessMtfCandleContinuity(make(5), make(30), "5m", "5m", 60);
  assert.equal(result.recentGaps, 1);
  assert.equal(result.historicalGaps, 1);
  assert.equal(result.trendRecentGaps, 0);
  assert.equal(result.entryRecentGaps, 1);
});

test("MTF retry cooldown backs off persistent recent candle gaps for 30 minutes", () => {
  assert.equal(mtfRetryDelayMs({ gaps: 1 }), 30 * 60 * 1000);
  assert.equal(mtfRetryDelayMs({ gaps: 16 }), 30 * 60 * 1000);
});

test("MTF retry cooldown waits briefly for a missing latest candle", () => {
  assert.equal(mtfRetryDelayMs({ stale: true, gaps: 0 }), 60 * 1000);
});

test("MTF retry cooldown has a bounded default for other incomplete evaluations", () => {
  assert.equal(mtfRetryDelayMs({}), 5 * 60 * 1000);
});

test("MTF continuity includes bounded recent gap timestamp samples", () => {
  const make = (gapAt = -1) => Array.from({ length: 70 }, (_, i) => ({
    ts: (i + (i >= gapAt && gapAt >= 0 ? 1 : 0)) * stepMs,
    open: 100, high: 101, low: 99, close: 100, volume: 1,
  }));
  const result = assessMtfCandleContinuity(make(30), make(35), "5m", "5m", 60);
  assert.equal(result.trendRecentGapSamples.length, 1);
  assert.equal(result.entryRecentGapSamples.length, 1);
  assert.equal(result.trendRecentGapSamples[0].length, 2);
});
