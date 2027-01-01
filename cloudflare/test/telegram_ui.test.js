import { test } from "node:test";
import assert from "node:assert/strict";
import { signalCard, signalUpdateCard, esc, tsTehran } from "../src/format.js";
import { parse, telegramPlainText } from "../src/telegram.js";
import { adminKeyboard, userKeyboard, BUTTONS } from "../src/keyboards.js";
import { announceUiUpgrade, KB_VERSION, USER_BOT_COMMANDS, ADMIN_BOT_COMMANDS } from "../src/telegram.js";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";

const sig = { id: "ADN-T-1", symbol: "XBTUSDTM", timeframe: "1h", direction: "LONG", entry: 100, stop_loss: 98, tp1: 103, tp2: 106, rr: 1.5, setup_score: 55.55, quality: "B",
  confidence: { validated: false, n: 3 }, risk: { lots: 5, risk_pct: 1, equity: 10000, net_rr_blended: 1.3 }, bar_time: Date.UTC(2026, 11, 14, 12),
  filters: [{ name: "EMA", name_fa: "روند <EMA>", status: "OK", directional: true, vote: 1, contribution: 3, reason: "a<b & c" }, { name: "RSI", name_fa: "RSI", status: "OK", directional: true, vote: -1, contribution: -1, reason: "x" }] };


test("malformed Telegram HTML has a safe readable plain-text fallback", () => {
  assert.equal(telegramPlainText("<b>گزارش</b>\n<code>x=1</code> &amp; <unknown>tag</unknown>"), "گزارش\nx=1 & tag");
  assert.equal(telegramPlainText("متن عادی = بدون تغییر"), "متن عادی = بدون تغییر");
});

test("Telegram visual status meter stays bounded and handles empty totals", async () => {
  const { visualMeter } = await import("../src/telegram.js");
  assert.equal(visualMeter(0, 10), "▱▱▱▱▱▱▱▱▱▱");
  assert.equal(visualMeter(5, 10), "▰▰▰▰▰▱▱▱▱▱");
  assert.equal(visualMeter(20, 10), "▰▰▰▰▰▰▰▰▰▰");
  assert.equal(visualMeter(0, 0), "▱▱▱▱▱▱▱▱▱▱");
});

test("signal card: required header, levels, Tehran time, HTML-escaped", () => {
  const c = signalCard(sig);
  assert.ok(c.startsWith("<b>🟢 LONG ⬆️  BTC-USDT · 1H</b>"));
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
  assert.equal(parse("📊 بررسی سیگنال‌ها")[0], ""); // preserve the legacy graphical dashboard handler
  assert.equal(parse("📊 سیگنال‌ها")[0], "signals"); // older keyboard label is routed back to the legacy UI by handleUpdate
  assert.deepEqual(parse("🧹 پاک‌سازی سیگنال‌ها"), ["cleanup", []]); // opens safe archive preview directly
  assert.equal(parse("⚙ تنظیمات")[0], "settings"); // without emoji variation selector
  assert.equal(parse("🎯 استراتژی الگو")[0], "pattern");
  assert.equal(parse("↩️ بازگشت به حالت قبل")[0], "pattern_restore");
  assert.deepEqual(parse("/pattern backtest start"), ["pattern", ["backtest", "start"]]);
  const none = userKeyboard(new Set()).keyboard.flat().map((b) => b.text);
  assert.deepEqual(none, ["👤 اشتراک من", "💎 طرح‌ها", "🆘 راهنما"]);
  const u = userKeyboard(new Set(["signals"])).keyboard.flat().map((b) => b.text);
  assert.ok(u.includes("📌 سیگنال‌های فعال") && !u.includes("🎛 فیلترها"));
});

test("signal list brief + detail button", async () => {
  const { signalBrief, detailButton } = await import("../src/format.js");
  const b = signalBrief({ ...sig, status: "ACTIVE" });
  assert.ok(b.includes("🟢 <b>LONG BTC-USDT · 1H</b> — فعال") && b.includes("ورود <code>100</code>") && b.includes("15:30 تهران"));
  const btn = detailButton(sig);
  assert.equal(btn.callback_data, "af:s:ADN-T-1");
  assert.ok(new TextEncoder().encode("af:s:ADN-XBT-1H-2612141200-SD035").length <= 64);
});

test("coin display names and input parsing", async () => {
  const { displaySymbol, parseSymbolInput } = await import("../src/symbols.js");
  assert.equal(displaySymbol("XBTUSDTM"), "BTC-USDT");
  assert.equal(displaySymbol("HYPEUSDTM"), "HYPE-USDT");
  for (const x of ["BTC", "btc-usdt", "BTC/USDT", "BTCUSDT", "XBTUSDTM"]) assert.equal(parseSymbolInput(x), "XBTUSDTM");
  assert.equal(parseSymbolInput("doge"), "DOGEUSDTM");
});

