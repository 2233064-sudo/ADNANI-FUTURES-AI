import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import * as store from "../src/store.js";
import {
  activatePatternMode, patternMode, restorePreviousFilters, updatePatternConfig, summarizePatternProgress,
} from "../src/pattern_mode.js";

test("pattern mode persists across reload and restores every filter exactly", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    await store.snapshot(db);
    await store.setFilter(db, "ema", { enabled: false, params: { fast: 9, slow: 50 } }, "test-admin");
    const before = await store.snapshot(db);
    const protectedSettings = {
      risk_pct: before.settings.risk_pct,
      max_leverage: before.settings.max_leverage,
      max_concurrent: before.settings.max_concurrent,
      signal_expiry_bars: before.settings.signal_expiry_bars,
    };

    await activatePatternMode(db, "test-admin");
    const during = await store.snapshot(db);
    assert.ok(Object.values(during.filters).every((f) => !f.enabled));
    assert.equal((await patternMode(db)).active, true);

    // Re-read mode from D1 as a process restart would, without relying on in-memory state.
    const reloaded = await patternMode(db);
    assert.equal(reloaded.active, true);

    await restorePreviousFilters(db, "test-admin");
    const after = await store.snapshot(db);
    assert.equal((await patternMode(db)).active, false);
    for (const [id, old] of Object.entries(before.filters)) {
      assert.equal(after.filters[id].enabled, old.enabled, `${id} enabled state`);
      assert.deepEqual(after.filters[id].params, old.params, `${id} params`);
    }
    for (const [key, value] of Object.entries(protectedSettings)) assert.equal(after.settings[key], value, `${key} remains protected`);
  } finally {
    db.raw.close();
  }
});


test("pattern settings reject inherited timeframe property names", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  try {
    for (const timeframe of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
      await assert.rejects(() => updatePatternConfig(db, "timeframe", timeframe, "test-admin"), /unsupported timeframe/);
    }
  } finally {
    db.raw.close();
  }
});


test("pattern progress distinguishes complete history from current analysis", () => {
  const config = { timeframe: "1m", historyBars: 3000, minScore: 70 };
  const fingerprint = JSON.stringify(config);
  const caches = {
    BTC: { timeframe: "1m", candles: Array.from({ length: 3000 }, (_, i) => ({ ts: i + 1 })), analysis: { barTime: 3000, config: fingerprint, result: { signal: null } } },
    ETH: { timeframe: "1m", candles: Array.from({ length: 2999 }, (_, i) => ({ ts: i + 1 })) },
    SOL: { timeframe: "1m", candles: Array.from({ length: 3000 }, (_, i) => ({ ts: i + 1 })), analysis: { barTime: 2999, config: fingerprint, result: { signal: null } } },
  };
  const progress = summarizePatternProgress(["BTC", "ETH", "SOL", "XRP"], caches, config);
  assert.equal(progress.total, 4);
  assert.equal(progress.complete, 2);
  assert.equal(progress.analyzed, 1);
  assert.deepEqual(progress.pendingHistory.map((x) => x.symbol), ["ETH", "XRP"]);
  assert.deepEqual(progress.pendingAnalysis.map((x) => x.symbol), ["SOL"]);
});

test("pattern progress marks config-mismatched analysis stale", () => {
  const config = { timeframe: "1m", historyBars: 3000, minScore: 70 };
  const row = { timeframe: "1m", candles: [{ ts: 10 }, { ts: 20 }], analysis: { barTime: 20, config: "old" } };
  const progress = summarizePatternProgress(["BTC"], { BTC: row }, config);
  assert.equal(Boolean(progress.complete), false);
  assert.equal(progress.analyzed, 0);
  assert.equal(progress.pendingHistory[0].candles, 2);
});

test("pattern progress reports resumable bootstrap candle counts instead of zero", () => {
  const config = { timeframe: "1m", historyBars: 3000, minScore: 70 };
  const partial = {
    ETH: { timeframe: "1m", candles: Array.from({ length: 2999 }, (_, i) => ({ ts: i + 1 })) },
    DOGE: { timeframe: "1m", candles: Array.from({ length: 1625 }, (_, i) => ({ ts: i + 1 })) },
  };
  const progress = summarizePatternProgress(["ETH", "DOGE", "ADA"], {}, config, partial);
  assert.equal(progress.complete, 0);
  assert.equal(progress.pendingHistory[0].candles, 2999);
  assert.equal(progress.pendingHistory[0].bootstrapping, true);
  assert.equal(progress.pendingHistory[1].candles, 1625);
  assert.equal(progress.pendingHistory[1].bootstrapping, true);
  assert.equal(progress.pendingHistory[2].candles, 0);
  assert.equal(progress.pendingHistory[2].bootstrapping, false);
});


test("pattern progress exposes per-symbol match, dominance and setup rejection diagnostics", () => {
  const config = { timeframe: "1m", historyBars: 3000, minMatches: 10 };
  const fingerprint = JSON.stringify(config);
  const candles = Array.from({ length: 3000 }, (_, i) => ({ ts: i + 1 }));
  const caches = {
    BTC: { timeframe: "1m", candles, analysis: { barTime: 3000, config: fingerprint, result: { reason: "not enough historical matches", matches: 7, directionalMatches: 7, requiredMatches: 10 } } },
    ETH: { timeframe: "1m", candles, analysis: { barTime: 3000, config: fingerprint, result: { reason: "no dominant scenario", dominance: 0.5 } } },
    SOL: { timeframe: "1m", candles, analysis: { barTime: 3000, config: fingerprint, result: { signal: null, candidates: [] } } },
  };
  const progress = summarizePatternProgress(["BTC", "ETH", "SOL"], caches, config);
  assert.equal(progress.rows[0].matches, 7);
  assert.equal(progress.rows[0].requiredMatches, 10);
  assert.equal(progress.rows[1].dominance, 0.5);
  assert.equal(progress.rows[2].setupRejected, true);
});
