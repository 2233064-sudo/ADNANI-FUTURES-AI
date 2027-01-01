// Port of adnani/formatting.py (plain-text Telegram messages; HTML not required).
import { fixed } from "./pyfmt.js";
import { displaySymbol } from "./symbols.js";
const SYM = (x) => esc(displaySymbol(x));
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
    `Signal ID: ${s.id}`, `Discovered/issued: ${s.created_at ? tsUtc(Date.parse(s.created_at)) : "not recorded"}`, `Time: ${tsUtc(s.bar_time)} bar close`,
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
const discoveryTime = (value) => { const ms = Date.parse(value || ""); return Number.isFinite(ms) ? `${tsTehran(ms)} تهران (${tsUtc(ms)})` : "در داده ثبت نشده"; };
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
  L.push(`<b>${long ? "🟢 LONG ⬆️" : "🔴 SHORT ⬇️"}  ${SYM(s.symbol)} · ${esc(String(s.timeframe).toUpperCase())}</b>`);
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
  L.push(`🕒 زمان کشف/صدور: ${discoveryTime(s.created_at)}`);
  L.push(`🕐 بسته‌شدن کندل: ${tsTehran(s.bar_time)} تهران (${tsUtc(s.bar_time)})`);
  L.push("<i>⚠️ سیگنال پژوهشی است، توصیه مالی نیست و هیچ سفارشی ثبت نمی‌شود. Research only – no orders.</i>");
  return L.join("\n");
}
export function signalUpdateCard(s) {
  const r = s.result_r;
  const ico = /SL/.test(s.status) && !/TP/.test(s.status) ? "🛑" : /TP/.test(s.status) ? "🎯" : /EXPIRED/.test(s.status) ? "⌛" : "🔔";
  const tail = r !== null && r !== undefined ? `\nنتیجه | Result: <b>${r >= 0 ? "+" : ""}${fixed(r, 2)}R</b>` : "";
  return `${ico} <b>به‌روزرسانی سیگنال</b>\n${s.direction === "LONG" ? "🟢" : "🔴"} ${SYM(s.symbol)} ${esc(String(s.timeframe || "").toUpperCase())} ${esc(s.direction)}\nوضعیت: <b>${esc(STATUS_FA[s.status] || s.status)}</b> (${esc(s.status)})${tail}\n🆔 <code>${esc(s.id)}</code>`;
}

const shortT = (ms) => (ms ? tsTehran(ms).slice(5) : "-"); // MM-DD HH:mm (Tehran)
/** Compact multi-line summary of one signal for list views (HTML). */
export function signalBrief(s) {
  const long = s.direction === "LONG";
  const r = s.result_r;
  const res = r !== null && r !== undefined ? ` | نتیجه <b>${r >= 0 ? "+" : ""}${fixed(r, 2)}R</b>` : "";
  return [
    `${long ? "🟢" : "🔴"} <b>${esc(s.direction)} ${SYM(s.symbol)} · ${esc(String(s.timeframe).toUpperCase())}</b> — ${esc(STATUS_FA[s.status] || s.status)}${res}`,
    `📍 ورود <code>${esc(fmtPrice(s.entry))}</code>  🛑 حد ضرر <code>${esc(fmtPrice(s.stop_loss))}</code>`,
    `🎯 هدف ۱ <code>${esc(fmtPrice(s.tp1))}</code>${s.tp2 ? `  🎯 هدف ۲ <code>${esc(fmtPrice(s.tp2))}</code>` : ""}`,
    `⚖️ R:R 1:${fixed(s.rr, 2)} | امتیاز ${fixed(s.setup_score, 1)} (${esc(s.quality)})`,
    `🕒 کشف: ${discoveryTime(s.created_at)} | 🕐 بسته‌شدن کندل: ${shortT(s.bar_time)} تهران`,
  ].join("\n");
}
export const detailButton = (s) => ({ text: `🔎 جزئیات ${s.direction === "LONG" ? "🟢" : "🔴"} ${displaySymbol(s.symbol)} ${String(s.timeframe).toUpperCase()}`, callback_data: `af:s:${s.id}` });
export const isOpen = (s) => s && (s.status === "ACTIVE" || s.status === "TP1_OPEN");
export const liveButton = (s, label = "📡 رصد لحظه‌ای") => ({ text: label, callback_data: `af:l:${s.id}` });
export const signalMarkup = (s) => (isOpen(s) ? { inline_keyboard: [[liveButton(s, "📡 رصد لحظه‌ای معامله")]] } : undefined);

