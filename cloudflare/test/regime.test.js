import test from "node:test";
import assert from "node:assert/strict";
import { adx, bollingerWidth, classifyRegime, rsiSlope } from "../src/regime.js";

function trend(n = 60) {
  const closes = Array.from({ length: n }, (_, i) => 100 + i);
  return { closes, highs: closes.map((c) => c + 1.5), lows: closes.map((c) => c + 0.5) };
}

test("ADX uses standard Wilder warm-up and separates direction from strength", () => {
  const { highs, lows, closes } = trend();
  const [plusDi, minusDi, values] = adx(highs, lows, closes, 14);
  assert.ok(values.slice(0, 27).every((v) => v === null));
  assert.ok(Math.abs(values[27] - 100) < 1e-10);
  assert.ok(Math.abs(values.at(-1) - 100) < 1e-10);
  assert.equal(plusDi[13], null);
  assert.ok(Math.abs(plusDi[14] - 40) < 1e-10);
  assert.ok(Math.abs(minusDi[14]) < 1e-10);
  assert.ok(plusDi.at(-1) > minusDi.at(-1));
});

test("ADX flat market is zero after warm-up", () => {
  const closes = Array(40).fill(100), highs = Array(40).fill(100.5), lows = Array(40).fill(99.5);
  const [, , values] = adx(highs, lows, closes, 14);
  assert.ok(Math.abs(values.at(-1)) < 1e-10);
});

test("ADX rejects mismatched inputs and bad period", () => {
  assert.throws(() => adx([1, 2], [0], [0, 1], 2));
  assert.throws(() => adx([1], [0], [0], 0));
  assert.throws(() => adx([1], [0], [0], 1.5));
});

test("Bollinger width is aligned, normalized and zero for constant prices", () => {
  assert.ok(bollingerWidth(Array(19).fill(100), 20).every((v) => v === null));
  assert.ok(Math.abs(bollingerWidth(Array(25).fill(100), 20).at(-1)) < 1e-10);
  assert.ok(bollingerWidth(Array.from({ length: 25 }, (_, i) => 100 + i), 20).at(-1) > 0);
  assert.throws(() => bollingerWidth(Array(25).fill(100), 1.5));
});

test("RSI slope is the difference of closed RSI values", () => {
  const closes = [100, 99, 101, 98, 102, 100, 104, 101, 106, 103, 109, 105, 112, 108, 116, 111, 120, 115, 124, 119];
  const slope = rsiSlope(closes, 5, 1);
  assert.ok(slope.slice(0, 6).every((v) => v === null));
  assert.notEqual(slope.at(-1), null);
  assert.ok(Number.isFinite(slope.at(-1)));
  assert.throws(() => rsiSlope(closes, 5, 1.5));
});

test("regime classifier has explicit neutral band and rejects non-numeric inputs", () => {
  for (const [value, expected] of [[null, "unknown"], [NaN, "unknown"], ["bad", "unknown"], [true, "unknown"], [19.9, "range"], [20, "transition"], [22.5, "transition"], [25, "transition"], [25.1, "trend"]]) {
    assert.equal(classifyRegime(value), expected);
  }
  assert.throws(() => classifyRegime(22, 25, 20));
  assert.throws(() => classifyRegime(22, "20", 25));
});
