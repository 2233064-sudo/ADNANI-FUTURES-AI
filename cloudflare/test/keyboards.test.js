import test from "node:test";
import assert from "node:assert/strict";
import { adminKeyboard, BUTTONS } from "../src/keyboards.js";

test("admin home keyboard stays compact while preserving the main operational controls", () => {
  const keyboard = adminKeyboard();
  const labels = keyboard.keyboard.flat().map((button) => button.text);
  assert.ok(keyboard.keyboard.length <= 12, "admin home must not grow into a long scrolling menu");
  for (const label of [
    "📡 وضعیت رصد", "🔎 اسکن اکنون", "📊 بررسی سیگنال‌ها", "📌 سیگنال‌های فعال",
    "🧹 پاک‌سازی سیگنال‌ها", "🎛 فیلترها", "⚙️ تنظیمات",
    "🎯 استراتژی الگو", "🧭 موتور چندتایم‌فریمی",
    "🤖 تمام ربات تلگرام در اختیار AI", "🖥 داشبورد",
    "👥 کاربران", "🛂 درخواست‌ها", "💎 تعرفه‌ها", "📣 ارسال پیام",
  ]) assert.ok(labels.includes(label), label);
  assert.equal(keyboard.is_persistent, true);
  assert.equal(keyboard.resize_keyboard, true);
  assert.equal(keyboard.input_field_placeholder, "یک گزینه از منوی ADNANI انتخاب کنید");
});

test("full bot AI takeover button is visible and legacy council label remains routable", () => {
  assert.deepEqual(BUTTONS["🤖 تمام ربات تلگرام در اختیار AI"], ["ai"]);
  assert.deepEqual(BUTTONS["🧠 شورای پژوهشی هوش مصنوعی"], ["ai"]);
});

test("advanced research controls remain routable even though they are not on the home keyboard", () => {
  assert.deepEqual(BUTTONS["🎚 تنظیمات MTF"], ["mtf", ["filters"]]);
  assert.deepEqual(BUTTONS["🧪 شروع Shadow MTF"], ["mtf", ["shadow", "start"]]);
  assert.deepEqual(BUTTONS["📊 گزارش Shadow MTF"], ["mtf", ["shadow"]]);
  assert.deepEqual(BUTTONS["⏹ توقف Shadow MTF"], ["mtf", ["shadow", "off"]]);
  assert.deepEqual(BUTTONS["🧪 شروع بک‌تست ۵m"], ["pattern", ["backtest", "start", "5m"]]);
  assert.deepEqual(BUTTONS["📊 وضعیت بک‌تست الگو"], ["pattern", ["backtest", "status"]]);
  assert.deepEqual(BUTTONS["↩️ بازگشت به حالت قبل"], ["pattern_restore"]);
});

test("admin keyboard exposes safe signal archive entry", () => {
  assert.deepEqual(BUTTONS["🧹 پاک‌سازی سیگنال‌ها"], ["cleanup"]);
  assert.equal(BUTTONS["📊 بررسی سیگنال‌ها"], undefined, "signal dashboard button must reach the legacy graphical UI");
  assert.deepEqual(BUTTONS["📊 سیگنال‌ها"], ["signals"], "older keyboard labels remain compatible");
});
