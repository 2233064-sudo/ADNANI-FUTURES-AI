// Bot visual identity: profile photo, /start banner, descriptions and command menus.
// Images are embedded at build time (brand.gen.js) and uploaded once; the banner file_id is cached in af_kv.
import { BANNER_JPG, PROFILE_JPG } from "./brand.gen.js";

export const BRAND_VERSION = "3"; // 3: admin commands /cleanup and /groups
/** A Bot API token looks like <digits>:<35+ chars>; anything else would produce 404 Not Found. */
export const telegramConfigured = (env) => /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(String((env && env.TELEGRAM_BOT_TOKEN) || ""));
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function call(env, method, body) {
  if (!telegramConfigured(env)) throw new Error(`Telegram ${method} skipped: TELEGRAM_BOT_TOKEN is not configured`);
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, body instanceof FormData ? { method: "POST", body, signal: AbortSignal.timeout(20000) } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(12000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(`Telegram ${method} failed: ${j.description || r.status}`);
  return j.result;
}
const kvGet = async (db, k) => (await db.prepare("SELECT value FROM af_kv WHERE key=?").bind(k).first())?.value ?? null;
const kvSet = (db, k, v) => db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(k, v, new Date().toISOString()).run();

export const BANNER_CAPTION = [
  "<b>ADNANI FUTURES AI</b>",
  "دستیار پژوهشی سیگنال فیوچرز KuCoin (USDT-M)",
  "",
  "🟢 LONG ⬆️  ·  🔴 SHORT ⬇️  ·  ⚪ NO TRADE",
  "📡 رصد لحظه‌ای معامله  ·  🛡 ریسک حداکثر ۱٪",
  "",
  "<i>Research signals only — no auto-trading, no profit guarantee.</i>",
].join("\n");

/** Sends the brand banner (uploads on first use, then reuses Telegram's file_id). Never throws. */
export async function sendBanner(env, chat, caption = BANNER_CAPTION) {
  try {
    const db = env.DB;
    const fid = await kvGet(db, "brand:banner_file_id");
    if (fid) {
      try { await call(env, "sendPhoto", { chat_id: chat, photo: fid, caption, parse_mode: "HTML" }); return true; }
      catch { /* stale file_id: fall through and re-upload */ }
    }
    const fd = new FormData();
    fd.append("chat_id", String(chat)); fd.append("caption", caption); fd.append("parse_mode", "HTML");
    fd.append("photo", new Blob([bytes(BANNER_JPG)], { type: "image/jpeg" }), "adnani-futures-ai.jpg");
    const m = await call(env, "sendPhoto", fd);
    const best = (m.photo || []).slice(-1)[0];
    if (best?.file_id) await kvSet(db, "brand:banner_file_id", best.file_id);
    return true;
  } catch { return false; }
}

const DESC_FA = "🤖 ADNANI FUTURES AI — دستیار پژوهشی سیگنال فیوچرز KuCoin (USDT-M)\n\n" +
  "• تحلیل چندفیلتری ارزهای پرنقدشونده در تایم‌فریم ۱ و ۴ ساعته\n" +
  "• سیگنال 🟢 LONG / 🔴 SHORT با ورود، حد ضرر و دو هدف — یا NO TRADE وقتی شرایط مناسب نیست\n" +
  "• 📡 رصد لحظه‌ای معامله‌های فعال\n• ریسک حداکثر ۱٪\n\n" +
  "⚠️ فقط سیگنال پژوهشی؛ بدون معامله خودکار و بدون تضمین سود.";
const DESC_EN = "🤖 ADNANI FUTURES AI — research signal assistant for KuCoin USDT-M futures.\n\n" +
  "• Multi-filter analysis of liquid coins on 1H and 4H\n" +
  "• 🟢 LONG / 🔴 SHORT with entry, stop and two targets — or NO TRADE when conditions are unsuitable\n" +
  "• 📡 Live monitoring of active trades\n• Max risk 1%\n\n" +
  "⚠️ Research signals only. No auto-trading, no profit guarantee.";
const SHORT_FA = "دستیار پژوهشی سیگنال فیوچرز KuCoin · رصد لحظه‌ای · ریسک حداکثر ۱٪ · بدون معامله خودکار";
const SHORT_EN = "Research signals for KuCoin USDT-M futures · live monitoring · max 1% risk · no auto-trading";

const USER_CMDS_FA = [
  ["start", "🏠 شروع و معرفی"], ["help", "🆘 راهنمای استفاده"], ["active", "📌 سیگنال‌های فعال و رصد لحظه‌ای"],
  ["signals", "📊 آخرین سیگنال‌ها"], ["market", "🌐 نمای بازار"], ["coin", "🔬 تحلیل ارز"],
  ["alerts", "🔔 هشدارهای قیمت"], ["size", "🧮 محاسبه حجم پوزیشن"], ["plans", "💎 طرح‌های اشتراک"], ["mysub", "👤 اشتراک من"],
];
const USER_CMDS_EN = [
  ["start", "Start / intro"], ["help", "How to use the bot"], ["active", "Active signals & live monitor"],
  ["signals", "Recent signals"], ["market", "Market overview"], ["coin", "Coin analysis"],
  ["alerts", "Price alerts"], ["size", "Position size calculator"], ["plans", "Subscription plans"], ["mysub", "My subscription"],
];
const ADMIN_EXTRA = [
  ["report", "🗓 گزارش روزانه"], ["status", "🧭 وضعیت ارزها و موتور"], ["scan", "🔎 اسکن اکنون"], ["watchlist", "🎯 فهرست پایش"],
  ["performance", "📈 عملکرد ثبت‌شده"], ["filters", "🧪 فیلترها"], ["settings", "⚙️ تنظیمات"],
  ["symbols", "🪙 مدیریت ارزها"], ["dashboard", "🖥 داشبورد وب"], ["errors", "🧯 خطاهای اخیر"],
  ["cleanup", "🧹 پاک‌سازی سیگنال‌ها"], ["groups", "👥 گروه‌ها"],
];
const cmds = (a) => a.map(([command, description]) => ({ command, description }));

/** One-time (per BRAND_VERSION) branding of the bot account. Returns a per-step report. */
export async function applyBranding(env, adminIds = []) {
  const db = env.DB;
  // Without a bot token every Bot API call returns 404 "Not Found"; skip and do NOT record the version,
  // so branding runs once the token is configured.
  if (!telegramConfigured(env)) return null;
  const prev = await kvGet(db, "brand:version");
  if (prev === BRAND_VERSION) return null;
  await kvSet(db, "brand:version", BRAND_VERSION); // set first: never retry-loop on a failing step every minute
  const steps = [
    // name and profile photo only on first branding: re-uploading would stack duplicate photos in the bot's profile
    ...(prev ? [] : [["name", () => call(env, "setMyName", { name: "ADNANI FUTURES AI" })]]),
    ["description_fa", () => call(env, "setMyDescription", { description: DESC_FA, language_code: "fa" })],
    ["description", () => call(env, "setMyDescription", { description: DESC_EN })],
    ["short_fa", () => call(env, "setMyShortDescription", { short_description: SHORT_FA, language_code: "fa" })],
    ["short", () => call(env, "setMyShortDescription", { short_description: SHORT_EN })],
    ["commands_fa", () => call(env, "setMyCommands", { commands: cmds(USER_CMDS_FA), language_code: "fa" })],
    ["commands", () => call(env, "setMyCommands", { commands: cmds(USER_CMDS_EN) })],
    ...adminIds.map((id) => [`commands_admin_${id}`, () => call(env, "setMyCommands", { commands: cmds([...USER_CMDS_FA, ...ADMIN_EXTRA]), scope: { type: "chat", chat_id: Number(id) } })]),
    ...(prev ? [] : [["profile_photo", () => { const fd = new FormData(); fd.append("photo", JSON.stringify({ type: "static", photo: "attach://avatar" })); fd.append("avatar", new Blob([bytes(PROFILE_JPG)], { type: "image/jpeg" }), "avatar.jpg"); return call(env, "setMyProfilePhoto", fd); }]]),
  ];
  const report = {};
  for (const [k, f] of steps) { try { await f(); report[k] = "ok"; } catch (e) { report[k] = e.message; } }
  if (!prev) for (const id of adminIds) report[`preview_${id}`] = (await sendBanner(env, id, BANNER_CAPTION + "\n\n✨ <b>ظاهر جدید ربات فعال شد</b>: عکس پروفایل، بنر خوش‌آمد، توضیحات ربات و منوی دستورات (دکمه «Menu» کنار کادر پیام).")) ? "ok" : "failed";
  return report;
}
export const _brandText = { DESC_FA, DESC_EN, SHORT_FA, SHORT_EN, USER_CMDS_FA, ADMIN_EXTRA };
