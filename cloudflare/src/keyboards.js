// Persistent Telegram reply keyboards (shared by the engine router and the membership UI).
const k = (rows) => ({ keyboard: rows.filter((r) => r.length).map((r) => r.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true, input_field_placeholder: "یک گزینه از منوی ADNANI انتخاب کنید" });
export const MAIN_KB = k([["👤 اشتراک من", "💎 طرح‌ها"], ["🆘 راهنما"]]);
export function adminKeyboard() {
  return k([
    ["📡 وضعیت رصد", "🔎 اسکن اکنون"],
    ["📊 سیگنال‌ها", "📌 سیگنال‌های فعال"],
    ["🧹 پاک‌سازی سیگنال‌ها"],
    ["🌐 نمای بازار", "🔬 تحلیل ارز"],
    ["🔔 هشدار قیمت", "🧮 حجم پوزیشن"],
    ["📈 عملکرد", "🎯 فهرست پایش"],
    ["🎛 فیلترها", "⚙️ تنظیمات"],
    ["🎯 استراتژی الگو", "🧭 موتور چندتایم‌فریمی"],
    ["🎚 تنظیمات MTF"],
    ["🧪 شروع Shadow MTF", "📊 گزارش Shadow MTF"],
    ["⏹ توقف Shadow MTF"],
    ["↩️ بازگشت به حالت قبل"],
    ["🖥 داشبورد", "🧪 بک‌تست"],
    ["🧪 شروع بک‌تست ۵m", "📊 وضعیت بک‌تست الگو"],
    ["🧠 موتورها و AI"],
    ["🧠 شورای پژوهشی هوش مصنوعی"],
    ["🤖 تمام ربات تلگرام در اختیار AI"],
    ["⏸ توقف اسکن", "▶️ ادامه اسکن"],
    ["🕘 تاریخچه", "⚠️ خطاها"],
    ["👥 کاربران", "🛂 درخواست‌ها"],
    ["💎 تعرفه‌ها", "📣 ارسال پیام"],
    ["🆘 راهنما"],
  ]);
}
export function userKeyboard(features) {
  const f = features || new Set();
  return k([
    [f.has("status") && "📡 وضعیت رصد", f.has("manual_scan") && "🔎 اسکن اکنون"].filter(Boolean),
    f.has("signals") ? ["📊 سیگنال‌ها", "📌 سیگنال‌های فعال"] : [],
    f.size ? ["🌐 نمای بازار", "🔬 تحلیل ارز"] : [],
    f.size ? ["🔔 هشدار قیمت", "🧮 حجم پوزیشن"] : [],
    [f.has("signals") && "📈 عملکرد", f.has("watchlist") && "🎯 فهرست پایش", f.has("history") && "🕘 تاریخچه"].filter(Boolean),
    ["👤 اشتراک من", "💎 طرح‌ها"],
    ["🆘 راهنما"],
  ]);
}
// button text -> [engine command, args]
export const BUTTONS = {
  "🧠 شورای پژوهشی هوش مصنوعی": ["ai"], "🎚 تنظیمات MTF": ["mtf", ["filters"]],
  "🧪 شروع Shadow MTF": ["mtf", ["shadow", "start"]], "📊 گزارش Shadow MTF": ["mtf", ["shadow"]], "⏹ توقف Shadow MTF": ["mtf", ["shadow", "off"]], "🤖 تمام ربات تلگرام در اختیار AI": ["ai"],
  "📡 وضعیت رصد": ["status"], "🔎 اسکن اکنون": ["scan"], "🎯 فهرست پایش": ["watchlist"], "🕘 تاریخچه": ["history"],
  "📊 بررسی سیگنال‌ها": ["signals"], "📊 سیگنال‌ها": ["signals"], "📌 سیگنال‌های فعال": ["active"],
  "🧹 پاک‌سازی سیگنال‌ها": ["cleanup"], "📈 عملکرد": ["performance"],
  "🎛 فیلترها": ["filters"], "⚙️ تنظیمات": ["settings"], "🧠 موتورها و AI": ["engines"], "🧠 موتورها": ["engines"],
  "🎯 استراتژی الگو": ["pattern"], "🧭 موتور چندتایم‌فریمی": ["mtf"], "↩️ بازگشت به حالت قبل": ["pattern_restore"], "🖥 داشبورد": ["dashboard"], "🧪 بک‌تست": ["backtest"],
  "🧪 شروع بک‌تست ۵m": ["pattern", ["backtest", "start", "5m"]], "📊 وضعیت بک‌تست الگو": ["pattern", ["backtest", "status"]],
  "⏸ توقف اسکن": ["pause"], "▶️ ادامه اسکن": ["resume"], "⚠️ خطاها": ["errors"], "🌐 نمای بازار": ["market"],
  "🔬 تحلیل ارز": ["coin"], "🔔 هشدار قیمت": ["alerts"], "🧮 حجم پوزیشن": ["size"], "🆘 راهنما": ["help"],
};
