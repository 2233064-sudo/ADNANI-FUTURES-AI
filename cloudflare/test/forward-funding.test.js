import test from "node:test";
import assert from "node:assert/strict";
import { track } from "../src/service.js";

test("forward tracking includes historical funding and closes only at TP", async () => {
  const step = 60 * 60 * 1000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const signal = {
    id: "ADN-FUNDING-TEST",
    symbol: "XBTUSDTM",
    timeframe: "1h",
    direction: "LONG",
    entry: 100,
    stop_loss: 90,
    tp1: 110,
    tp2: 120,
    bar_time: base,
    status: "ACTIVE",
    last_tracked_bar: base,
  };
  let updatedSignal = null;
  let eventDetails = null;
  const db = {
    prepare(sql) {
      let args = [];
      return {
        sql,
        get args() { return args; },
        bind(...values) { args = values; return this; },
        async all() {
          if (sql.includes("FROM af_signals") && sql.includes("status IN")) return { results: [signal] };
          return { results: [] };
        },
        async first() {
          if (sql.includes("FROM af_signals") && sql.includes("id=?")) return updatedSignal || signal;
          return null;
        },
        async run() { return { meta: { changes: 1 } }; },
      };
    },
    async batch(statements) {
      const update = statements.find((s) => s.sql.startsWith("UPDATE af_signals SET status="));
      const event = statements.find((s) => s.sql.startsWith("INSERT INTO af_signal_events"));
      if (event) eventDetails = JSON.parse(event.args[2]);
      if (update) {
        const [status, closedAt, exitPrice, resultR, lastBar] = update.args;
        updatedSignal = { ...signal, status, closed_at: closedAt, exit_price: exitPrice, result_r: resultR, last_tracked_bar: lastBar };
      }
      return [];
    },
  };
  const candles = Array.from({ length: 24 }, (_, i) => ({
    ts: base + (i + 1) * step,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    high: i === 23 ? 121 : 101,
    volume: 1,
    turnover: 100,
  }));
  const fundingRows = [
    [base + 8 * step, 0.01],
    [base + 16 * step, 0.01],
    [base + 24 * step, 0.01],
  ];
  let fundingRequest = null;
  const kc = {
    async klines() { return candles; },
    async fundingHistory(symbol, startMs, endMs) {
      fundingRequest = { symbol, startMs, endMs };
      return fundingRows;
    },
  };

  const changed = await track(
    db,
    kc,
    "XBTUSDTM",
    "1h",
    { signal_expiry_bars: 24, taker_fee: 0, slippage_bps: 0 },
    base + 25 * step,
  );

  assert.deepEqual(fundingRequest, {
    symbol: "XBTUSDTM",
    startMs: base + step,
    endMs: base + 24 * step,
  });
  assert.equal(changed.length, 1);
  assert.equal(changed[0].status, "TP1_TP2");
  assert.equal(changed[0].result_r, 1.2);
  assert.equal(eventDetails.funding_paid, 3);
  assert.equal(eventDetails.funding_price_basis, "candle_open_proxy");
  assert.equal(eventDetails.fees, 0);
  assert.equal(eventDetails.result_r, 1.2);
});

test("funding history failure postpones the outcome without closing or updating the signal", async () => {
  const step = 60 * 60 * 1000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const signal = {
    id: "ADN-FUNDING-FAIL-TEST", symbol: "XBTUSDTM", timeframe: "1h",
    direction: "LONG", entry: 100, stop_loss: 90, tp1: 110, tp2: 120,
    bar_time: base, status: "ACTIVE", last_tracked_bar: base,
  };
  let outcomeWrites = 0;
  let batchCalls = 0;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async all() {
          if (sql.includes("FROM af_signals") && sql.includes("status IN")) return { results: [signal] };
          return { results: [] };
        },
        async first() { return null; },
        async run() {
          if (sql.startsWith("UPDATE af_signals") || sql.startsWith("INSERT INTO af_signal_events")) outcomeWrites++;
          return { meta: { changes: 1 } };
        },
      };
    },
    async batch() { batchCalls++; return []; },
  };
  const candles = Array.from({ length: 24 }, (_, i) => ({
    ts: base + (i + 1) * step, open: 100, high: 101, low: 99,
    close: 100, volume: 1, turnover: 100,
  }));
  const kc = {
    async klines() { return candles; },
    async fundingHistory() { throw new Error("temporary KuCoin funding API failure"); },
  };
  const changed = await track(
    db, kc, "XBTUSDTM", "1h",
    { signal_expiry_bars: 24, taker_fee: 0, slippage_bps: 0 },
    base + 25 * step,
  );
  assert.deepEqual(changed, []);
  assert.equal(outcomeWrites, 0);
  assert.equal(batchCalls, 0);
});

