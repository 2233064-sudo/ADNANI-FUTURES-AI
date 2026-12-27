import test from "node:test";
import assert from "node:assert/strict";
import { liveCard, livePriceTrack, signalClosureReport } from "../src/format.js";
import { deriveMarketStructure } from "../src/service.js";

test("live monitor shows a compact one-line price track to regular users", () => {
  const view = {
    signal: {
      id: "ADN-BTC-1H-TEST", symbol: "XBTUSDTM", timeframe: "1h",
      direction: "LONG", status: "ACTIVE", entry: 100, stop_loss: 95,
      tp1: 110, tp2: 120, setup_score: 78, bar_time: Date.now() - 7200000,
    },
    closed: false, now: Date.now(), price: 105, mark: 105, r_now: 0.5,
    floating_r: 0.5, mfe_r: 1.1, mae_r: -0.2, tp1_done: false,
    stop_now: 95, dist: { sl: 0.05, tp1: 0.10, tp2: 0.20 },
    structure: { timeframe: "4h", bias: "BULLISH", highTag: "HH", lowTag: "HL" },
    provisional: null, bars_held: 2, bars_left: 5, risk_amount: null,
  };
  const html = liveCard(view);
  assert.match(html, /SL −5\.00%/);
  assert.match(html, /ورود 0%/);
  assert.match(html, /TP1 \+10\.00%/);
  assert.match(html, /TP2 \+20\.00%/);
  assert.match(html, /قیمت \+5\.00%/);
  assert.doesNotMatch(html, /ساختار بازار|امتیاز ستاپ|بیشترین سود از ورود/);
  assert.match(html, /سود\/زیان شناور/);
  assert.match(html, /بدون انقضای زمانی پس از ورود/);
  assert.match(liveCard(view, { admin: true }), /ساختار بازار/);
  assert.match(liveCard(view, { admin: true }), /امتیاز ستاپ ثبت‌شده/);
  assert.match(liveCard(view, { admin: true }), /بیشترین سود از ورود/);
});

test("live price track mirrors long and short trade direction", () => {
  const base = { signal: { direction: "SHORT", entry: 100, tp1: 90, tp2: 80 }, stop_now: 105, price: 95 };
  const track = livePriceTrack(base);
  assert.match(track, /SL −5\.00%/);
  assert.match(track, /TP1 \+10\.00%/);
  assert.match(track, /TP2 \+20\.00%/);
  assert.match(track, /قیمت \+5\.00%/);
  const gauge = track.split("  |  ")[0];
  const markerPositions = ["S", "E", "●", "1", "2"].map((m) => gauge.indexOf(m));
  assert.ok(markerPositions.every((p) => p >= 0));
  assert.deepEqual([...markerPositions].sort((a, b) => a - b), markerPositions);
  assert.equal(markerPositions[1] - markerPositions[0], 8);
  assert.equal(markerPositions[2] - markerPositions[1], 8);
  assert.equal(markerPositions[3] - markerPositions[2], 8);
  assert.equal(markerPositions[4] - markerPositions[3], 8);
});

test("closure report explains persisted TP1 then break-even sequence", () => {
  const closedAt = "2026-12-18T18:00:00Z";
  const report = signalClosureReport({
    id: "ADN-BTC-1H-TEST", status: "TP1_BE", entry: 100,
    exit_price: 100, result_r: 0.47, closed_at: closedAt,
  }, [{
    event: "TP1_BE", created_at: closedAt, reason: "TP1 then break-even stop",
    details: JSON.stringify({
      result_r: 0.47, exit_price: 100, fees: 0.12, funding_paid: 0.01,
      bars_held: 4,
      events: [
        { ts: Date.parse("2026-12-18T17:00:00Z"), event: "TP1", price: 110, part: 0.5 },
        { ts: Date.parse("2026-12-18T18:00:00Z"), event: "BREAKEVEN", price: 100, part: 0.5 },
      ],
    }),
  }]);
  assert.match(report, /گزارش نهایی و علت بسته‌شدن سیگنال/);
  assert.match(report, /نتیجه خالص: <b>\+0.47R<\/b>/);
  assert.match(report, /هدف اول، بستن ۵۰٪ حجم/);
  assert.match(report, /حد ضرر سربه‌سر فعال شد/);
  assert.match(report, /کارمزد ثبت‌شده/);
  assert.match(report, /فاندینگ خالص/);
});

test("closure report explicitly discloses missing event detail", () => {
  const report = signalClosureReport({
    id: "ADN-OLD", status: "EXPIRED", entry: 100, exit_price: 99,
    result_r: -0.1, closed_at: null,
  }, []);
  assert.match(report, /جزئیات ریز رویدادهای خروج در داده‌های ذخیره‌شده موجود نیست/);
  assert.match(report, /مهلت سیگنال تمام شد/);
});

test("market structure uses confirmed closed-candle swing pivots only", () => {
  const step = 3600000, now = 20 * step;
  const shape = [
    [10, 7], [11, 6], [12, 5], [11, 4], [10, 6],
    [14, 6], [13, 5], [12, 6], [16, 7], [15, 6], [14, 7],
  ];
  const candles = shape.map(([high, low], i) => ({
    ts: now - (shape.length - i) * step,
    high, low, open: low, close: high,
  }));
  const structure = deriveMarketStructure(candles, "1h", now);
  assert.equal(structure.bias, "BULLISH");
  assert.equal(structure.highTag, "HH");
  assert.equal(structure.lowTag, "HL");
  const withFormingBar = [...candles, { ts: now, high: 999, low: 1, open: 5, close: 6 }];
  assert.equal(deriveMarketStructure(withFormingBar, "1h", now).bias, "BULLISH");
});