const sgn = (x, d = 2) => `${x >= 0 ? "+" : ""}${fixed(x, d)}`;
const pc = (x) => `${fixed(Math.abs(x) * 100, 2)}%`;
function bar(pos, n = 12) { const k = Math.max(0, Math.min(n, Math.round(pos * n))); return "▓".repeat(k) + "░".repeat(n - k); }
function dur(ms) { const m = Math.max(0, Math.round(ms / 60000)), h = Math.floor(m / 60), d = Math.floor(h / 24); return d ? `${d} روز و ${h % 24} ساعت` : h ? `${h} ساعت و ${m % 60} دقیقه` : `${m} دقیقه`; }
const PROV_FA = { SL: "🛑 قیمت در کندل جاری به حد ضرر رسیده است", TP1_BE: "↩️ پس از هدف ۱، قیمت به نقطه ورود (سربه‌سر) برگشته است", TP1_TP2: "🏆 قیمت به هدف ۲ رسیده است", TP1: "🎯 قیمت به هدف ۱ رسیده است", TP1_OPEN: "🎯 هدف ۱ لمس شده است؛ حد ضرر باقی‌مانده = نقطه ورود" };

export function livePriceTrack(v) {
  const a = v.signal, long = a.direction === "LONG";
  const entry = Number(a.entry), stop = Number(v.stop_now), price = Number(v.price);
  const tp1Price = Number(a.tp1), tp2Price = a.tp2 === null || a.tp2 === undefined ? null : Number(a.tp2);
  if (![entry, stop, price, tp1Price].every(Number.isFinite) || entry === 0 ||
      (tp2Price !== null && !Number.isFinite(tp2Price))) return "گیج قیمت: داده کافی نیست";
  // Orient both directions from stop (left) toward profit targets (right).
  const orient = (x) => long ? x : -x;
  const levels = [
    { key: "S", price: stop },
    { key: "E", price: entry },
    { key: "1", price: tp1Price },
    ...(tp2Price === null ? [] : [{ key: "2", price: tp2Price }]),
  ];
  const coords = levels.map((x) => orient(x.price));
  const min = Math.min(...coords), max = Math.max(...coords);
  const width = 49, span = max - min;
  if (!(span > 0)) return "گیج قیمت: فاصله سطوح معتبر نیست";
  const slot = (x) => Math.max(0, Math.min(width - 1, Math.round(((orient(x) - min) / span) * (width - 1))));
  const cells = Array(width).fill("─");
  // Draw target/entry/stop anchors first; the live-price marker takes precedence on overlap.
  for (const x of levels) cells[slot(x.price)] = x.key;
  const currentSlot = slot(price);
  cells[currentSlot] = "●";
  const signedPct = (x) => (long ? 1 : -1) * ((x - entry) / entry) * 100;
  const pct = (x) => (signedPct(x) > 0 ? "+" : signedPct(x) < 0 ? "−" : "") + fixed(Math.abs(signedPct(x)), 2) + "%";
  const labels = [
    "S " + pct(stop),
    "E 0.00%",
    "● " + pct(price),
    "1 " + pct(tp1Price),
    ...(tp2Price === null ? [] : ["2 " + pct(tp2Price)]),
  ];
  const outside = orient(price) < min ? " · قیمت پایین‌تر از SL" : orient(price) > max ? " · قیمت فراتر از آخرین هدف" : "";
  return cells.join("") + "  |  " + labels.join("  ·  ") + outside;
}

