import test from "node:test";
import assert from "node:assert/strict";
import { selectUniverse } from "../src/service.js";

const contract = (symbol, turnover, overrides = {}) => ({
  symbol,
  status: "Open",
  quoteCurrency: "USDT",
  settleCurrency: "USDT",
  marketType: "CRYPTO",
  marketStage: "NORMAL",
  expireDate: null,
  turnoverOf24h: turnover,
  ...overrides,
});

test("selects 50 active USDT-M contracts, preserving configured symbols first", () => {
  const preferred = ["XBTUSDTM", "ETHUSDTM", "SOLUSDTM"];
  const contracts = [
    ...preferred.map((s, i) => contract(s, 100 - i)),
    ...Array.from({ length: 60 }, (_, i) => contract(`COIN${String(i).padStart(2, "0")}USDTM`, i + 1)),
  ];
  const selected = selectUniverse(contracts, preferred, 50);
  assert.equal(selected.length, 50);
  assert.deepEqual(selected.slice(0, 3), preferred);
  assert.equal(new Set(selected).size, 50);
  assert.ok(selected.includes("COIN59USDTM"));
  assert.ok(!selected.includes("COIN00USDTM"));
});

test("rejects closed, pre-market, expired, non-crypto, non-USDT and zero-turnover contracts", () => {
  const rows = [
    contract("GOODUSDTM", 100),
    contract("CLOSEDUSDTM", 900, { status: "Closed" }),
    contract("PREUSDTM", 800, { marketStage: "PRE_MARKET" }),
    contract("EXPIREDUSDTM", 700, { expireDate: 123 }),
    contract("STOCKUSDTM", 600, { marketType: "STOCK" }),
    contract("USDCUSDTM", 500, { quoteCurrency: "USDC" }),
    contract("EMPTYUSDTM", 0),
    contract("BADUSDTM", "not-a-number"),
  ];
  assert.deepEqual(selectUniverse(rows, [], 50), ["GOODUSDTM"]);
});

test("configured symbols are deduplicated and invalid configured entries are not forced in", () => {
  const rows = [contract("XBTUSDTM", 10), contract("ETHUSDTM", 20), contract("SOLUSDTM", 30)];
  assert.deepEqual(
    selectUniverse(rows, ["xbtusdtm", "XBTUSDTM", "MISSINGUSDTM"], 3),
    ["XBTUSDTM", "SOLUSDTM", "ETHUSDTM"],
  );
});

test("limits the resolved universe to requested capacity", () => {
  const rows = Array.from({ length: 70 }, (_, i) => contract(`ASSET${String(i).padStart(2, "0")}USDTM`, i + 1));
  assert.equal(selectUniverse(rows, [], 50).length, 50);
});

test("supports KuCoin active-list records with omitted status and derived turnover", () => {
  const row = contract("BTCUSDTM", 0, { status: undefined, turnoverOf24h: undefined, volumeOf24h: 250, markPrice: 40000 });
  assert.deepEqual(selectUniverse([row], [], 50), ["BTCUSDTM"]);
});

test("MTF universe is capped at 75 liquid eligible contracts", () => {
  const rows = Array.from({ length: 137 }, (_, i) => contract(`ASSET${String(i).padStart(3, "0")}USDTM`, i + 1));
  const selected = selectUniverse(rows, [], 75);
  assert.equal(selected.length, 75);
  assert.equal(new Set(selected).size, 75);
  assert.ok(selected.includes("ASSET136USDTM"));
  assert.ok(!selected.includes("ASSET061USDTM"));
});


test("unchanged active universe is not rewritten on every cron tick", async () => {
  const { shouldRefreshUniverse } = await import("../src/service.js");
  const current = { symbols: ["BTCUSDTM", "ETHUSDTM"], updated_at: 1000000 };
  assert.equal(shouldRefreshUniverse(current, ["ETHUSDTM", "BTCUSDTM"], 1100000), false,
    "turnover order changes must not force a D1 write when membership is unchanged");
  assert.equal(shouldRefreshUniverse(current, ["BTCUSDTM", "SOLUSDTM"], 1100000), true,
    "membership changes must be persisted immediately");
  assert.equal(shouldRefreshUniverse(current, ["BTCUSDTM", "ETHUSDTM"], 1300000), true,
    "the unchanged universe is refreshed at the bounded five-minute interval");
});

test("universe refresh handles numeric and ISO D1 timestamps", async () => {
  const { shouldRefreshUniverse } = await import("../src/service.js");
  const symbols = ["BTCUSDTM"];
  assert.equal(shouldRefreshUniverse({ symbols, updated_at: 1000000 }, symbols, 1100000), false);
  assert.equal(shouldRefreshUniverse({ symbols, updated_at: new Date(1000000).toISOString() }, symbols, 1100000), false);
  assert.equal(shouldRefreshUniverse({ symbols, updated_at: "invalid" }, symbols, 1100000), true);
});