test("live card: floating R, distances, break-even stop after TP1, closed signal", async () => {
  const { liveCard, liveMarkup } = await import("../src/format.js");
  const a = { ...sig, status: "ACTIVE", risk: { risk_amount: 100 } };
  const base = { signal: a, closed: false, now: Date.UTC(2026, 11, 14, 14, 0, 5), price: 101, mark: 101.02, r_now: 0.5, floating_r: 0.5, mfe_r: 0.8, mae_r: -0.2, tp1_done: false, stop_now: 98, dist: { sl: 0.0297, tp1: 0.0198, tp2: 0.0495 }, provisional: "OPEN", bars_left: null, expiry_disabled_after_entry: true, risk_amount: 100 };
  const c = liveCard(base);
  for (const k of ["BTC-USDT · 1H", "قیمت فعلی: <b><code>101</code>", "به نفع معامله", "+0.50R", "+50.0 USDT", "حد ضرر: <code>98</code>", "بدون انقضای زمانی پس از ورود", "17:30:05 تهران"]) assert.ok(c.includes(k), k);
  const t = liveCard({ ...base, tp1_done: true, stop_now: 100, provisional: "TP1_OPEN" });
  assert.ok(t.includes("حد ضرر (سربه‌سر): <code>100</code>") && t.includes("هدف ۱: <code>103</code> — ✅ رسیده") && t.includes("ثبت رسمی"));
  const stopped = liveCard({ ...base, price: 97, r_now: -1.5, floating_r: -1.5, dist: { ...base.dist, sl: -0.01 }, provisional: "SL" });
  assert.ok(stopped.includes("حد ضرر لمس شده، در انتظار ثبت رسمی خروج"), "a provisional stop must override the green ACTIVE header");
  assert.ok(stopped.includes("🛑 <b>LONG BTC-USDT · 1H</b>"), "a provisional stop must not retain the green direction icon");
  assert.ok(stopped.includes("ثبت رسمی نتیجه پس از بسته‌شدن کندل انجام می‌شود."));
  assert.ok(liveCard({ signal: { ...a, status: "SL", result_r: -1 }, closed: true }).includes("-1.00R"));
  assert.equal(liveMarkup(a, false).inline_keyboard[0][0].callback_data, "af:r:ADN-T-1");
});

test("scan summary groups by coin and reports queued pairs", async () => {
  const { scanSummary } = await import("../src/telegram.js");
  const l = scanSummary([
    { symbol: "XBTUSDTM", timeframe: "1h", decision: { setup_score: 12.4 } },
    { symbol: "XBTUSDTM", timeframe: "4h", signal: { direction: "SHORT" }, decision: { setup_score: 40 } },
    { symbol: "ETHUSDTM", timeframe: "1h", pending: true }, { symbol: "ETHUSDTM", timeframe: "4h", error: "HTTP 429" },
  ]).join("\n");
  assert.ok(l.includes("• BTC-USDT:  1H ⚪ 12  |  4H 🔴 SHORT ✅") && l.includes("• ETH-USDT:  1H ⏳  |  4H ⚠️") && l.includes("1 جفت در صف"));
});

test("pattern mode manual scan summary does not assume legacy decision fields", async () => {
  const { scanSummary } = await import("../src/telegram.js");
  const lines = scanSummary([{ symbol: "ALL", timeframe: "1m", signal: null,
    pattern: { active: true, scanned: 12, symbols: 12, candidates: 2, issued: null, bootstrapping: 0 } }]).join("\n");
  assert.ok(lines.includes("استراتژی فعال") && lines.includes("12/12 ارز") && lines.includes("کاندیدا 2"));
});

test("NO-TRADE reasons are rendered in Persian", async () => {
  const { faReason, registerFilterNames } = await import("../src/format.js");
  const { REGISTRY } = await import("../src/filters.js");
  registerFilterNames(REGISTRY);
  assert.equal(faReason("setup score 10.7 < minimum 30.0"), "امتیاز ستاپ 10.7 کمتر از حداقل 30.0 است");
  assert.ok(faReason("blocked by Quant / Mathematical: Weak momentum").startsWith("مسدود توسط فیلتر ریاضی و کمی"));
  assert.equal(faReason("something new"), "something new");
});

test("admin keyboard announcement is recorded only after successful delivery and retries failures", { skip: !sqliteAvailable }, async () => {
  const db = makeD1();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const env = { DB: db, TELEGRAM_BOT_TOKEN: "1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ADMIN_TELEGRAM_IDS: "123456" };
  try {
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) throw new Error("temporary Telegram network failure");
      return new Response(JSON.stringify({ ok: true, result: { message_id: calls } }), { status: 200, headers: { "content-type": "application/json" } });
    };
    assert.equal(await announceUiUpgrade(env), false);
    const key = await db.prepare("SELECT value FROM af_kv WHERE key=?").bind("ui:kb_version:123456").first();
    assert.equal(key, null, "failed delivery must not be marked as sent");

    assert.equal(await announceUiUpgrade(env), true);
    const delivered = await db.prepare("SELECT value FROM af_kv WHERE key=?").bind("ui:kb_version:123456").first();
    assert.equal(delivered.value, KB_VERSION);

    const before = calls;
    assert.equal(await announceUiUpgrade(env), false);
    assert.equal(calls, before, "successful delivery must not be repeated");
  } finally {
    globalThis.fetch = originalFetch;
    db.raw.close();
  }
});

test("Telegram slash command menus expose member tools and admin diagnostics", () => {
  const users = USER_BOT_COMMANDS.map((x) => x.command);
  const admins = ADMIN_BOT_COMMANDS.map((x) => x.command);
  for (const command of ["start", "help", "status", "scan", "active", "signals", "watchlist", "history", "performance", "market", "coin", "alerts", "alert", "size", "plans", "mysub", "report"]) assert.ok(users.includes(command), command);
  for (const command of ["pattern", "pattern5m", "patternstatus", "backtest", "engines", "mtf", "filters", "settings", "symbols", "timeframes", "errors", "audit", "pause", "resume", "cleanup", "groups"]) assert.ok(admins.includes(command), command);
  assert.equal(new Set(admins).size, admins.length);
  assert.ok(admins.length <= 100);
});
