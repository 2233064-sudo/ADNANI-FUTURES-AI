import test from "node:test";
import assert from "node:assert/strict";
import { KuCoin, KLINE_PAGE, tfMs } from "../src/kucoin.js";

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

import { selectTopUsdtmContracts } from '../src/kucoin.js';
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
