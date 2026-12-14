import { test } from "node:test";
import assert from "node:assert/strict";
import { signalCard, signalUpdateCard, esc, tsTehran } from "../src/format.js";
import { parse } from "../src/telegram.js";
import { adminKeyboard, userKeyboard, BUTTONS } from "../src/keyboards.js";

const sig = { id: "ADN-T-1", symbol: "XBTUSDTM", timeframe: "1h", direction: "LONG", entry: 100, stop_loss: 98, tp1: 103, tp2: 106, rr: 1.5, setup_score: 55.55, quality: "B",
  confidence: { validated: false, n: 3 }, risk: { lots: 5, risk_pct: 1, equity: 10000, net_rr_blended: 1.3 }, bar_time: Date.UTC(2026, 11, 14, 12),
  filters: [{ name: "EMA", name_fa: "روند <EMA>", status: "OK", directional: true, vote: 1, contribution: 3, reason: "a<b & c" }, { name: "RSI", name_fa: "RSI", status: "OK", directional: true, vote: -1, contribution: -1, reason: "x" }] };

test("signal card: required header, levels, Tehran time, HTML-escaped", () => {
  const c = signalCard(sig);
  assert.ok(c.startsWith("<b>🟢 LONG ⬆️  XBTUSDTM · 1H</b>"));
  for (const k of ["Entry: <code>100</code>", "Stop Loss: <code>98</code>", "TP1: <code>103</code>", "TP2: <code>106</code>", "1:1.50", "Not validated", "۳ از ۳۰", "15:30 تهران", "12:00 UTC", "ADN-T-1"]) assert.ok(c.includes(k), k);
  assert.ok(c.includes("روند &lt;EMA&gt;: a&lt;b &amp; c"));
  assert.ok(!/<(?!\/?(b|i|code)>)/.test(c), "only b/i/code tags");
  assert.ok(c.includes("1 موافق / 1 مخالف"));
  assert.equal(esc("<x&>"), "&lt;x&amp;&gt;");
  assert.equal(tsTehran(Date.UTC(2026, 0, 1, 0, 0)), "2026-01-01 03:30");
  assert.ok(signalUpdateCard({ ...sig, status: "SL", result_r: -1 }).includes("-1.00R"));
});

test("keyboards: every engine button routes to a command; feature gating", () => {
  for (const row of adminKeyboard().keyboard) for (const b of row) if (BUTTONS[b.text]) assert.equal(parse(b.text)[0], BUTTONS[b.text][0]);
  assert.equal(parse("📊 بررسی سیگنال‌ها")[0], "signals"); // old button still works
  assert.equal(parse("⚙ تنظیمات")[0], "settings"); // without emoji variation selector
  const none = userKeyboard(new Set()).keyboard.flat().map((b) => b.text);
  assert.deepEqual(none, ["👤 اشتراک من", "💎 طرح‌ها", "🆘 راهنما"]);
  const u = userKeyboard(new Set(["signals"])).keyboard.flat().map((b) => b.text);
  assert.ok(u.includes("📌 سیگنال‌های فعال") && !u.includes("🎛 فیلترها"));
});

test("signal list brief + detail button", async () => {
  const { signalBrief, detailButton } = await import("../src/format.js");
  const b = signalBrief({ ...sig, status: "ACTIVE" });
  assert.ok(b.includes("🟢 <b>LONG XBTUSDTM · 1H</b> — فعال") && b.includes("ورود <code>100</code>") && b.includes("15:30 تهران"));
  const btn = detailButton(sig);
  assert.equal(btn.callback_data, "af:s:ADN-T-1");
  assert.ok(new TextEncoder().encode("af:s:ADN-XBT-1H-2612141200-SD035").length <= 64);
});
