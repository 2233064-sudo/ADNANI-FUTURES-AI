import test from "node:test";
import assert from "node:assert/strict";
import { track, liveView } from "../src/service.js";

const H = 60 * 60 * 1000;

function candle(ts) {
  return { ts, open: 100, high: 101, low: 99, close: 100, volume: 1, turnover: 100 };
}

test("active signal keeps its issued 12-bar expiry after global setting changes to 24", async () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const signal = {
    id: "ADN-EXPIRY-SNAPSHOT", symbol: "XBTUSDTM", timeframe: "1h",
    direction: "LONG", entry: 100, stop_loss: 90, tp1: 110, tp2: 120,
    bar_time: base, status: "ACTIVE", expiry_bars: 12,
    valid_until: base + 13 * H, last_tracked_bar: base,
  };
  const updated = {
    ...signal, status: "EXPIRED", result_r: 0, exit_price: 100,
    last_tracked_bar: base + 12 * H,
  };
  let klineArgs = null;
  let fundingArgs = null;
  let batchCalls = 0;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async all() {
          if (sql.includes("FROM af_signals") && sql.includes("status IN")) return { results: [signal] };
          return { results: [] };
        },
        async first() {
          if (sql.includes("FROM af_signals") && sql.includes("id=?")) return updated;
          return null;
        },
        async run() { return { meta: { changes: 1 } }; },
      };
    },
    async batch() { batchCalls++; return []; },
  };
  const kc = {
    async klines(...args) {
      klineArgs = args;
      return Array.from({ length: 12 }, (_, i) => candle(base + (i + 1) * H));
    },
    async fundingHistory(...args) { fundingArgs = args; return []; },
  };

  const changed = await track(
    db, kc, "XBTUSDTM", "1h",
    { signal_expiry_bars: 24, taker_fee: 0, slippage_bps: 0 },
    base + 25 * H,
  );

  assert.equal(klineArgs[2], base + H);
  assert.equal(klineArgs[3], base + 12 * H);
  assert.deepEqual(fundingArgs, ["XBTUSDTM", base + H, base + 12 * H]);
  assert.equal(batchCalls, 1);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].status, "EXPIRED");
  assert.equal(changed[0].last_tracked_bar, base + 12 * H);
  assert.equal(signal.valid_until, base + 13 * H);
});

test("legacy active signal without expiry snapshot falls back to current setting", async () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const signal = {
    id: "ADN-EXPIRY-LEGACY", symbol: "XBTUSDTM", timeframe: "1h",
    direction: "LONG", entry: 100, stop_loss: 90, tp1: 110, tp2: 120,
    bar_time: base, status: "ACTIVE", last_tracked_bar: base,
  };
  let klineArgs = null;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async all() {
          if (sql.includes("FROM af_signals") && sql.includes("status IN")) return { results: [signal] };
          return { results: [] };
        },
        async first() { return signal; },
        async run() { return { meta: { changes: 1 } }; },
      };
    },
    async batch() { return []; },
  };
  const kc = {
    async klines(...args) { klineArgs = args; return Array.from({ length: 12 }, (_, i) => candle(base + (i + 1) * H)); },
    async fundingHistory() { return []; },
  };
  await track(db, kc, "XBTUSDTM", "1h", {
    signal_expiry_bars: 24, taker_fee: 0, slippage_bps: 0,
  }, base + 25 * H);
  assert.equal(klineArgs[3], base + 24 * H);
});


test("live view preserves the issued expiry after the global setting changes", async () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const now = base + 15 * H;
  const signal = {
    id: "ADN-EXPIRY-LIVE", symbol: "XBTUSDTM", timeframe: "1h",
    direction: "LONG", entry: 100, stop_loss: 90, tp1: 110, tp2: 120,
    bar_time: base, status: "ACTIVE", expiry_bars: 12,
    valid_until: base + 13 * H, last_tracked_bar: base,
  };
  let klineArgs = null;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (sql.includes("FROM af_signals") && sql.includes("id=?")) return signal;
          return null;
        },
        async all() { return { results: [] }; },
      };
    },
    // D1 batch returns one result object per prepared statement (used by the atomic config snapshot).
    async batch(stmts) { return stmts.map(() => ({ results: [] })); },
  };
  const kc = {
    async ticker() { return { price: 100, bestBidPrice: 99, bestAskPrice: 101, ts: now * 1_000_000 }; },
    async markPrice() { return null; },
    async klines(...args) {
      klineArgs = args;
      // Flat candles that never touch SL (90) or TP1 (110): only expiry can close the trade.
      const out = [];
      for (let t = args[2]; t <= args[3]; t += H) out.push({ ts: t, open: 100, high: 101, low: 99, close: 100, volume: 1 });
      return out;
    },
  };
  const view = await liveView(db, signal.id, { kc, now });
  assert.equal(klineArgs[3], base + 12 * H);
  assert.equal(view.bars_left, 0);
  assert.equal(view.bars_held, 12);
  assert.equal(view.provisional, "EXPIRED");
});