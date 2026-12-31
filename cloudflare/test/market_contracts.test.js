import test from "node:test";
import assert from "node:assert/strict";
import { contracts } from "../src/market.js";

const packed = [100, 100, 0.01, 500000, 0.0001, 0, 10, 1, 1, 110, 90, 20];
function mockDb(initial = null) {
  let value = initial;
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() { return value === null ? null : { value: JSON.stringify(value) }; },
            async run() { value = JSON.parse(args[1]); return { success: true }; }
          };
        }
      };
    },
    read() { return value; }
  };
}
const contract = {
  status: "Open", quoteCurrency: "USDT", lastTradePrice: 100, markPrice: 100,
  priceChgPct: 0.01, turnoverOf24h: 500000, fundingFeeRate: 0.0001,
  nextFundingRateDateTime: 0, openInterest: 10, multiplier: 1, lotSize: 1,
  highPrice: 110, lowPrice: 90, maxLeverage: 20
};

test("a 429 preserves the last cached quote and records a cooldown", async () => {
  const db = mockDb({ BTCUSDTM: { t: 1000, r: packed } });
  let calls = 0;
  const kc = { async get(path, params, retries) { calls++; assert.equal(retries, 0); throw new Error(`GET ${path} failed: HTTP 429`); } };
  const result = await contracts({ DB: db }, ["BTCUSDTM"], { kc, maxAgeMs: 1000, now: 200000 });
  assert.deepEqual(result.m.BTCUSDTM, packed);
  assert.equal(result.t, 1000);
  assert.equal(result.failed, 1);
  assert.equal(result.rateLimited, 1);
  assert.equal(calls, 1);
  assert.equal(db.read().BTCUSDTM.retryAfter, 260000);
});

test("a missing quote is not retried repeatedly during the 429 cooldown", async () => {
  const db = mockDb();
  let calls = 0;
  const kc = { async get() { calls++; throw new Error("HTTP 429"); } };
  const first = await contracts({ DB: db }, ["ETHUSDTM"], { kc, now: 500000 });
  assert.deepEqual(first.m, {});
  assert.equal(first.rateLimited, 1);
  const second = await contracts({ DB: db }, ["ETHUSDTM"], { kc, now: 501000 });
  assert.deepEqual(second.m, {});
  assert.equal(second.failed, 0);
  assert.equal(calls, 1);
});

test("an expired cached quote in an existing cooldown is explicitly returned as stale", async () => {
  const db = mockDb({ BTCUSDTM: { t: 1000, r: packed, retryAfter: 260000 } });
  let calls = 0;
  const kc = { async get() { calls++; throw new Error("must not be called during cooldown"); } };
  const result = await contracts({ DB: db }, ["BTCUSDTM"], { kc, maxAgeMs: 1000, now: 200000 });
  assert.deepEqual(result.staleSymbols, ["BTCUSDTM"]);
  assert.equal(result.cacheAgeMs, 199000);
  assert.equal(result.failed, 0);
  assert.equal(result.rateLimited, 0);
  assert.equal(calls, 0);
});

test("a symbol is retried after cooldown and a successful quote clears retryAfter", async () => {
  const db = mockDb();
  let calls = 0;
  const kc = { async get() { calls++; return contract; } };
  await contracts({ DB: db }, ["SOLUSDTM"], { kc: { async get() { throw new Error("HTTP 429"); } }, now: 1000000 });
  const result = await contracts({ DB: db }, ["SOLUSDTM"], { kc, now: 1060001 });
  assert.equal(calls, 1);
  assert.equal(result.m.SOLUSDTM[0], 100);
  assert.equal(result.failed, 0);
  assert.equal(Object.hasOwn(db.read().SOLUSDTM, "retryAfter"), false);
});

test("an expired cached quote is retained while its retry cooldown is active", async () => {
  const db = mockDb({ XRPUSDTM: { t: 1, r: packed } });
  const kc = { async get() { throw new Error("HTTP 429"); } };
  const result = await contracts({ DB: db }, ["XRPUSDTM"], { kc, maxAgeMs: 1, now: 90000000 });
  assert.deepEqual(result.m.XRPUSDTM, packed);
  assert.ok(db.read().XRPUSDTM.retryAfter > 90000000);
});
