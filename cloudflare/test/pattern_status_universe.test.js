import test from "node:test";
import assert from "node:assert/strict";
import { patternStatusSymbols } from "../src/pattern_mode.js";

test("pattern status follows the active dynamic universe and caps it at 50 valid unique symbols", () => {
  const active = ["XBTUSDTM", "ETHUSDTM", "XBTUSDTM", "NOT-A-SYMBOL", ...Array.from({ length: 55 }, (_, i) => "COIN" + String(i + 1).padStart(2, "0") + "USDTM")];
  const symbols = patternStatusSymbols(["OLDUSDTM"], { symbols: active });
  assert.equal(symbols.length, 50);
  assert.equal(symbols[0], "XBTUSDTM");
  assert.equal(symbols[1], "ETHUSDTM");
  assert.equal(new Set(symbols).size, 50);
  assert.ok(!symbols.includes("NOT-A-SYMBOL"));
});

test("pattern status falls back to configured symbols when no valid active universe exists", () => {
  assert.deepEqual(patternStatusSymbols(["XBTUSDTM", "ETHUSDTM"], null), ["XBTUSDTM", "ETHUSDTM"]);
  assert.deepEqual(patternStatusSymbols(["XBTUSDTM"], { symbols: ["bad"] }), ["XBTUSDTM"]);
});