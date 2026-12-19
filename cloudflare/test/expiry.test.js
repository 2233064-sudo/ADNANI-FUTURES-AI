import test from "node:test";
import assert from "node:assert/strict";
import { simulate } from "../src/sim.js";
import { track } from "../src/service.js";

const H = 60 * 60 * 1000;
const candle = (ts, patch = {}) => ({ ts, open: 100, high: 101, low: 99, close: 100, volume: 1, turnover: 100, ...patch });

test("live simulation remains open beyond the legacy expiry bar count", () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const candles = Array.from({ length: 60 }, (_, i) => candle(base + (i + 1) * H));
  const result = simulate("LONG", 100, 90, 110, 120, base, candles, 24, {
    fee: 0, slipBps: 0, disableExpiry: true,
  });
  assert.equal(result.status, "OPEN");
  assert.equal(result.result_r, null);
  assert.equal(result.bars_held, 60);
  assert.equal(result.state.lastTs, candles.at(-1).ts);
});

test("partial TP1 state survives a cron boundary until the moved stop is hit", () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const first = simulate("LONG", 100, 90, 110, 120, base, [
    candle(base + H, { high: 111 }),
  ], 24, { fee: 0, slipBps: 0, disableExpiry: true });
  assert.equal(first.status, "TP1_OPEN");
  assert.equal(first.state.remaining, 0.5);
  assert.equal(first.state.stop, 100);
  const second = simulate("LONG", 100, 90, 110, 120, base, [
    candle(base + 2 * H, { low: 99 }),
  ], 24, { fee: 0, slipBps: 0, disableExpiry: true, state: first.state });
  assert.equal(second.status, "TP1_BE");
  assert.equal(second.result_r, 0.5);
  assert.equal(second.events.at(-1).event, "BREAKEVEN");
});
test("incremental live tracker does not expire an open signal after 24 bars", async () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const signal = {
    id: "ADN-NO-EXPIRY", symbol: "XBTUSDTM", timeframe: "1h",
    direction: "LONG", entry: 100, stop_loss: 90, tp1: 110, tp2: 120,
    bar_time: base, status: "ACTIVE", last_tracked_bar: base,
  };
  const writes = [];
  const db = {
    prepare(sql) {
      const q = { sql, args: [], bind(...args) { this.args = args; return this; } };
      q.all = async () => sql.includes("FROM af_signals") && sql.includes("status IN") ? { results: [signal] } : { results: [] };
      q.first = async () => null;
      q.run = async () => ({ meta: { changes: 1 } });
      return q;
    },
    async batch(stmts) { writes.push(...stmts); return []; },
  };
  const kc = {
    async klines(_sym, _tf, start, end) {
      return Array.from({ length: 60 }, (_, i) => candle(start + i * H)).filter((x) => x.ts <= end);
    },
    async fundingHistory() { return []; },
  };
  const changed = await track(db, kc, "XBTUSDTM", "1h", { taker_fee: 0, slippage_bps: 0 }, base + 61 * H);
  assert.deepEqual(changed, []);
  assert.equal(writes.length, 2);
  assert.match(writes[0].sql, /UPDATE af_signals SET last_tracked_bar/);
  assert.match(writes[1].sql, /INSERT INTO af_kv/);
  assert.ok(writes[1].args[1].includes('"barsHeld":60'));
});

test("live simulation still closes at the actual stop after the legacy expiry threshold", () => {
  const base = Math.floor(1_800_000_000_000 / H) * H;
  const candles = Array.from({ length: 30 }, (_, i) => candle(base + (i + 1) * H));
  candles[28] = candle(base + 29 * H, { low: 89, close: 90 });
  const result = simulate("LONG", 100, 90, 110, 120, base + H, candles, 24, {
    fee: 0, slipBps: 0, disableExpiry: true,
  });
  assert.equal(result.status, "SL");
  assert.equal(result.events.at(-1).event, "STOP");
});
