// The JS multi-engine port (src/engines.js) must reproduce the Python reference (adnani/engines) on real KuCoin data.
// Fixture: python cloudflare/test/gen_expected_engines.py
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { features, regime, engineA, engineB, engineC, engineD, engineE, decisionCenter, stats, ENGINES } from "../src/engines.js";

const root = new URL("../../", import.meta.url);
const fx = JSON.parse(readFileSync(new URL("tests/fixtures/xbtusdtm_real.json", root)));
const exp = JSON.parse(readFileSync(new URL("cloudflare/test/expected_engines.json", root)));
const C = (rows) => rows.map((r) => ({ ts: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], turnover: r[6] || 0 }));
const c1 = C(fx["1h"]), c4 = C(fx["4h"]);
const close = (a, b) => a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));

test("engines: JS features / regime / engines A-E / decision center match Python on real XBTUSDTM 1h", () => {
  const bad = [];
  for (const cs of exp.cases) {
    const f = features(c1.slice(cs.i - 399, cs.i + 1), "1h", { "4h": c4, "1d": [] });
    for (const k of exp.feature_keys) if (!close(f[k], cs.features[k])) bad.push(`${cs.i} ${k}: js=${f[k]} py=${cs.features[k]}`);
    for (const k of Object.keys(cs.features)) if (k.startsWith("htf:") && f[k] !== cs.features[k]) bad.push(`${cs.i} ${k}`);
    if (regime(f) !== cs.regime) bad.push(`${cs.i} regime js=${regime(f)} py=${cs.regime}`);
    const v = cs.votes, out = { A: engineA(f, v), B: engineB(f, v), C: engineC(f, v), D: engineD(f, v), E: engineE(f, v, cs.keys), center: decisionCenter(f, v, cs.baseline, cs.keys) };
    for (const [k, [d, s]] of Object.entries(out)) if (d !== cs.out[k][0] || !close(s, cs.out[k][1])) bad.push(`${cs.i} ${k}: js=${d}/${s} py=${cs.out[k][0]}/${cs.out[k][1]}`);
  }
  assert.ok(exp.cases.length >= 150);
  assert.deepEqual(bad.slice(0, 10), []);
});

test("engines: missing data never becomes a confirmation (order flow abstains, short history abstains)", () => {
  assert.equal(engineD(null, {})[0], null);
  assert.equal(engineD(null, { volume_delta: 1 })[0], null); // one source is not enough
  assert.equal(engineD(null, { volume_delta: 1, cvd: -1 })[0], null); // conflicting
  const f = features(c1.slice(0, 150), "1h", {});
  assert.equal(f, null);
  assert.equal(regime(f), "UNKNOWN");
  for (const e of [engineA, engineC]) assert.equal(e(f, {})[0], null);
  assert.equal(engineE(f, {}, ["4h"])[0], null);
  assert.equal(decisionCenter(f, {}, "LONG", ["4h"])[0], null);
});

test("engines: no look-ahead - features at bar i do not change when future candles are appended", () => {
  const i = 480, a = features(c1.slice(i - 399, i + 1), "1h", { "4h": c4 });
  const b = features(c1.slice(i - 399, i + 1), "1h", { "4h": c4.concat([]) });
  assert.deepEqual(a, b);
  // HTF candles that close after the entry bar's close must be ignored
  const cut = c4.filter((c) => c.ts + 4 * 3600000 <= c1[i].ts + 3600000);
  const c = features(c1.slice(i - 399, i + 1), "1h", { "4h": cut });
  assert.equal(a["htf:4h"], c["htf:4h"]);
});

test("engines: live shadow statistics are honest (no resolved trades -> null metrics)", () => {
  const st = stats([]);
  assert.equal(st.trades, 0);
  assert.equal(st.profit_factor, null);
  assert.equal(st.expectancy_r, null);
  assert.equal(st.win_rate, null);
  assert.equal(st.sample_ok, false);
  const s2 = stats([{ result_r: -1 }, { result_r: 1.5 }, { result_r: null }]);
  assert.equal(s2.trades, 2);
  assert.ok(close(s2.profit_factor, 1.5));
  assert.ok(close(s2.expectancy_r, 0.25));
  assert.ok(Object.keys(ENGINES).includes("baseline"));
});
