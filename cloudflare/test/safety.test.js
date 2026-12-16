// Static safety checks: the Worker must stay research-only and validate every external funding row.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const sources = [
  ...readdirSync(join(root, "src")).filter((f) => f.endsWith(".js") && !f.endsWith(".gen.js")).map((f) => join(root, "src", f)),
  ...readdirSync(join(root, "web")).filter((f) => f.endsWith(".js")).map((f) => join(root, "web", f)),
];

test("no exchange order, withdrawal or signed-request code exists in the Worker or dashboard", () => {
  const forbidden = [/\/api\/v1\/orders/i, /\/api\/v1\/stopOrders/i, /\/api\/v1\/withdrawals/i, /\/api\/v1\/transfer/i, /KC-API-SIGN/i, /KC-API-KEY/i, /api_secret/i, /passphrase/i];
  for (const f of sources) {
    const code = readFileSync(f, "utf8");
    for (const re of forbidden) assert.ok(!re.test(code), `${f} contains forbidden trading pattern ${re}`);
  }
});

test("KuCoin client only issues GET requests", () => {
  const code = readFileSync(join(root, "src", "kucoin.js"), "utf8");
  assert.ok(!/method:\s*["'](POST|PUT|DELETE|PATCH)["']/i.test(code));
});

test("browser backtest validates funding history with the shared normalizer", () => {
  const code = readFileSync(join(root, "web", "bt-worker.js"), "utf8");
  assert.match(code, /normalizeFundingHistory\(/);
  assert.ok(!/funding\.set\(Number\(r\.timepoint\)/.test(code), "raw unvalidated funding rows must not be used");
});
