import test from "node:test";
import assert from "node:assert/strict";
import { ExchangeError, normalizeFundingHistory } from "../src/kucoin.js";

const H = 60 * 60 * 1000;

test("funding history accepts valid rows, deduplicates exact repeats and sorts timestamps", () => {
  const rows = [
    { symbol: "XBTUSDTM", timepoint: 8 * H, fundingRate: "0.0001" },
    { symbol: "XBTUSDTM", timepoint: 0, fundingRate: -0.0002 },
    { symbol: "XBTUSDTM", timepoint: 8 * H, fundingRate: 0.0001 },
  ];
  assert.deepEqual(normalizeFundingHistory(rows, 0, 8 * H), [
    [0, -0.0002],
    [8 * H, 0.0001],
  ]);
});

test("funding history rejects missing rate/timepoint rather than introducing NaN", () => {
  assert.throws(
    () => normalizeFundingHistory([{ symbol: "XBTUSDTM", timepoint: 8 * H }], 0, 8 * H),
    (error) => error instanceof ExchangeError && /incomplete funding history row/.test(error.message),
  );
  assert.throws(
    () => normalizeFundingHistory([{ symbol: "XBTUSDTM", fundingRate: 0.0001 }], 0, 8 * H),
    /incomplete funding history row/,
  );
  assert.throws(
    () => normalizeFundingHistory([{ timepoint: " ", fundingRate: 0.0001 }], 0, 8 * H),
    /incomplete funding history row/,
  );
  assert.throws(
    () => normalizeFundingHistory([{ timepoint: 8 * H, fundingRate: "" }], 0, 8 * H),
    /incomplete funding history row/,
  );
});

test("funding history rejects invalid, out-of-range and conflicting rows", () => {
  assert.deepEqual(normalizeFundingHistory(null, 0, 8 * H), []);
  assert.throws(() => normalizeFundingHistory({ list: [] }, 0, 8 * H), /invalid funding history response/);
  assert.throws(() => normalizeFundingHistory([{ timepoint: 9 * H, fundingRate: 0.1 }], 0, 8 * H), /invalid funding history timestamp or rate/);
  assert.throws(() => normalizeFundingHistory([{ timepoint: 1, fundingRate: "not-a-rate" }], 0, 8 * H), /invalid funding history timestamp or rate/);
  assert.throws(() => normalizeFundingHistory([
    { timepoint: H, fundingRate: 0.0001 },
    { timepoint: H, fundingRate: 0.0002 },
  ], 0, 8 * H), /conflicting funding rates/);
});
