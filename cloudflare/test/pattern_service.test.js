import test from "node:test";
import assert from "node:assert/strict";
import { staleAnalysisSymbols } from "../src/pattern_service.js";
import { summarizePatternProgress } from "../src/pattern_mode.js";

test("stale analysis is refreshed when config changes without a new candle", () => {
  const symbols = ["BTC", "ETH", "SOL", "XRP"];
  const caches = Object.fromEntries(symbols.map((symbol, i) => [symbol, {
    candles: [{ ts: 1000 + i }],
    analysis: { barTime: 1000 + i, config: "old-config" },
  }]));
  assert.deepEqual(staleAnalysisSymbols(symbols, caches, "new-config"), symbols);
});

test("analysis refresh ignores missing caches and already-current symbols", () => {
  const symbols = ["BTC", "ETH", "SOL"];
  const caches = {
    BTC: { candles: [{ ts: 1000 }], analysis: { barTime: 1000, config: "v2" } },
    ETH: { candles: [{ ts: 2000 }], analysis: { barTime: 1000, config: "v1" } },
  };
  assert.deepEqual(staleAnalysisSymbols(symbols, caches, "v2"), ["ETH"]);
});


test("partial candle caches remain visible but are not counted as ready", () => {
  const config = { timeframe: "1m", historyBars: 3000 };
  const caches = {
    BTC: { timeframe: "1m", candles: Array.from({ length: 3000 }, (_, i) => ({ ts: i * 60000 })), complete: true, gapCount: 0 },
    ETH: { timeframe: "1m", candles: Array.from({ length: 2988 }, (_, i) => ({ ts: i * 60000 })), complete: false, gapCount: 12 },
  };
  const progress = summarizePatternProgress(["BTC", "ETH", "SOL"], caches, config);
  assert.equal(progress.complete, 1);
  assert.equal(progress.pendingHistory.length, 2);
  assert.match(progress.rows.find((x) => x.symbol === "ETH").reason, /داده ناقص/);
  assert.match(progress.rows.find((x) => x.symbol === "SOL").reason, /تاریخچه دریافت نشده/);
});
