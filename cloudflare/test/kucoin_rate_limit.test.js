import test from "node:test";
import assert from "node:assert/strict";
import { KuCoin } from "../src/kucoin.js";

test("KuCoin serializes concurrent public requests and enforces a minimum interval", async () => {
  const starts = [];
  const fetcher = async () => {
    starts.push(Date.now());
    return {
      status: 200,
      headers: new Headers(),
      async json() { return { code: "200000", data: { ok: true } }; },
    };
  };
  const kc = new KuCoin(fetcher, "https://example.invalid");
  kc.requestIntervalMs = 15; // keep the test quick; production default is 300ms
  await Promise.all([kc.get("/one"), kc.get("/two"), kc.get("/three")]);
  assert.equal(starts.length, 3);
  assert.ok(starts[1] - starts[0] >= 12);
  assert.ok(starts[2] - starts[1] >= 12);
  assert.equal(kc.calls, 3);
  assert.equal(new KuCoin(fetcher).requestIntervalMs, 300);
});