const CLOSE_EVENT_FA = {
  TP1: "🎯 هدف اول، بستن ۵۰٪ حجم",
  TP2: "🏆 هدف دوم، بستن باقی‌مانده حجم",
  STOP: "🛑 حد ضرر فعال شد",
  BREAKEVEN: "↩️ حد ضرر سربه‌سر فعال شد",
  EXPIRY: "⌛ خروج در پایان مهلت سیگنال",
};
function parseEventDetails(row) {
  if (!row || !row.details) return {};
  try { return typeof row.details === "string" ? JSON.parse(row.details) : row.details; }
  catch { return {}; }
}
/** Full, auditable closure explanation built only from persisted tracker events. */
export function signalClosureReport(s, rows = []) {
  const parsed = rows.map((row) => ({ row, details: parseEventDetails(row) }));
  const final = [...parsed].reverse().find((x) => x.details && (x.details.result_r !== undefined || Array.isArray(x.details.events)));
  const d = final ? final.details : {};
  const rawEvents = parsed.flatMap((x) => Array.isArray(x.details.events) ? x.details.events : []);
  const events = rawEvents.length ? rawEvents : parsed.map((x) => ({
    event: x.row.event, ts: x.row.created_at ? Date.parse(x.row.created_at) : null,
    price: x.row.price, part: null,
  })).filter((x) => x.event && x.event !== "ISSUED");
  const why = parsed.map((x) => x.row.reason).filter(Boolean).at(-1);
  const statusReason = {
    SL: "قیمت به حد ضرر اولیه رسیده است.",
    TP1: "هدف اول محقق شده و طبق مدل خروج، کل موقعیت بسته شده است.",
    TP1_BE: "هدف اول محقق شد؛ سپس باقی‌مانده در نقطه سربه‌سر بسته شد.",
    TP1_TP2: "هدف اول و سپس هدف دوم محقق شدند.",
    EXPIRED: "مهلت سیگنال تمام شد، بدون آنکه هدف اول یا حد ضرر فعال شود.",
    TP1_EXPIRED: "هدف اول محقق شد؛ باقی‌مانده موقعیت در پایان مهلت بسته شد.",
  };
  const exit = s.exit_price ?? d.exit_price ?? (events.length ? events[events.length - 1].price : null);
  const result = s.result_r ?? d.result_r ?? null;
  const reasonFa = {
    "TP1": "هدف اول محقق شد و کل موقعیت طبق مدل خروج بسته شد.",
    "stop loss hit": "قیمت به حد ضرر اولیه رسیده است.",
    "TP1 then break-even stop": "هدف اول محقق شد؛ سپس باقی‌مانده در نقطه سربه‌سر بسته شد.",
    "TP1 and TP2 reached": "هدف اول و سپس هدف دوم محقق شدند.",
    "expiry reached without TP1 or SL": "مهلت سیگنال بدون رسیدن به هدف اول یا حد ضرر تمام شد.",
    "TP1 reached, remainder expired": "هدف اول محقق شد؛ باقی‌مانده موقعیت در پایان مهلت بسته شد.",
  };
  const whyText = reasonFa[why] || why || statusReason[s.status] || "علت در رویدادهای ذخیره‌شده مشخص نشده است.";
  const lines = [
    "🧾 <b>گزارش نهایی و علت بسته‌شدن سیگنال</b>",
    "📌 وضعیت نهایی: <b>" + esc(STATUS_FA[s.status] || s.status) + "</b>",
    "📍 ورود: <code>" + esc(fmtPrice(s.entry)) + "</code>",
    "🚪 خروج: <code>" + (exit === null || exit === undefined ? "ثبت نشده" : esc(fmtPrice(exit))) + "</code>",
    "📊 نتیجه خالص: <b>" + (result === null || result === undefined ? "ثبت نشده" : sgn(Number(result)) + "R") + "</b>",
    "🧠 علت: " + esc(whyText),
  ];
  if (s.closed_at) lines.push("🕐 زمان خروج: " + esc(tsTehran(Date.parse(s.closed_at))) + " تهران");
  if (s.closed_at && Number.isFinite(Number(s.bar_time))) {
    const elapsed = Date.parse(s.closed_at) - (Number(s.bar_time) + (TF_MS[s.timeframe] || 0));
    if (Number.isFinite(elapsed) && elapsed >= 0) lines.push("⏳ مدت معامله: " + dur(elapsed));
  }
  if (Number.isFinite(Number(d.bars_held))) lines.push("⏱ کندل‌های نگهداری: " + Number(d.bars_held));
  if (Number.isFinite(Number(d.fees))) lines.push("💸 کارمزد ثبت‌شده: " + fixed(Number(d.fees), 6) + " USDT");
  if (Number.isFinite(Number(d.funding_paid))) lines.push("🔄 فاندینگ خالص: " + fixed(Number(d.funding_paid), 6) + " USDT");
  if (events.length) {
    lines.push("", "<b>مسیر واقعی خروج:</b>");
    for (const e of events) {
      const label = CLOSE_EVENT_FA[e.event] || e.event || "رویداد";
      const at = Number(e.ts) > 0 ? " · " + esc(tsTehran(Number(e.ts))) : "";
      const px = e.price !== null && e.price !== undefined && Number.isFinite(Number(e.price)) ? " · <code>" + esc(fmtPrice(Number(e.price))) + "</code>" : "";
      const part = e.part !== null && e.part !== undefined && Number.isFinite(Number(e.part)) ? " · " + fixed(Number(e.part) * 100, 0) + "٪ حجم" : "";
      lines.push("• " + label + at + px + part);
    }
  } else {
    lines.push("", "⚠️ جزئیات ریز رویدادهای خروج در داده‌های ذخیره‌شده موجود نیست؛ نتیجه بالا فقط از رکورد نهایی سیگنال خوانده شده است.");
  }
  lines.push("", "🆔 <code>" + esc(s.id) + "</code>");
  return lines.join("\n");
}

