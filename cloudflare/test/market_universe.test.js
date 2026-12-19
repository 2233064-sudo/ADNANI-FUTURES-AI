import test from "node:test";
import assert from "node:assert/strict";
import { activeUniverseSymbols, coinPicker } from "../src/market.js";

test("market symbols prefer the persisted active universe and cap it at 50", () => {
  const fallback = ["BTCUSDTM", "ETHUSDTM"];
  const active = Array.from({ length: 55 }, (_, i) => `COIN${i}USDTM`);
  active.push("COIN0USDTM", "NOT-A-FUTURES-SYMBOL");
  const selected = activeUniverseSymbols(fallback, { symbols: active });
  assert.equal(selected.length, 50);
  assert.equal(selected[0], "COIN0USDTM");
  assert.equal(new Set(selected).size, 50);
  assert.deepEqual(activeUniverseSymbols(fallback, null), fallback);
  assert.deepEqual(activeUniverseSymbols(fallback, { symbols: [] }), fallback);
});

test("coin picker exposes all 50 symbols within Telegram callback limits", () => {
  const symbols = Array.from({ length: 50 }, (_, i) => `COIN${i}USDTM`);
  const picker = coinPicker(symbols, "af:c:");
  assert.equal(picker.inline_keyboard.flat().length, 50);
  assert.ok(picker.inline_keyboard.every((row) => row.length <= 4));
  for (const button of picker.inline_keyboard.flat()) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
});
