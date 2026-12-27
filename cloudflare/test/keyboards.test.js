import test from "node:test";
import assert from "node:assert/strict";
import { adminKeyboard, BUTTONS } from "../src/keyboards.js";

test("admin keyboard exposes safe signal archive entry", () => {
  const keyboard = adminKeyboard();
  const labels = keyboard.keyboard.flat().map((button) => button.text);
  assert.ok(labels.includes("🧹 پاک‌سازی سیگنال‌ها"));
  assert.deepEqual(BUTTONS["🧹 پاک‌سازی سیگنال‌ها"], ["signals"]);
  assert.equal(keyboard.is_persistent, true);
  assert.equal(keyboard.input_field_placeholder, "یک گزینه از منوی ADNANI انتخاب کنید");
});

test("admin keyboard exposes MTF strategy controls without replacing existing tools", () => {
  const keyboard = adminKeyboard();
  const labels = keyboard.keyboard.flat().map((button) => button.text);
  assert.ok(labels.includes("🧭 موتور چندتایم‌فریمی"));
  assert.deepEqual(BUTTONS["🧭 موتور چندتایم‌فریمی"], ["mtf"]);
  assert.deepEqual(BUTTONS["↩️ بازگشت به حالت قبل"], ["pattern_restore"]);
  assert.ok(labels.includes("🎯 استراتژی الگو"));
});