/** Live monitoring card (HTML). v = service.liveView(). */
export function liveCard(v, { admin = false } = {}) {
  const a = v.signal, long = a.direction === "LONG";
  const provisionalLabels = { SL: "🛑 حد ضرر لمس شده، در انتظار ثبت رسمی خروج", TP1_BE: "↩️ حد سربه‌سر لمس شده، در انتظار ثبت رسمی خروج", TP1_TP2: "🎯 اهداف لمس شده، در انتظار ثبت رسمی خروج", TP1: "🎯 هدف اول لمس شده، در انتظار ثبت رسمی خروج" };
  const liveStatus = provisionalLabels[v.provisional] || STATUS_FA[a.status] || a.status;
  const liveIcon = provisionalLabels[v.provisional] ? (["SL", "TP1_BE"].includes(v.provisional) ? "🛑" : "🎯") : (long ? "🟢" : "🔴");
  const head = `<b>📡 رصد لحظه‌ای | Live monitor</b>\n${liveIcon} <b>${esc(a.direction)} ${SYM(a.symbol)} · ${esc(String(a.timeframe).toUpperCase())}</b> — ${esc(liveStatus)}`;
  if (v.closed) {
    const r = a.result_r;
    return `${head}\n━━━━━━━━━━━━━━\nاین معامله بسته شده است.${r !== null && r !== undefined ? `\nنتیجه نهایی: <b>${sgn(r)}R</b>` : ""}${a.exit_price ? `\nقیمت خروج: <code>${esc(fmtPrice(a.exit_price))}</code>` : ""}\n🆔 <code>${esc(a.id)}</code>`;
  }
  const good = v.r_now >= 0;
  const lo = v.stop_now, hi = a.tp2 || a.tp1;
  const span = Math.abs(hi - lo);
  const pos = span > 0 ? (long ? (v.price - lo) / (hi - lo) : (lo - v.price) / (lo - hi)) : 0;
  const L = [head, "━━━━━━━━━━━━━━"];
  L.push(`💲 قیمت فعلی: <b><code>${esc(fmtPrice(v.price))}</code></b>${v.mark ? `  (Mark ${esc(fmtPrice(v.mark))})` : ""}`);
  L.push(`📍 ورود: <code>${esc(fmtPrice(a.entry))}</code> → ${good ? "✅ به نفع معامله" : "🔻 خلاف معامله"} ${pc((v.price - a.entry) / a.entry)}`);
  if (admin) {
    if (v.structure) {
      const biasFa = { BULLISH: "صعودی", BEARISH: "نزولی", EXPANDING: "گسترشی", CONTRACTING: "فشرده", RANGE: "خنثی/رنج" }[v.structure.bias] || "نامشخص";
      L.push("🧭 ساختار بازار (" + esc(v.structure.timeframe.toUpperCase()) + "): <b>" + biasFa + "</b> · " + v.structure.highTag + "/" + v.structure.lowTag);
    } else {
      L.push("🧭 ساختار بازار: داده کافی برای دو سقف و دو کف تأییدشده وجود ندارد.");
    }
  }
  L.push(`💰 سود/زیان شناور: <b>${sgn(v.floating_r)}R</b>${v.risk_amount ? ` (≈ ${sgn(v.floating_r * v.risk_amount, 1)} USDT روی ریسک ${fixed(v.risk_amount, 0)} USDT)` : ""}  <i>قبل از کارمزد</i>`);
  L.push("━━━━━━━━━━━━━━");
  L.push(`🛑 ${v.tp1_done ? "حد ضرر (سربه‌سر)" : "حد ضرر"}: <code>${esc(fmtPrice(v.stop_now))}</code> — فاصله ${pc(v.dist.sl)}${v.dist.sl < 0 ? " ⚠️ عبور کرده" : ""}`);
  L.push(`🎯 هدف ۱: <code>${esc(fmtPrice(a.tp1))}</code> — ${v.tp1_done || v.dist.tp1 <= 0 ? "✅ رسیده" : "فاصله " + pc(v.dist.tp1)}`);
  if (a.tp2) L.push(`🎯 هدف ۲: <code>${esc(fmtPrice(a.tp2))}</code> — ${v.dist.tp2 <= 0 ? "✅ رسیده" : "فاصله " + pc(v.dist.tp2)}`);
  L.push("<code>" + esc(livePriceTrack(v)) + "</code>");
  if (admin) L.push("🎛️ امتیاز ستاپ ثبت‌شده: <b>" + fixed(Number(a.setup_score) || 0, 1) + "/100</b>");
  L.push("━━━━━━━━━━━━━━");
  if (admin) L.push(`📈 بیشترین سود از ورود: ${sgn(v.mfe_r)}R | 📉 بیشترین افت: ${sgn(v.mae_r)}R`);
  L.push(`⏱ مدت باز بودن: ${dur(v.now - (a.bar_time + (TF_MS[a.timeframe] || 0)))} | وضعیت زمان: بدون انقضای زمانی پس از ورود`);
  if (v.provisional && PROV_FA[v.provisional] && v.provisional !== a.status) L.push(`${PROV_FA[v.provisional]}\n<i>ثبت رسمی نتیجه پس از بسته‌شدن کندل انجام می‌شود.</i>`);
  L.push(`🕐 زمان رصد: ${tsTehran(v.now)}:${String(new Date(v.now).getUTCSeconds()).padStart(2, "0")} تهران`);
  L.push(`🆔 <code>${esc(a.id)}</code>`);
  return L.join("\n");
}
const TF_MS = { "5m": 3e5, "15m": 9e5, "30m": 18e5, "1h": 36e5, "2h": 72e5, "4h": 144e5, "8h": 288e5, "12h": 432e5, "1d": 864e5 };
export const liveMarkup = (a, closed) => ({ inline_keyboard: closed ? [[{ text: "🔎 کارت سیگنال", callback_data: `af:s:${a.id}` }]] : [[{ text: "🔄 به‌روزرسانی لحظه‌ای", callback_data: `af:r:${a.id}` }], [{ text: "🧮 حجم پوزیشن", callback_data: `af:z:${a.id}` }, { text: "🔎 کارت سیگنال", callback_data: `af:s:${a.id}` }]] });

