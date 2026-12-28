import test from "node:test";
import assert from "node:assert/strict";
import { ExchangeError, normalizeFundingHistory } from "../src/kucoin.js";

const H = 60 * 60 * 1000;

test("KuCoin null funding data means no funding events in the interval", () => {
  assert.deepEqual(normalizeFundingHistory(null, 0, 8 * H), []);
});

test("KuCoin empty funding array remains an empty history", () => {
  assert.deepEqual(normalizeFundingHistory([], 0, 8 * H), []);
});

test("KuCoin funding rows still validate and normalize", () => {
  assert.deepEqual(
    normalizeFundingHistory([{ symbol: "BANKUSDTM", timepoint: H, fundingRate: "0.0001" }], 0, 2 * H),
    [[H, 0.0001]]
  );
});

test("Unknown or missing funding payloads remain rejected", () => {
  assert.throws(() => normalizeFundingHistory(undefined, 0, 8 * H), ExchangeError);
  assert.throws(() => normalizeFundingHistory({ list: [] }, 0, 8 * H), ExchangeError);
});
