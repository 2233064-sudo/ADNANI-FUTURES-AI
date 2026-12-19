import test from "node:test";
import assert from "node:assert/strict";
import { fixed, round, pct } from "../src/pyfmt.js";
import { parse } from "../src/telegram.js";
import { validateSetting, GLOBAL_SCHEMA } from "../src/settings.js";
import { safeEqual } from "../src/auth.js";
import { REGISTRY, validateParams, defaults } from "../src/filters.js";
import { validateLevels, positionSize, portfolioState, portfolioGate, netRr, RiskError } from "../src/risk.js";
import { makeSignalId, acquireScanLease, releaseScanLease, portfolio, activeSignals, getSignal } from "../src/service.js";
import { archiveAllSignals } from "../src/store.js";
import { parseKline, findGaps, tfMs } from "../src/kucoin.js";
import { archivedAwareSignalsSql } from "../src/api.js";
import { snapshot } from "../src/store.js";
import { CLOSED_STATUSES, lifecycleOf } from "../src/lifecycle.js";

test("single-target TP is closed and maps to the TP lifecycle", () => {
  assert.ok(CLOSED_STATUSES.includes("TP1"));
  assert.equal(lifecycleOf({ status: "TP1" }), "TP1_HIT");
});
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
test("portfolio gate caps correlated same-direction exposure and cools down after a losing streak", () => {
  const s = { max_concurrent: 3, max_daily_loss_r: 3, max_drawdown_r: 10, max_same_direction: 1, max_consecutive_losses: 3, loss_streak_cooldown_hours: 12 };
  const now = Date.parse("2026-12-15T12:00:00Z");
  const st = portfolioState(2, [], "2026-12-15");
  st.active_short = 2; st.active_long = 0;
  assert.match(portfolioGate(st, s, { direction: "SHORT" }, now), /same-direction exposure cap/);
  assert.equal(portfolioGate(st, s, { direction: "LONG" }, now), null);
  const closed = [["2026-12-14T22:00:00Z", -1], ["2026-12-15T00:00:00Z", -1], ["2026-12-15T01:00:00Z", -1]];
  const streak = portfolioState(0, closed, "2026-12-15");
  assert.equal(streak.loss_streak, 3);
  assert.match(portfolioGate(streak, s, { direction: "LONG" }, now), /loss-streak cooldown/);
  assert.equal(portfolioGate(streak, s, { direction: "LONG" }, Date.parse("2026-12-15T16:00:00Z")), null);
  const simultaneous = portfolioState(0, [
    ["2026-12-15T02:00:00Z", -1],
    ["2026-12-15T02:00:00Z", 1],
    ["2026-12-15T03:00:00Z", -1],
  ], "2026-12-15");
  assert.equal(simultaneous.loss_streak, 1, "same-candle wins and losses must be netted before streak calculation");
  assert.equal(simultaneous.equity_r, -1);
});
test("portfolio query supplies real LONG and SHORT counts to the issuance gate", async () => {
  const db = {
    prepare(sql) {
      return {
        async all() {
          if (sql.includes("GROUP BY direction")) return { results: [
            { direction: "LONG", n: 2 },
            { direction: "SHORT", n: 1 },
          ] };
          if (sql.includes("SELECT closed_at,result_r")) return { results: [] };
          throw new Error("unexpected portfolio query");
        },
      };
    },
  };
  const st = await portfolio(db);
  assert.equal(st.active, 3);
  assert.equal(st.active_long, 2);
  assert.equal(st.active_short, 1);
  const s = { max_concurrent: 5, max_daily_loss_r: 3, max_drawdown_r: 10,
    max_same_direction: 2, max_consecutive_losses: 0 };
  assert.match(portfolioGate(st, s, { direction: "LONG" }), /same-direction exposure cap/);
  assert.equal(portfolioGate(st, s, { direction: "SHORT" }), null);
});

