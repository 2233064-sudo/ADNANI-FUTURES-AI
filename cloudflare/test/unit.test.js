import test from "node:test";
import assert from "node:assert/strict";
import { fixed, round, pct } from "../src/pyfmt.js";
import { parse } from "../src/telegram.js";
import { validateSetting, GLOBAL_SCHEMA } from "../src/settings.js";
import { safeEqual } from "../src/auth.js";
import { REGISTRY, validateParams, defaults } from "../src/filters.js";
import { validateLevels, positionSize, RiskError } from "../src/risk.js";
import { makeSignalId } from "../src/service.js";
import { parseKline, findGaps, tfMs } from "../src/kucoin.js";
import { snapshot } from "../src/store.js";

test("python-compatible formatting (half-even rounding)", () => {
  assert.equal(fixed(2.5, 0), "2"); assert.equal(fixed(3.5, 0), "4"); assert.equal(round(0.125, 2), 0.12); assert.equal(pct(0.5), "50%"); assert.equal(pct(0.5, 1), "50.0%");
});
test("telegram command parsing: slash, @bot suffix, existing panel buttons, Persian aliases", () => {
  assert.deepEqual(parse("/enable rsi"), ["enable", ["rsi"]]);
  assert.deepEqual(parse("/Status@CryptoSignalPersianBot"), ["status", []]);
  assert.deepEqual(parse("🔎 اسکن اکنون"), ["scan", []]);
  assert.equal(parse("سلام")[0], "");
});
test("settings validation enforces the 1% risk cap and Free-plan pair limits", () => {
  assert.throws(() => validateSetting("risk_pct", 1.5));
  assert.equal(validateSetting("risk_pct", "0.5"), 0.5);
  assert.throws(() => validateSetting("nope", 1));
  assert.throws(() => validateSetting("symbols", "A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P".split(",").map((s) => s + "USDTM"))); // > 15
  assert.throws(() => validateSetting("symbols", ["x$y"]));
  assert.deepEqual(validateSetting("symbols", ["BTC", "eth-usdt", "SOL/USDT", "XRPUSDTM"]), ["XBTUSDTM", "ETHUSDTM", "SOLUSDTM", "XRPUSDTM"]);
  assert.equal(validateSetting("timeframes", ["1h", "4h"], { symbols: Array.from({ length: 15 }, (_, i) => `C${i}USDTM`), timeframes: ["1h"] }).length, 2); // 15 x 2 = 30 pairs allowed
  assert.throws(() => validateSetting("timeframes", ["1h", "4h", "1d"], { symbols: Array.from({ length: 15 }, (_, i) => `C${i}USDTM`), timeframes: ["1h"] })); // 45 > 30
  assert.ok(GLOBAL_SCHEMA.history_bars.max <= 600);
});
test("constant-time compare", () => { assert.ok(safeEqual("abc", "abc")); assert.ok(!safeEqual("abc", "abd")); assert.ok(!safeEqual("abc", null)); });
test("every filter has a valid default parameter set and rejects out-of-range values", () => {
  assert.equal(Object.keys(REGISTRY).length, 20);
  for (const [id, sp] of Object.entries(REGISTRY)) {
    assert.ok(sp.nameFa && sp.name, id);
    const p = validateParams(sp, defaults(sp), false);
    assert.equal(typeof p.weight, "number", id);
  }
  assert.throws(() => validateParams(REGISTRY.rsi, { period: 1000 }, true));
});
test("risk: level ordering and 1% cap", () => {
  assert.throws(() => validateLevels("LONG", 100, 101, 110), RiskError);
  assert.throws(() => validateLevels("SHORT", 100, 99, 90), RiskError);
  validateLevels("SHORT", 100, 101, 95);
  assert.throws(() => positionSize(100, 99, 10000, 2, 0.0006, 2), RiskError);
  const ps = positionSize(100, 99, 10000, 1, 0.0006, 2, { multiplier: 0.01, lotSize: 1 });
  assert.ok(ps.actual_risk <= 100.0001 && ps.risk_amount === 100, JSON.stringify(ps));
});

test("snapshot reads settings and filters in one D1 batch", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      return { sql, bind() { return this; }, all() { throw new Error("snapshot must use one batched read"); } };
    },
    async batch(statements) {
      calls.push(statements.map((s) => s.sql));
      if (statements.some((s) => s.sql.startsWith("INSERT OR IGNORE"))) return statements.map(() => ({ meta: { changes: 0 } }));
      assert.equal(statements.length, 2);
      assert.match(statements[0].sql, /SELECT key,value FROM af_settings/);
      assert.match(statements[1].sql, /SELECT filter_id,enabled,params,version/);
      return [
        { results: [{ key: "risk_pct", value: "0.5" }] },
        { results: [{ filter_id: "rsi", enabled: 1, params: JSON.stringify(defaults(REGISTRY.rsi)), version: 3, updated_at: "2026-12-16T00:00:00Z", updated_by: "admin" }] },
      ];
    },
  };
  const snap = await snapshot(db);
  assert.equal(snap.settings.risk_pct, 0.5);
  assert.equal(snap.filters.rsi.enabled, true);
  assert.equal(snap.filters.rsi.version, 3);
  assert.equal(calls.length, 2); // one defaults batch, then one atomic snapshot batch
});

test("signal id is deterministic", async () => {
  const a = await makeSignalId("XBTUSDTM", "1h", 1797249600000, "SHORT"), b = await makeSignalId("XBTUSDTM", "1h", 1797249600000, "SHORT");
  assert.equal(a, b); assert.match(a, /^ADN-XBT-1H-2612141200-S[0-9A-F]{4}$/);
  assert.notEqual(a, await makeSignalId("XBTUSDTM", "1h", 1797249600000, "LONG"));
});
test("kline validation rejects malformed rows and gaps are detected", () => {
  assert.equal(parseKline([1, 10, 9, 11, 10, 5]), null); // high < open
  assert.equal(parseKline([1, "x", 12, 9, 10, 5]), null);
  const c = [0, 1, 3].map((i) => parseKline([i * tfMs("1h"), 10, 12, 9, 11, 5]));
  assert.equal(findGaps(c, "1h").length, 1);
});
