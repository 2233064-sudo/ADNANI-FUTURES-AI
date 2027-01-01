import test from "node:test";
import assert from "node:assert/strict";
import { signalCard, signalBrief, signalMessage } from "../src/format.js";

const signal = {
  id: "ADN-TEST-5M-2601011200-A1B2C",
  symbol: "BTCUSDTM",
  timeframe: "5m",
  direction: "LONG",
  entry: 90000,
  stop_loss: 89500,
  tp1: 91000,
  tp2: 92000,
  rr: 2,
  setup_score: 75,
  quality: "A",
  confidence: { validated: false, n: 0 },
  risk: { risk_pct: 1, equity: 100, lots: 1, net_rr_blended: 1.8 },
  filters: [],
  reasons: ["test evidence"],
  created_at: "2026-12-30T19:45:12.376Z",
  bar_time: Date.parse("2026-12-30T19:40:00.000Z"),
};

test("Telegram signal card shows discovery/issuance time separately from candle close", () => {
  const card = signalCard(signal);
  assert.match(card, /زمان کشف\/صدور: 2026-12-30 23:15 تهران/);
  assert.match(card, /بسته‌شدن کندل: 2026-12-30 23:10 تهران/);
});

test("compact signal brief includes discovery time and candle close time", () => {
  const brief = signalBrief(signal);
  assert.match(brief, /کشف: 2026-12-30 23:15 تهران/);
  assert.match(brief, /بسته‌شدن کندل: 12-30 23:10 تهران/);
});

test("plain-text signal message labels discovery time separately", () => {
  const message = signalMessage(signal);
  assert.match(message, /Discovered\/issued: 2026-12-30 19:45 UTC/);
  assert.match(message, /Time: 2026-12-30 19:40 UTC bar close/);
});

test("missing discovery timestamp is reported as missing, never inferred from candle time", () => {
  const card = signalCard({ ...signal, created_at: null });
  assert.match(card, /زمان کشف\/صدور: در داده ثبت نشده/);
});
