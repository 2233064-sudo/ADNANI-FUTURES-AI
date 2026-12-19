import test from "node:test";
import assert from "node:assert/strict";
import { track } from "../src/service.js";

const H = 60 * 60 * 1000;

test("live tracker resumes from persisted state and closes only at TP2 after TP1", async () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const signal = {
    id: "ADN-INCREMENTAL-TRACK", symbol: "XBTUSDTM", timeframe: "1h",
    direction: "LONG", entry: 100, stop_loss: 90, tp1: 110, tp2: 120,
    bar_time: base, status: "ACTIVE", expiry_bars: 1, last_tracked_bar: base,
  };
  const kv = new Map();
  const starts = [];
  const candlesByStart = new Map([
    [base + H, [{ ts: base + H, open: 100, high: 105, low: 95, close: 101, volume: 1, turnover: 100 }]],
    [base + 2 * H, [{ ts: base + 2 * H, open: 101, high: 111, low: 100.5, close: 109, volume: 1, turnover: 100 }]],
    [base + 3 * H, [{ ts: base + 3 * H, open: 110, high: 121, low: 101, close: 120, volume: 1, turnover: 100 }]],
  ]);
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
          if (sql.includes("SELECT value FROM af_kv")) return kv.has(args[0]) ? { value: JSON.stringify(kv.get(args[0])) } : null;
          if (sql.includes("FROM af_signals") && sql.includes("id=?")) return signal;
          return null;
        },
        async run() {
          if (sql.startsWith("INSERT INTO af_kv")) kv.set(args[0], JSON.parse(args[1]));
          if (sql.startsWith("UPDATE af_signals SET last_tracked_bar")) signal.last_tracked_bar = args[0];
          return { meta: { changes: 1 } };
        },
      };
    },
    async batch(statements) {
      const update = statements.find((x) => x.sql.startsWith("UPDATE af_signals SET status="));
      if (update) {
        const [status, closedAt, exitPrice, resultR, lastBar] = update.args;
        Object.assign(signal, { status, closed_at: closedAt, exit_price: exitPrice, result_r: resultR, last_tracked_bar: lastBar });
      }
      return [];
    },
  };
  const kc = {
    async klines(symbol, tf, start, end) {
      starts.push(start);
      return candlesByStart.get(start) || [];
    },
    async fundingHistory() { return []; },
  };
  const settings = { signal_expiry_bars: 1, taker_fee: 0, slippage_bps: 0 };

  await track(db, kc, "XBTUSDTM", "1h", settings, base + 2 * H + 1);
  assert.equal(signal.status, "ACTIVE");
  assert.equal(signal.last_tracked_bar, base + H);
  assert.ok(kv.has("tracker:ADN-INCREMENTAL-TRACK"));

  const tp1 = await track(db, kc, "XBTUSDTM", "1h", settings, base + 3 * H + 1);
  assert.equal(signal.status, "TP1_OPEN");
  assert.equal(tp1[0].status, "TP1_OPEN");

  const tp2 = await track(db, kc, "XBTUSDTM", "1h", settings, base + 4 * H + 1);
  assert.equal(signal.status, "TP1_TP2");
  assert.equal(tp2[0].status, "TP1_TP2");
  assert.deepEqual(starts, [base + H, base + 2 * H, base + 3 * H]);
});