test("shared scan lease blocks overlap and only its owner can release it", async () => {
  let lock = null;
  const db = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async run() {
          if (sql.startsWith("INSERT INTO af_kv")) {
            const next = JSON.parse(args[0]);
            const now = args[1];
            if (!lock || Number(lock.until) < now) { lock = next; return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          if (sql.startsWith("UPDATE af_kv") && sql.includes("json_extract(value,'$.token')")) {
            if (lock && lock.token === args[1]) { lock = JSON.parse(args[0]); return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          throw new Error("unexpected SQL in lease test");
        },
      };
    },
  };
  assert.equal(await acquireScanLease(db, { now: 1000, ttl: 170000, token: "cron-A" }), "cron-A");
  assert.equal(await acquireScanLease(db, { now: 1001, ttl: 170000, token: "manual-B" }), null);
  await releaseScanLease(db, "wrong-owner");
  assert.equal(lock.token, "cron-A", "a different invocation must not release the current lease");
  await releaseScanLease(db, "cron-A");
  assert.equal(lock.until, 0);
  assert.equal(await acquireScanLease(db, { now: 1002, ttl: 170000, token: "manual-C" }), "manual-C");
  await releaseScanLease(db, "cron-A");
  assert.equal(lock.token, "manual-C", "an expired invocation cannot clear a newer lease");
});


test("net RR charges funding to the payer and credits the receiver", () => {
  const baseLong = netRr("LONG", 100, 99, 102, 0, 0);
  const baseShort = netRr("SHORT", 100, 101, 98, 0, 0);
  const positiveLong = netRr("LONG", 100, 99, 102, 0, 0, 0.05);
  const positiveShort = netRr("SHORT", 100, 101, 98, 0, 0, 0.05);
  const negativeLong = netRr("LONG", 100, 99, 102, 0, 0, -0.05);
  const negativeShort = netRr("SHORT", 100, 101, 98, 0, 0, -0.05);
  assert.ok(positiveLong < baseLong && baseLong < positiveShort);
  assert.ok(negativeShort < baseShort && baseShort < negativeLong);
  assert.throws(() => netRr("SIDEWAYS", 100, 99, 102, 0, 0, 0.05), RiskError);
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


test("signal archive is soft, idempotent and audit logged atomically", async () => {
  let batchSql = [];
  const db = {
    prepare(sql) {
      return { sql, args: [], bind(...args) { this.args = args; return this; } };
    },
    async batch(statements) {
      batchSql = statements;
      return [{ meta: { changes: 3 } }, { meta: { changes: 1 } }];
    },
  };
  const n = await archiveAllSignals(db, "1729032800");
  assert.equal(n, 3);
  assert.equal(batchSql.length, 2);
  assert.match(batchSql[0].sql, /INSERT OR IGNORE INTO af_signal_archive/);
  assert.match(batchSql[0].sql, /s\.status NOT IN \('ACTIVE','TP1_OPEN'\)/);
  assert.doesNotMatch(batchSql[0].sql, /DELETE\s+FROM\s+af_signals/i);
  assert.match(batchSql[1].sql, /INSERT INTO af_settings_audit/);
  assert.match(batchSql[1].sql, /changes\(\)\s*>\s*0/);
  assert.equal(batchSql[1].args[0], "1729032800");
});

test("archiving closed signals never removes active signals from monitoring", async () => {
  let sql = "";
  const db = {
    prepare(q) {
      sql = q;
      return { bind() { return this; }, async all() { return { results: [] }; } };
    }
  };
  await activeSignals(db);
  assert.match(sql, /status IN \('ACTIVE','TP1_OPEN'\)/);
  assert.doesNotMatch(sql, /af_signal_archive/);
});

test("archived signal detail lookup is hidden", async () => {
  let sql = "";
  const db = {
    prepare(q) {
      sql = q;
      return { bind() { return this; }, async first() { return null; } };
    }
  };
  assert.equal(await getSignal(db, "old-signal"), null);
  assert.match(sql, /af_signal_archive/);
});


test("dashboard signal lists hide archived closed rows but preserve active and performance records", () => {
  const all = archivedAwareSignalsSql("all");
  const closed = archivedAwareSignalsSql("closed");
  assert.match(all, /NOT EXISTS \(SELECT 1 FROM af_signal_archive/);
  assert.match(closed, /s\.result_r IS NOT NULL AND NOT EXISTS/);
  assert.match(closed, /ORDER BY s\.closed_at DESC/);
  assert.match(all, /ORDER BY s\.created_at DESC/);
});
test("metrics: sortino, loss streak and sample status match the hand-verified Python values", async () => {
  const { metrics } = await import("../src/metrics.js");
  const m = metrics([1, -1, -1, 2, -0.5].map((r) => ({ result_r: r, direction: "LONG" })));
  assert.equal(m.sortino, 0.333);
  assert.equal(m.max_consecutive_losses, 2);
  assert.equal(m.sample_status, "INSUFFICIENT_TRADES");
  const ok = metrics(Array.from({ length: 30 }, () => ({ result_r: 1 })));
  assert.equal(ok.sample_status, "OK");
  assert.equal(ok.sortino, null);
});
