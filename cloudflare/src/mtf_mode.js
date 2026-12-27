// Persistent, reversible MTF mode state. Existing filters and parameters are snapshotted before disable.
import * as store from "./store.js";
import { REGISTRY } from "./filters.js";
import { MTF_PRESETS, validateMtfProfile } from "./mtf_strategy.js";

const MODE_KEY = "mtf:mode";
const RESTORE_KEY = "mtf:restore";

export async function mtfMode(db) {
  return (await store.kvGet(db, MODE_KEY, { active: false, profile: "scalp" })) || { active: false, profile: "scalp" };
}

export async function activateMtfMode(db, actor, profile = "scalp") {
  validateMtfProfile(profile);
  const existing = await mtfMode(db);
  if (existing.active) {
    const next = { ...existing, profile, updated_at: new Date().toISOString(), updated_by: String(actor) };
    await store.kvSet(db, MODE_KEY, next);
    await db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('strategy_mode','mtf_profile',?,?,?)")
      .bind(JSON.stringify(existing.profile), JSON.stringify(profile), String(actor)).run();
    return { changed: existing.profile !== profile, mode: next };
  }
  const pattern = await store.kvGet(db, "pattern:mode", { active: false });
  if (pattern.active) throw new Error("ابتدا حالت استراتژی الگو را با دکمه بازگشت خاموش کنید.");
  const snap = await store.snapshot(db);
  const saved = Object.fromEntries(Object.entries(snap.filters).map(([id, f]) => [id, { enabled: !!f.enabled, params: f.params }]));
  const now = new Date().toISOString(), statements = [
    db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
      .bind(RESTORE_KEY, JSON.stringify(saved), now),
  ];
  for (const [id, state] of Object.entries(saved)) {
    statements.push(db.prepare("UPDATE af_filter_settings SET enabled=0,version=version+1,updated_at=?,updated_by=? WHERE filter_id=?")
      .bind(now, String(actor), id));
    statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('filter',?,?,?,?)")
      .bind(id, JSON.stringify(state), JSON.stringify({ enabled: false, params: state.params }), String(actor)));
  }
  const mode = { active: true, profile, trend_timeframe: MTF_PRESETS[profile].trendTf, entry_timeframe: MTF_PRESETS[profile].entryTf,
    activated_at: now, activated_by: String(actor), version: 1 };
  statements.push(db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
    .bind(MODE_KEY, JSON.stringify(mode), now));
  statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('strategy_mode','mtf','false',?,?)")
    .bind(JSON.stringify(mode), String(actor)));
  await db.batch(statements);
  return { changed: true, mode };
}

export async function restoreMtfFilters(db, actor) {
  const mode = await mtfMode(db);
  if (!mode.active) return { changed: false, mode };
  const saved = await store.kvGet(db, RESTORE_KEY, null);
  if (!saved || typeof saved !== "object") throw new Error("نسخه پشتیبان فیلترها پیدا نشد؛ برای جلوگیری از تغییر ناخواسته، بازگردانی متوقف شد.");
  const now = new Date().toISOString(), statements = [];
  for (const [id, state] of Object.entries(saved)) {
    if (!REGISTRY[id] || typeof state.enabled !== "boolean" || !state.params) continue;
    statements.push(db.prepare("UPDATE af_filter_settings SET enabled=?,params=?,version=version+1,updated_at=?,updated_by=? WHERE filter_id=?")
      .bind(state.enabled ? 1 : 0, JSON.stringify(state.params), now, String(actor), id));
    statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('filter',?,?,?,?)")
      .bind(id, JSON.stringify({ enabled: false }), JSON.stringify(state), String(actor)));
  }
  const inactive = { active: false, restored_at: now, restored_by: String(actor) };
  statements.push(db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
    .bind(MODE_KEY, JSON.stringify(inactive), now));
  statements.push(db.prepare("DELETE FROM af_kv WHERE key=?").bind(RESTORE_KEY));
  statements.push(db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) VALUES ('strategy_mode','mtf','true','false',?)").bind(String(actor)));
  await db.batch(statements);
  return { changed: true, mode: inactive };
}

export function mtfStatusText(mode) {
  if (!mode.active) return "🧭 موتور چندتایم‌فریمی MTF غیرفعال است. فیلترهای قبلی دست‌نخورده می‌مانند تا زمان فعال‌سازی.";
  const p = MTF_PRESETS[mode.profile] || MTF_PRESETS.scalp;
  return [
    "🧭 موتور تحلیل چندتایم‌فریمی ADNANI",
    "وضعیت: 🟢 فعال | فقط سیگنال پژوهشی",
    `سبک: ${p.label}`,
    `تحلیل روند: ${p.trendTf.toUpperCase()} | تریگر ورود: ${p.entryTf.toUpperCase()}`,
    "فیلترهای قدیمی: خاموش، با نسخه پشتیبان ذخیره‌شده",
    "اسکن: تمام قراردادهای واجد شرایط و فعال KuCoin USDT-M؛ دریافت پویا و اسکن چرخشی مرحله‌ای",
    "قواعد: فقط کندل بسته، تأیید روند EMA20/50 + ساختار بازار، شکست/تریگر ورود، حدضرر ساختاری و RR خالص",
    "اگر داده ناقص، قدیمی یا متناقض باشد: WAIT و بدون سیگنال",
    "سفارش واقعی، تغییر اهرم و برداشت: غیرفعال",
  ].join("\n");
}
