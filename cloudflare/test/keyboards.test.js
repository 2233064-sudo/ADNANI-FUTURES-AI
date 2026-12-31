import test from "node:test";
import assert from "node:assert/strict";
import { adminKeyboard, BUTTONS } from "../src/keyboards.js";

test("admin keyboard exposes safe signal archive entry", () => {
  const keyboard = adminKeyboard();
  const labels = keyboard.keyboard.flat().map((button) => button.text);
  assert.ok(labels.includes("🧹 پاک‌سازی سیگنال‌ها"));
  assert.deepEqual(BUTTONS["🧹 پاک‌سازی سیگنال‌ها"], ["cleanup"]);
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


test("admin keyboard exposes the AI Council entry without removing the existing research button", () => {
  const keyboard = adminKeyboard();
  const labels = keyboard.keyboard.flat().map((button) => button.text);
  assert.ok(labels.includes("🧠 شورای پژوهشی هوش مصنوعی"));
  assert.ok(labels.includes("🤖 تمام ربات تلگرام در اختیار AI"));
  assert.deepEqual(BUTTONS["🤖 تمام ربات تلگرام در اختیار AI"], ["ai"]);
});

test("admin keyboard routes MTF Shadow controls to the safe MTF research commands", () => {
  const keyboard = adminKeyboard();
  const labels = keyboard.keyboard.flat().map((button) => button.text);
  assert.ok(labels.includes("🧪 شروع Shadow MTF"));
  assert.ok(labels.includes("📊 گزارش Shadow MTF"));
  assert.ok(labels.includes("⏹ توقف Shadow MTF"));
  assert.deepEqual(BUTTONS["🧪 شروع Shadow MTF"], ["mtf", ["shadow", "start"]]);
  assert.deepEqual(BUTTONS["📊 گزارش Shadow MTF"], ["mtf", ["shadow"]]);
  assert.deepEqual(BUTTONS["⏹ توقف Shadow MTF"], ["mtf", ["shadow", "off"]]);
});
