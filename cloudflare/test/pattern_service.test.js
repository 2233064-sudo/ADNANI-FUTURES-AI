import test from "node:test";
import assert from "node:assert/strict";
import { staleAnalysisSymbols, patternAnalysisBudget } from "../src/pattern_service.js";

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


test("pattern analysis budget stays bounded per cron tick", () => {
  assert.equal(patternAnalysisBudget({}), 2);
  assert.equal(patternAnalysisBudget({ analysisSymbolsPerTick: 1 }), 1);
  assert.equal(patternAnalysisBudget({ analysisSymbolsPerTick: 4 }), 4);
  assert.equal(patternAnalysisBudget({ analysisSymbolsPerTick: 8 }), 4);
});
