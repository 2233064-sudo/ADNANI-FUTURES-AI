import test from "node:test";
import assert from "node:assert/strict";
import { track, liveView } from "../src/service.js";

const H = 60 * 60 * 1000;

function candle(ts) {
  return { ts, open: 100, high: 101, low: 99, close: 100, volume: 1, turnover: 100 };
}

test("open signal remains active beyond its configured expiry until TP or SL", async () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const signal = {
    id: "ADN-EXPIRY-SNAPSHOT", symbol: "XBTUSDTM", timeframe: "1h",
    direction: "LONG", entry: 100, stop_loss: 90, tp1: 110, tp2: 120,
    bar_time: base, status: "ACTIVE", expiry_bars: 12,
    valid_until: base + 13 * H, last_tracked_bar: base,
  };
  const updated = {
    ...signal, status: "ACTIVE", result_r: null, exit_price: null,
    last_tracked_bar: base + 25 * H,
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
      return Array.from({ length: 25 }, (_, i) => candle(base + (i + 1) * H));
    },
    async fundingHistory(...args) { fundingArgs = args; return []; },
  };

  const changed = await track(
    db, kc, "XBTUSDTM", "1h",
    { signal_expiry_bars: 24, taker_fee: 0, slippage_bps: 0 },
    base + 26 * H,
  );

  assert.equal(klineArgs[2], base + H);
  assert.equal(klineArgs[3], base + 25 * H);
  assert.deepEqual(fundingArgs, ["XBTUSDTM", base, base + 25 * H]);
  assert.equal(batchCalls, 0);
  assert.equal(changed.length, 0);
  assert.equal(signal.valid_until, base + 13 * H);
});

test("legacy open signal without expiry snapshot is also monitored without expiry", async () => {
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
        async first() { if (sql.includes("SELECT value FROM af_kv")) return null; return signal; },
        async run() { return { meta: { changes: 1 } }; },
      };
    },
    async batch() { return []; },
  };
  const kc = {
    async klines(...args) { klineArgs = args; return Array.from({ length: 25 }, (_, i) => candle(base + (i + 1) * H)); },
    async fundingHistory() { return []; },
  };
  await track(db, kc, "XBTUSDTM", "1h", {
    signal_expiry_bars: 24, taker_fee: 0, slippage_bps: 0,
  }, base + 26 * H);
  assert.equal(klineArgs[3], base + 25 * H);
});


test("live view keeps monitoring beyond the old expiry", async () => {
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
  assert.equal(klineArgs[3], now);
  assert.equal(view.bars_left, null);
  assert.equal(view.bars_held, 14);
  assert.equal(view.provisional, "OPEN");
  assert.equal(view.expiry_disabled_after_entry, true);
});