// Persian rendering of the engine's NO-TRADE reasons (display only; the stored audit text stays unchanged).
const NAME_FA = {};
export function registerFilterNames(reg) { for (const sp of Object.values(reg)) NAME_FA[sp.name] = sp.nameFa; }
export function faReason(x) {
  const t = String(x || "");
  const R = [
    [/^setup score ([\d.]+) < minimum ([\d.]+)/, (m) => `امتیاز ستاپ ${m[1]} کمتر از حداقل ${m[2]} است`],
    [/^(\d+) confirming filters < minimum (\d+)/, (m) => `فقط ${m[1]} فیلتر تأییدکننده (حداقل ${m[2]} لازم است)`],
    [/^(\d+) opposing filters > maximum (\d+)/, (m) => `${m[1]} فیلتر مخالف (حداکثر ${m[2]} مجاز است)`],
    [/^blocked by ([^:]+): (.*)/, (m) => `مسدود توسط ${NAME_FA[m[1]] || m[1]}: ${m[2]}`],
    [/^net RR ([\d.-]+) after costs < minimum ([\d.]+)/, (m) => `ریسک به ریوارد خالص ${m[1]} کمتر از حداقل ${m[2]} است`],
    [/^required filter ([^(]+) did not confirm/, (m) => `فیلتر الزامی ${NAME_FA[m[1].trim()] || m[1].trim()} تأیید نکرد`],
    [/^only (\d+) directional filters with valid data \(need (\d+)\)/, (m) => `داده معتبر فقط برای ${m[1]} فیلتر جهت‌دار (حداقل ${m[2]})`],
    [/^insufficient data: (\d+) closed candles \(need (\d+)\)/, (m) => `داده کافی نیست: ${m[1]} کندل (حداقل ${m[2]})`],
    [/^latest closed candle missing/, () => "آخرین کندل بسته‌شده هنوز از KuCoin دریافت نشده"],
    [/^data gaps in candles: (\d+)/, (m) => `${m[1]} شکاف در داده کندل‌ها`],
    [/^stale: evaluated (\d+) min/, (m) => `ارزیابی ${m[1]} دقیقه بعد از بسته‌شدن کندل؛ ورود دیگر معتبر نیست`],
    [/^not issued: (.*)/, (m) => `صادر نشد: ${m[1]}`],
    [/^risk: (.*)/, (m) => `مدیریت ریسک: ${m[1]}`],
  ];
  for (const [re, f] of R) { const m = re.exec(t); if (m) return f(m); }
  return t;
}
