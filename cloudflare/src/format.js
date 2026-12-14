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

// ---------------------------------------------------------------- Telegram (HTML) signal card
export const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
export const faNum = (s) => String(s).replace(/\d/g, (d) => FA_DIGITS[+d]);
export function tsTehran(ms) {
  if (!ms) return "-";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
const pctDist = (a, b) => (a ? fixed((Math.abs(b - a) / a) * 100, 2) : "-");
const QUALITY_FA = { "A+": "عالی", A: "خیلی خوب", B: "خوب", C: "متوسط", D: "ضعیف" };
const confFa = (c) => (c && c.validated ? `${esc(c.label)}` : `تأیید نشده – ${faNum(c?.n ?? 0)} از ۳۰ نمونه لازم (Not validated)`);

/** Compact bilingual signal card (Telegram parse_mode=HTML). All dynamic values are escaped. */
export function signalCard(s) {
  const long = s.direction === "LONG";
  const conf = s.confidence || {}, risk = s.risk || {};
  const filters = s.filters || [];
  const dirVote = long ? 1 : -1;
  const ok = filters.filter((f) => f.status === "OK" && f.directional !== false);
  const agree = ok.filter((f) => f.vote === dirVote).sort((a, b) => Math.abs(b.contribution || 0) - Math.abs(a.contribution || 0));
  const oppose = ok.filter((f) => f.vote === -dirVote);
  const L = [];
  L.push(`<b>${long ? "🟢 LONG ⬆️" : "🔴 SHORT ⬇️"}  ${esc(s.symbol)} · ${esc(String(s.timeframe).toUpperCase())}</b>`);
  L.push("━━━━━━━━━━━━━━");
  L.push(`📍 ورود | Entry: <code>${esc(fmtPrice(s.entry))}</code>`);
  L.push(`🛑 حد ضرر | Stop Loss: <code>${esc(fmtPrice(s.stop_loss))}</code>  (${pctDist(s.entry, s.stop_loss)}%)`);
  L.push(`🎯 هدف ۱ | TP1: <code>${esc(fmtPrice(s.tp1))}</code>  (${pctDist(s.entry, s.tp1)}%)`);
  if (s.tp2) L.push(`🎯 هدف ۲ | TP2: <code>${esc(fmtPrice(s.tp2))}</code>  (${pctDist(s.entry, s.tp2)}%)`);
  L.push(`⚖️ ریسک به ریوارد | R:R: <b>1:${fixed(s.rr, 2)}</b>${risk.net_rr_blended !== undefined ? `  (خالص پس از کارمزد ≈ ${fixed(risk.net_rr_blended, 2)})` : ""}`);
  L.push("━━━━━━━━━━━━━━");
  L.push(`📊 امتیاز ستاپ | Score: <b>${fixed(s.setup_score, 1)}</b>/100 · کیفیت ${esc(s.quality)} (${QUALITY_FA[s.quality] || "-"})`);
  L.push(`🔬 اعتبار آماری | Confidence: ${confFa(conf)}`);
  if (risk.lots !== undefined && risk.lots !== null) L.push(`💼 حجم پیشنهادی: ${esc(risk.lots)} قرارداد (ریسک ${fixed(risk.risk_pct || 1, 2).replace(/\.?0+$/, "")}٪ روی ${group(fixed(risk.equity || 0, 0))} USDT فرضی)`);
  L.push("");
  L.push(`✅ <b>دلایل | Reasons</b> (${agree.length} موافق / ${oppose.length} مخالف):`);
  const top = agree.slice(0, 5);
  if (top.length) for (const f of top) L.push(`• ${esc(f.name_fa || f.name)}: ${esc(f.reason)}`);
  else for (const r of (s.reasons || []).slice(0, 4)) L.push(`• ${esc(r)}`);
  if (oppose.length) L.push(`⚠️ مخالف: ${oppose.slice(0, 3).map((f) => esc(f.name_fa || f.name)).join("، ")}`);
  L.push("━━━━━━━━━━━━━━");
  L.push(`🆔 <code>${esc(s.id)}</code>`);
  L.push(`🕐 بسته‌شدن کندل: ${tsTehran(s.bar_time)} تهران (${tsUtc(s.bar_time)})`);
  L.push("<i>⚠️ سیگنال پژوهشی است، توصیه مالی نیست و هیچ سفارشی ثبت نمی‌شود. Research only – no orders.</i>");
  return L.join("\n");
}
export function signalUpdateCard(s) {
  const r = s.result_r;
  const ico = /SL/.test(s.status) && !/TP/.test(s.status) ? "🛑" : /TP/.test(s.status) ? "🎯" : /EXPIRED/.test(s.status) ? "⌛" : "🔔";
  const tail = r !== null && r !== undefined ? `\nنتیجه | Result: <b>${r >= 0 ? "+" : ""}${fixed(r, 2)}R</b>` : "";
  return `${ico} <b>به‌روزرسانی سیگنال</b>\n${s.direction === "LONG" ? "🟢" : "🔴"} ${esc(s.symbol)} ${esc(String(s.timeframe || "").toUpperCase())} ${esc(s.direction)}\nوضعیت: <b>${esc(STATUS_FA[s.status] || s.status)}</b> (${esc(s.status)})${tail}\n🆔 <code>${esc(s.id)}</code>`;
}

const shortT = (ms) => (ms ? tsTehran(ms).slice(5) : "-"); // MM-DD HH:mm (Tehran)
/** Compact multi-line summary of one signal for list views (HTML). */
export function signalBrief(s) {
  const long = s.direction === "LONG";
  const r = s.result_r;
  const res = r !== null && r !== undefined ? ` | نتیجه <b>${r >= 0 ? "+" : ""}${fixed(r, 2)}R</b>` : "";
  return [
    `${long ? "🟢" : "🔴"} <b>${esc(s.direction)} ${esc(s.symbol)} · ${esc(String(s.timeframe).toUpperCase())}</b> — ${esc(STATUS_FA[s.status] || s.status)}${res}`,
    `📍 ورود <code>${esc(fmtPrice(s.entry))}</code>  🛑 حد ضرر <code>${esc(fmtPrice(s.stop_loss))}</code>`,
    `🎯 هدف ۱ <code>${esc(fmtPrice(s.tp1))}</code>${s.tp2 ? `  🎯 هدف ۲ <code>${esc(fmtPrice(s.tp2))}</code>` : ""}`,
    `⚖️ R:R 1:${fixed(s.rr, 2)} | امتیاز ${fixed(s.setup_score, 1)} (${esc(s.quality)}) | 🕐 ${shortT(s.bar_time)} تهران`,
  ].join("\n");
}
export const detailButton = (s) => ({ text: `🔎 جزئیات ${s.direction === "LONG" ? "🟢" : "🔴"} ${String(s.symbol).replace(/USDTM$/, "")} ${String(s.timeframe).toUpperCase()} · ${shortT(s.bar_time)}`, callback_data: `af:s:${s.id}` });
