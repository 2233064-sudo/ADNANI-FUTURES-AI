import test from "node:test";
import assert from "node:assert/strict";
import { positionPlan, alertUsage, coinPicker, activeUniverseSymbols } from "../src/market.js";
import { adminKeyboard, BUTTONS } from "../src/keyboards.js";

const sig = { entry: 100, stop_loss: 98 };

test("position size risks exactly the configured % (capped at 1%)", () => {
  const p = positionPlan(sig, 1000, 1, null);
  assert.equal(p.riskUsd, 10); assert.equal(p.qty, 5); assert.equal(p.notional, 500);
  assert.equal(p.stopPct, 0.02); assert.equal(p.minLev, 0.5); assert.equal(p.safeLev, 35);
  const capped = positionPlan(sig, 1000, 5, null);
  assert.equal(capped.riskUsd, 10, "risk can never exceed 1%");
});

test("lot rounding never increases risk; tiny accounts are flagged", () => {
  const p = positionPlan(sig, 1000, 1, { mult: 0.3, lot: 1, maxLev: 20 });
  assert.equal(p.lots, 16); assert.ok(Math.abs(p.qty - 4.8) < 1e-9); assert.ok(p.riskUsd <= 10);
  assert.equal(p.safeLev, 20, "capped at the exchange max leverage");
  const small = positionPlan(sig, 10, 1, { mult: 1, lot: 1 });
  assert.equal(small.tooSmall, true);
  assert.equal(positionPlan({ entry: 100, stop_loss: 100 }, 1000, 1, null), null);
  assert.equal(positionPlan(sig, 0, 1, null), null);
});

test("short signals size by absolute stop distance", () => {
  const p = positionPlan({ entry: 50, stop_loss: 51 }, 2000, 1, null);
  assert.equal(p.riskUsd, 20); assert.equal(p.qty, 20);
});

test("new tools are on the keyboard and mapped", () => {
  const flat = adminKeyboard().keyboard.flat().map((b) => b.text);
  for (const b of ["🌐 نمای بازار", "🔬 تحلیل ارز", "🔔 هشدار قیمت", "🧮 حجم پوزیشن"]) {
    assert.ok(flat.includes(b), b); assert.ok(BUTTONS[b], b);
  }
  assert.ok(alertUsage().includes("/alert BTC 50000"));
  const pk = coinPicker(["XBTUSDTM", "ETHUSDTM"], "af:c:");
  assert.deepEqual(pk.inline_keyboard[0].map((b) => b.text), ["BTC", "ETH"]);
  for (const b of pk.inline_keyboard.flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
});


test("market and coin analysis use the persisted active universe, capped at 50", () => {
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

test("coin picker can expose all 50 active symbols within Telegram callback limits", () => {
  const symbols = Array.from({ length: 50 }, (_, i) => `COIN${i}USDTM`);
  const picker = coinPicker(symbols, "af:c:");
  assert.equal(picker.inline_keyboard.flat().length, 50);
  assert.ok(picker.inline_keyboard.every((row) => row.length <= 4));
  for (const button of picker.inline_keyboard.flat()) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
});
