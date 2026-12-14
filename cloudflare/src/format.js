// Port of adnani/formatting.py (plain-text Telegram messages; HTML not required).
import { fixed } from "./pyfmt.js";
const group = (s) => { const [i, f] = s.split("."); const neg = i.startsWith("-"); const d = neg ? i.slice(1) : i; return (neg ? "-" : "") + d.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (f !== undefined ? "." + f : ""); };
export function fmtPrice(x) {
  if (x === null || x === undefined) return "-";
  const a = Math.abs(x);
  if (a >= 1000) return group(fixed(x, 1));
  if (a >= 1) return group(fixed(x, 4)).replace(/0+$/, "").replace(/\.$/, "");
  return fixed(x, 8).replace(/0+$/, "").replace(/\.$/, "");
}
export function tsUtc(ms) { if (!ms) return "-"; const d = new Date(ms).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)} UTC`; }

export function signalMessage(s) {
  const long = s.direction === "LONG";
  const conf = s.confidence || {}, risk = s.risk || {}, reasons = s.reasons || [];
  const confirming = (s.filters || []).filter((f) => f.status === "OK" && f.vote === (long ? 1 : -1)).map((f) => f.name);
  const lines = [
    long ? "🟢 LONG ⬆️" : "🔴 SHORT ⬇️", "",
    `Symbol: ${s.symbol}`, `Timeframe: ${s.timeframe.toUpperCase()}`,
    `Entry: ${fmtPrice(s.entry)}`, `Stop Loss: ${fmtPrice(s.stop_loss)}`, `Take Profit 1: ${fmtPrice(s.tp1)}`,
  ];
  if (s.tp2) lines.push(`Take Profit 2: ${fmtPrice(s.tp2)}`);
  lines.push(
    `Risk/Reward: 1:${fixed(s.rr, 2)} to TP1 | net blended ≈ ${fixed(risk.net_rr_blended || 0, 2)}`,
    `Confidence: ${conf.label || "Not validated"}`,
    `Setup Score: ${fixed(s.setup_score, 1)}/100`,
    `Signal Quality: ${s.quality}`,
    `Position (${fixed(risk.risk_pct || 1, 2).replace(/\.?0+$/, "")}% risk on ${group(fixed(risk.equity || 0, 0))} USDT): ${risk.lots ?? "-"} contracts`,
    "", "Reason:", ...reasons.slice(0, 4).map((r) => `• ${r}`),
    "", "Active Filters:", confirming.join(", ") || "-", "",
    `Signal ID: ${s.id}`, `Time: ${tsUtc(s.bar_time)} bar close`,
    "⚠️ سیگنال پژوهشی - توصیه مالی نیست؛ هیچ سفارشی ثبت نمی‌شود.",
    "⚠️ Research signal only - not financial advice. No orders are placed.");
  return lines.join("\n");
}

export const STATUS_FA = { ACTIVE: "فعال", OPEN: "فعال", TP1_OPEN: "TP1 خورد - باز", SL: "حد ضرر", TP1_BE: "TP1 + سربه‌سر", TP1_TP2: "TP1 + TP2", TP1: "TP1", EXPIRED: "منقضی", TP1_EXPIRED: "TP1 + منقضی" };
export function signalUpdateMessage(s) {
  const r = s.result_r;
  const tail = r !== null && r !== undefined ? ` | نتیجه: ${r >= 0 ? "+" : ""}${fixed(r, 2)}R` : "";
  return `🔔 ${s.id}\n${s.symbol} ${s.direction} → ${STATUS_FA[s.status] || s.status} (${s.status})${tail}`;
}
export const DECISION_FA = { LONG: "🟢 LONG", SHORT: "🔴 SHORT", NO_TRADE: "⚪ NO TRADE" };
