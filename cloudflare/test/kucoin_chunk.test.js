import test from "node:test";
import assert from "node:assert/strict";
import { KuCoin, KLINE_PAGE, tfMs, assertCandleCoverage, selectTopUsdtmContracts } from "../src/kucoin.js";

test("klinesChunk returns a resumable cursor after its page budget", async () => {
  const start = 1_700_000_000_000;
  const step = tfMs("5m");
  const rows = Array.from({ length: KLINE_PAGE }, (_, i) => {
    const ts = start + i * step;
    const price = 100 + i / 100;
    return [ts, price, price + 0.1, price - 0.1, price, 10, 1000];
  });
  const client = new KuCoin(async () => ({
    status: 200,
    headers: { get: () => null },
    json: async () => ({ code: "200000", data: rows }),
  }), "https://unit.test");

  const result = await client.klinesChunk("XBTUSDTM", "5m", start, start + step * 4999, {
    closedOnly: false, maxPages: 1,
  });

  assert.equal(result.candles.length, KLINE_PAGE);
  assert.equal(result.pages, 1);
  assert.equal(result.done, false);
  assert.equal(result.nextStart, start + step * KLINE_PAGE);
  assert.equal(client.calls, 1);
});

test('dynamic universe selects only open USDT-settled perpetuals by turnover', () => {
  const contracts = [
    { symbol: 'XBTUSDTM', status: 'Open', quoteCurrency: 'USDT', settleCurrency: 'USDT', turnoverOf24h: 100 },
    { symbol: 'ETHUSDTM', status: 'Open', quoteCurrency: 'USDT', settleCurrency: 'USDT', turnoverOf24h: 200 },
    { symbol: 'BTCUSDM', status: 'Open', quoteCurrency: 'USD', settleCurrency: 'XBT', turnoverOf24h: 999 },
    { symbol: 'OLDUSDTM', status: 'Closed', quoteCurrency: 'USDT', settleCurrency: 'USDT', turnoverOf24h: 9999 },
    { symbol: 'ZEROUSDTM', status: 'Open', quoteCurrency: 'USDT', settleCurrency: 'USDT', turnoverOf24h: 0 },
  ];
  assert.deepEqual(selectTopUsdtmContracts(contracts, 2).map(x => x.symbol), ['ETHUSDTM', 'XBTUSDTM']);
  assert.throws(() => selectTopUsdtmContracts({}, 5), /invalid active contracts/);
});

test("historical candidate selection excludes contracts listed after the backtest start and unknown dates", () => {
  const start = 1_700_000_000_000;
  const rows = [
    { symbol: "OLDERUSDTM", status: "Open", quoteCurrency: "USDT", settleCurrency: "USDT", turnoverOf24h: 100, firstOpenDate: start - 1 },
    { symbol: "NEWERUSDTM", status: "Open", quoteCurrency: "USDT", settleCurrency: "USDT", turnoverOf24h: 999, firstOpenDate: start + 1 },
    { symbol: "UNKNOWNUSDTM", status: "Open", quoteCurrency: "USDT", settleCurrency: "USDT", turnoverOf24h: 500 },
    { symbol: "NULLDATEUSDTM", status: "Open", quoteCurrency: "USDT", settleCurrency: "USDT", turnoverOf24h: 400, firstOpenDate: null },
    { symbol: "BLANKDATEUSDTM", status: "Open", quoteCurrency: "USDT", settleCurrency: "USDT", turnoverOf24h: 300, firstOpenDate: "" },
  ];
  assert.deepEqual(selectTopUsdtmContracts(rows, 10, start).map(x => x.symbol), ["OLDERUSDTM"]);
  assert.throws(() => selectTopUsdtmContracts(rows, 10, NaN), /earliestStartMs/);
});

test("4h candle coverage requires every expected timestamp including both boundaries", () => {
  const step = tfMs("4h");
  const start = Math.floor(1_700_000_000_000 / step) * step;
  const candles = Array.from({ length: 5 }, (_, i) => ({ ts: start + i * step }));
  assert.deepEqual(assertCandleCoverage(candles, "4h", start, start + 4 * step), {
    candles: 5, first_ts: start, last_ts: start + 4 * step,
  });
  assert.throws(() => assertCandleCoverage(candles.slice(1), "4h", start, start + 4 * step), /incomplete 4h candle coverage/);
  assert.throws(() => assertCandleCoverage(candles.slice(0, 4), "4h", start, start + 4 * step), /incomplete 4h candle coverage/);
  assert.throws(() => assertCandleCoverage([candles[0], candles[1], candles[3], candles[4]], "4h", start, start + 4 * step), /incomplete 4h candle coverage/);
  assert.throws(() => assertCandleCoverage(candles, "4h", start + 1, start + 4 * step), /invalid expected candle coverage range/);
});
