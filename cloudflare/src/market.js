// Trader tools: market overview, per-coin analysis, position sizing, price alerts and the daily report.
// Market data: KuCoin USDT-M public endpoints only (/api/v1/contracts/active, /api/v1/ticker). No keys, no orders.
import { KuCoin } from "./kucoin.js";
import * as store from "./store.js";
import { activeSignals, getSignal } from "./service.js";
import { REGISTRY } from "./filters.js";
import { esc, fmtPrice, faNum, tsTehran, faReason, DECISION_FA, isOpen } from "./format.js";
import { displaySymbol, coinName, parseSymbolInput } from "./symbols.js";
import { fixed } from "./pyfmt.js";
import { patternMode, patternConfig } from "./pattern_mode.js";

const SYM = (s) => esc(displaySymbol(s));
const sign = (x, d = 2) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${fixed(Math.abs(x), d)}`;
const usd = (x) => (x >= 1e9 ? `$${fixed(x / 1e9, 2)}B` : x >= 1e6 ? `$${fixed(x / 1e6, 1)}M` : x >= 1e3 ? `$${fixed(x / 1e3, 1)}K` : `$${fixed(x, 0)}`);

// ------------------------------------------------------------------ per-contract snapshot (cached)
// /api/v1/contracts/active is ~1.6 MB (too heavy for the Workers CPU budget), so contracts are fetched one by one
// (~2 KB each) with low concurrency and cached per symbol in af_kv.
const CACHE_KEY = "cache:contracts:v2";
const pack = (r) => [Number(r.lastTradePrice), Number(r.markPrice), Number(r.priceChgPct), Number(r.turnoverOf24h), Number(r.fundingFeeRate), Number(r.nextFundingRateDateTime) || 0, Number(r.openInterest) || 0, Number(r.multiplier), Number(r.lotSize) || 1, Number(r.highPrice), Number(r.lowPrice), Number(r.maxLeverage) || 0];
/** Returns { t, m: {symbol: packedRow} } for the requested symbols; unknown / closed contracts are omitted. */
export async function contracts(env, symbols, { kc = new KuCoin(), maxAgeMs = 60000, now = Date.now() } = {}) {
  const cache = (await store.kvGet(env.DB, CACHE_KEY)) || {};
  const stale = symbols.filter((s) => (!cache[s] || now - cache[s].t > maxAgeMs) && !(cache[s]?.retryAfter > now));
  let changed = false, failed = 0, rateLimited = 0;
  for (let i = 0; i < stale.length; i += 2) {
    await Promise.all(stale.slice(i, i + 2).map(async (s) => {
      try {
        const r = await kc.get(`/api/v1/contracts/${encodeURIComponent(s)}`, {}, 0);
        cache[s] = r && r.status === "Open" && r.quoteCurrency === "USDT" ? { t: now, r: pack(r) } : { t: now, r: null };
        changed = true;
      } catch (e) {
        const is429 = /HTTP 429/.test(String(e?.message || e));
        failed++;
        if (is429) rateLimited++;
        // Keep the last known quote and briefly cool down this symbol after a failed request.
        cache[s] = {
          ...(cache[s] || { t: now, r: null }),
          retryAfter: now + (is429 ? 60000 : 15000)
        };
        changed = true;
      }
    }));
  }
  if (changed) {
    for (const k of Object.keys(cache)) {
      if (now - cache[k].t > 86400000 && !(cache[k]?.retryAfter > now)) delete cache[k];
    }
    await store.kvSet(env.DB, CACHE_KEY, cache);
  }
  const m = {}; let t = now;
  for (const s of symbols) if (cache[s]?.r) { m[s] = cache[s].r; const stamp = Number(cache[s].t); if (Number.isFinite(stamp)) t = Math.min(t, stamp); }
  const staleSymbols = symbols.filter((s) => {
    if (!cache[s]?.r) return false;
    const stamp = Number(cache[s].t);
    return !Number.isFinite(stamp) || stamp > now + 5000 || now - stamp > maxAgeMs;
  });
  const cacheAgeMs = staleSymbols.reduce((age, s) => Math.max(age, now - Number(cache[s].t)), 0);
  return { t, m, failed, rateLimited, staleSymbols, cacheAgeMs };
}
const C = (row) => row && { last: row[0], mark: row[1], chg: row[2], turnover: row[3], funding: row[4], nextFunding: row[5], oi: row[6], mult: row[7], lot: row[8], high: row[9], low: row[10], maxLev: row[11] };

// ------------------------------------------------------------------ 🌐 market overview
export function activeUniverseSymbols(fallback, universe) {
  const active = Array.isArray(universe?.symbols)
    ? [...new Set(universe.symbols.filter((s) => typeof s === "string" && /^[A-Z0-9]+USDTM$/.test(s)))].slice(0, 50)
    : [];
  return active.length ? active : fallback;
}
export async function marketSymbols(env, fallback = null) {
  const symbols = fallback || (await store.snapshot(env.DB)).settings.symbols;
  const universe = await store.kvGet(env.DB, "universe:active", null);
  return activeUniverseSymbols(symbols, universe);
}

export async function marketView(env, opts = {}) {
  const symbols = await marketSymbols(env);
  const mode = await patternMode(env.DB);
  const strategy = mode.active ? await patternConfig(env.DB) : null;
  const cs = await contracts(env, symbols, opts);
  const rows = symbols.map((s) => [s, C(cs.m[s])]).filter(([, c]) => c && Number.isFinite(c.last));
  rows.sort((a, b) => b[1].turnover - a[1].turnover);
  const shown = rows.slice(0, 12);
  const staleSet = new Set(cs.staleSymbols || []);
  const staleCount = staleSet.size;
  const modeLabel = strategy
    ? `استراتژی خطوط + کپی الگو · زنده ${strategy.timeframe.toUpperCase()} · بک‌تست ${strategy.backtestTimeframe.toUpperCase()}`
    : `فیلترهای چندتایم‌فریمی · ${(await store.snapshot(env.DB)).settings.timeframes.join("/")}`;
  const title = staleCount ? "نمای بازار · دادهٔ ذخیره‌شده" : "نمای بازار زنده";
  const freshness = staleCount ? ` · کهنه‌ترین داده ${faNum(Math.ceil(cs.cacheAgeMs / 60000))} دقیقه` : "";
  const L = [`🌐 <b>${title}</b> | Market overview`, `<i>KuCoin USDT-M · snapshot ${esc(tsTehran(cs.t))} تهران · یونیورس فعال ${faNum(symbols.length)} ارز${freshness}</i>`, `🧠 ${esc(modeLabel)}`, "━━━━━━━━━━━━━━"];
  for (const [s, c] of shown) {
    const ch = c.chg * 100, dot = ch >= 0.05 ? "🟢" : ch <= -0.05 ? "🔴" : "⚪";
    const oiUsd = c.oi * c.mult * c.mark;
    L.push(`${staleSet.has(s) ? "🕒 " : ""}${dot} <b>${SYM(s)}</b>  <code>${esc(fmtPrice(c.last))}</code>  <b>${esc(sign(ch))}%</b>`);
    L.push(`     حجم ${esc(usd(c.turnover))} · OI ${esc(usd(oiUsd))} · فاندینگ ${esc(sign(c.funding * 100, 4))}%`);
  }
  if (!shown.length) L.push("⏳ دادهٔ بازار هنوز آماده نیست؛ چند لحظه بعد به‌روزرسانی کنید.");
  const up = rows.filter(([, c]) => c.chg > 0).length;
  const fundHot = rows.filter(([, c]) => Math.abs(c.funding) >= 0.0005).map(([s]) => coinName(s));
  L.push("━━━━━━━━━━━━━━", `📊 ${faNum(up)} از ${faNum(rows.length)} ارزِ دارای داده در ۲۴ ساعت گذشته مثبت بوده‌اند.`);
  L.push(`📌 نمایش ${faNum(shown.length)} ارز برتر از ${faNum(symbols.length)} نماد فعال؛ برای انتخاب همهٔ نمادها از دکمه‌های تحلیل استفاده کنید.`);
  if (staleCount) L.push(`🕒 دادهٔ ${faNum(staleCount)} نماد از cache قدیمی است؛ ردیف‌های دارای علامت ساعت قیمت زنده نیستند و صرفاً آخرین snapshot ذخیره‌شده‌اند.`);
  if (cs.rateLimited) L.push(`⚠️ محدودیت موقت KuCoin: ${faNum(cs.rateLimited)} درخواست با HTTP 429 پاسخ گرفت؛ داده‌های قبلیِ موجود حفظ شده و نمادهای بدون داده پس از وقفه دوباره تلاش می‌شوند.`);
  else if (cs.failed) L.push(`⚠️ دریافت اطلاعات ${faNum(cs.failed)} نماد ناموفق بود؛ داده‌های قبلی حفظ شده و تلاش مجدد زمان‌بندی می‌شود.`);
  if (fundHot.length) L.push(`⚠️ فاندینگ غیرعادی (≥ ۰٫۰۵٪): ${esc(fundHot.slice(0, 8).join("، "))}${fundHot.length > 8 ? " و ..." : ""}`);
  if (rows[0]?.[1].nextFunding) L.push(`⏱ فاندینگ بعدی: ${esc(tsTehran(rows[0][1].nextFunding))} تهران`);
  L.push("", "<i>قیمت، تغییر ۲۴ساعته، حجم و فاندینگ از KuCoin؛ تحلیل هر نماد شامل وضعیت استراتژی فعال است.</i>");
  return { html: L.join("\n"), markup: coinPicker(symbols, "af:c:") };
}
export function coinPicker(symbols, prefix) {
  const btn = symbols.map((s) => ({ text: coinName(s), callback_data: prefix + s }));
  const rows = [];
  for (let i = 0; i < btn.length; i += 4) rows.push(btn.slice(i, i + 4));
  return { inline_keyboard: rows };
}

// ------------------------------------------------------------------ 🔬 per-coin analysis
const bar = (score) => { const n = Math.max(0, Math.min(10, Math.round(score / 10))); return "▰".repeat(n) + "▱".repeat(10 - n); };
export async function coinView(env, symInput) {
  const db = env.DB, snap = (await store.snapshot(db)).settings;
  const symbols = await marketSymbols(env, snap.symbols);
  const sym = parseSymbolInput(symInput);
  if (!symbols.includes(sym)) return { html: `این ارز در یونیورس فعال ربات نیست: <b>${SYM(sym)}</b>\nنمادهای فعال: ${esc(symbols.slice(0, 50).map(coinName).join("، "))}` };
  const L = [`🔬 <b>تحلیل ${SYM(sym)}</b> | Coin analysis`, "━━━━━━━━━━━━━━"];
  let cs = null, quoteStale = false, quoteAgeMs = 0;
  try { const quote = await contracts(env, [sym]); cs = C(quote.m[sym]); quoteStale = (quote.staleSymbols || []).includes(sym); quoteAgeMs = quote.cacheAgeMs || 0; } catch { /* market data optional here */ }
  if (cs) L.push(`${quoteStale ? `🕒 قیمت ذخیره‌شده، نه زنده (سن ${faNum(Math.ceil(quoteAgeMs / 60000))} دقیقه): ` : "💵 قیمت "}<code>${esc(fmtPrice(cs.last))}</code> · ۲۴ساعته <b>${esc(sign(cs.chg * 100))}%</b> · فاندینگ ${esc(sign(cs.funding * 100, 4))}%`, `📏 سقف/کف ۲۴ساعته: <code>${esc(fmtPrice(cs.high))}</code> / <code>${esc(fmtPrice(cs.low))}</code>`, "");
  const mode = await patternMode(db);
  if (mode.active) {
    const config = await patternConfig(db);
    const cached = await store.kvGet(db, `pattern:candles:${sym}`, null);
    const progress = await store.kvGet(db, `pattern:bootstrap:data:${sym}`, null);
    L.push(`🧩 <b>استراتژی فعال: خطوط + کپی الگو</b> · ${esc(config.timeframe.toUpperCase())}`);
    if (cached?.timeframe === config.timeframe && Array.isArray(cached.candles) && cached.candles.length) {
      const last = cached.candles[cached.candles.length - 1];
      const analysis = cached.analysis?.result;
      const fresh = analysis && cached.analysis.barTime === last.ts && cached.analysis.config === JSON.stringify(config);
      L.push(`📚 تاریخچه: ${faNum(cached.candles.length)}/${faNum(config.historyBars)} کندل · آخرین کندل: ${esc(tsTehran(last.ts))} تهران`);
      if (!fresh) L.push("⏳ داده آماده است؛ محاسبهٔ تحلیل الگو در صف اجرا قرار دارد.");
      else if (analysis.signal) {
        const p = analysis.signal;
        L.push(`${p.direction === "LONG" ? "🟢 LONG" : "🔴 SHORT"} · الگوی ${esc(String(p.setup || "-"))} · امتیاز ${faNum(p.score)} از ۱۰۰`);
        L.push(`شباهت تاریخی ${esc(fixed((p.similarity || 0) * 100, 1))}٪ · غلبه سناریو ${esc(fixed((p.dominance || 0) * 100, 1))}٪ · تطبیق‌ها ${faNum(p.matchCount || 0)}`);
        L.push(`ورود ${esc(fmtPrice(p.entry))} · حدضرر ${esc(fmtPrice(p.stopLoss))} · هدف ${esc(fmtPrice(p.takeProfit))} · R:R ${esc(fixed(p.netRR || 0, 2))}`);
        L.push("ℹ️ این مورد کاندیدای الگوریتم است؛ تا زمان تأیید قیمت زنده و ثبت سیگنال، سیگنال صادرشده محسوب نمی‌شود.");
      } else {
        const reason = analysis.reason || analysis.setupRejections?.map((x) => x.code).filter(Boolean).slice(0, 2).join("، ") || "شرایط ستاپ کامل نیست";
        L.push(`⚪ فعلاً سیگنالی نیست · علت: ${esc(String(reason).slice(0, 180))}`);
        if (analysis.patterns) L.push(`تطبیق تاریخی: ${faNum(analysis.patterns.matches?.length || 0)} · غلبه سناریو: ${esc(fixed((analysis.patterns.dominance || 0) * 100, 1))}٪`);
      }
    } else {
      const count = Array.isArray(progress?.candles) ? progress.candles.length : 0;
      L.push(`⏳ دریافت تاریخچه در حال انجام است: ${faNum(count)}/${faNum(config.historyBars)} کندل بسته.`);
      L.push("تا تکمیل داده، تحلیل یا سیگنال معتبر ساخته نمی‌شود.");
    }
  } else {
    L.push("📊 <b>تحلیل چندتایم‌فریمی فیلترها</b>");
  }
  if (!mode.active) for (const tf of snap.timeframes) {
    const r = await db.prepare("SELECT decision,score,details,bar_time,created_at FROM af_scan_log WHERE symbol=? AND timeframe=? ORDER BY id DESC LIMIT 1").bind(sym, tf).first();
    L.push(`⏱ <b>${esc(tf.toUpperCase())}</b>`);
    if (!r) { L.push("   هنوز ارزیابی نشده؛ چند دقیقه بعد دوباره ببینید.", ""); continue; }
    let d = {}; try { d = JSON.parse(r.details || "{}"); } catch { /* ignore */ }
    const res = Array.isArray(d.results) ? d.results : [];
    const net = res.reduce((t, x) => t + (Number(x.c) || 0), 0);
    const bias = net > 2 ? "🟢 گرایش صعودی" : net < -2 ? "🔴 گرایش نزولی" : "⚪ خنثی";
    L.push(`   تصمیم: <b>${esc(DECISION_FA[r.decision] || r.decision)}</b> · ${bias}`);
    L.push(`   امتیاز ستاپ <code>${bar(Number(r.score) || 0)}</code> ${esc(fixed(Number(r.score) || 0, 0))}/100 · کیفیت ${esc(d.quality || "-")}`);
    L.push(`   فیلترها: ✅ موافق ${faNum(d.agree ?? 0)} · ❌ مخالف ${faNum(d.oppose ?? 0)} · از ${faNum(d.active_directional ?? 0)} فیلتر جهت‌دار${Number.isFinite(d.net_rr) ? ` · R:R خالص ${esc(fixed(d.net_rr, 2))}` : ""}`);
    const top = res.filter((x) => x.st === "OK" && Math.abs(Number(x.c) || 0) > 0).sort((a, b) => Math.abs(b.c) - Math.abs(a.c)).slice(0, 3);
    for (const x of top) L.push(`   ${x.c > 0 ? "▲" : "▼"} ${esc(REGISTRY[x.id]?.nameFa || x.id)}: ${esc(String(x.r || "").slice(0, 70))}`);
    const rej = (d.rejections || []).slice(0, 2);
    if (r.decision === "NO_TRADE" && rej.length) for (const x of rej) L.push(`   ⛔ ${esc(faReason(x).slice(0, 110))}`);
    L.push(`   <i>کندل ${esc(tsTehran(Number(r.bar_time)))} تهران</i>`, "");
  }
  const act = await activeSignals(db, sym);
  if (act.length) L.push(`📌 سیگنال فعال روی این ارز: ${act.map((s) => `${s.direction === "LONG" ? "🟢" : "🔴"} ${esc(s.timeframe.toUpperCase())}`).join(" ، ")}`);
  L.push(mode.active ? "<i>این خروجی ارزیابی استراتژی الگو روی آخرین کندل بسته‌شده است؛ کاندیدا با سیگنال ثبت‌شده تفاوت دارد.</i>" : "<i>این تحلیل وضعیت فیلترها روی آخرین کندل بسته‌شده است، نه توصیه معامله.</i>");
  const markup = { inline_keyboard: [[{ text: "🔄 به‌روزرسانی", callback_data: "af:c:" + sym }, { text: "🔔 هشدار قیمت", callback_data: "af:ah:" + sym }], ...act.slice(0, 2).map((s) => [{ text: `📡 رصد ${s.direction === "LONG" ? "🟢" : "🔴"} ${s.timeframe.toUpperCase()}`, callback_data: "af:l:" + s.id }])] };
  return { html: L.join("\n"), markup };
}

// ------------------------------------------------------------------ 🧮 position size
const floorTo = (x, step) => Math.floor(x / step + 1e-9) * step;
export function positionPlan(s, balance, riskPct, contract) {
  const riskUsd = balance * Math.min(riskPct, 1) / 100;
  const perUnit = Math.abs(s.entry - s.stop_loss);
  if (!(perUnit > 0) || !(balance > 0)) return null;
  let qty = riskUsd / perUnit;
  let lots = null;
  if (contract && contract.mult > 0) { lots = floorTo(qty / contract.mult, contract.lot || 1); qty = lots * contract.mult; }
  const notional = qty * s.entry, stopPct = perUnit / s.entry;
  const minLev = notional / balance;
  // keep the (approximate, isolated-margin) liquidation clearly beyond the stop: 1/L must exceed the stop distance with margin
  let safeLev = Math.max(1, Math.floor(0.7 / stopPct));
  if (contract && contract.maxLev > 0) safeLev = Math.min(safeLev, contract.maxLev);
  return { riskUsd: qty * perUnit, qty, lots, notional, stopPct, minLev, safeLev, tooSmall: lots === 0 };
}
export async function sizeView(env, balanceArg, idArg = null) {
  const db = env.DB, st = (await store.snapshot(db)).settings;
  const bal = Number(String(balanceArg || "").replace(/[,$٬]/g, "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  const sigs = idArg ? [await getSignal(db, idArg)].filter(Boolean) : await activeSignals(db);
  if (!(bal > 0) || bal > 1e9) return { html: "🧮 <b>محاسبه حجم پوزیشن</b>\n\nموجودی حساب فیوچرز خود را به دلار بنویسید، مثلاً:\n<code>/size 1000</code>  یا  <code>حجم 1000</code>\n\nربات برای هر سیگنال فعال حساب می‌کند با ریسک " + esc(fixed(st.risk_pct, 2)) + "٪ چه حجمی بگیرید تا اگر حد ضرر خورد، فقط همین مقدار از دست برود." };
  if (!sigs.length) return { html: "🧮 الان سیگنال فعالی برای محاسبه وجود ندارد." };
  let cs = {}; try { cs = (await contracts(env, [...new Set(sigs.map((x) => x.symbol))], { maxAgeMs: 6 * 3600000 })).m; } catch { /* sizes still valid without lot rounding */ }
  const L = [`🧮 <b>حجم پوزیشن</b> برای موجودی <b>${esc(bal.toLocaleString("en-US", { maximumFractionDigits: 2 }))} USDT</b> · ریسک ${esc(fixed(st.risk_pct, 2))}٪`, "━━━━━━━━━━━━━━"];
  for (const s of sigs.filter(isOpen).slice(0, 6)) {
    const c = C(cs[s.symbol]), p = positionPlan(s, bal, st.risk_pct, c);
    L.push(`${s.direction === "LONG" ? "🟢 LONG" : "🔴 SHORT"} <b>${SYM(s.symbol)}</b> ${esc(s.timeframe.toUpperCase())}  ·  ورود <code>${esc(fmtPrice(s.entry))}</code>  حد ضرر <code>${esc(fmtPrice(s.stop_loss))}</code>`);
    if (!p) { L.push("   داده کافی نیست.", ""); continue; }
    if (p.tooSmall) { L.push(`   ⚠️ با این موجودی حتی کوچک‌ترین حجم مجاز KuCoin (${esc(String(c.mult))} ${esc(coinName(s.symbol))}) بیش از ریسک مجاز است؛ وارد نشوید.`, ""); continue; }
    L.push(`   📦 حجم: <b>${esc(fmtPrice(p.qty))} ${esc(coinName(s.symbol))}</b>${p.lots !== null ? ` = ${faNum(p.lots)} قرارداد` : ""} · ارزش <b>${esc(usd(p.notional))}</b>`);
    L.push(`   💸 ضرر در صورت خوردن حد ضرر: <b>${esc(fixed(p.riskUsd, 2))}$</b> (فاصله استاپ ${esc(fixed(p.stopPct * 100, 2))}٪)`);
    L.push(`   ⚙️ حداقل اهرم لازم: ${esc(fixed(Math.max(1, p.minLev), 1))}x · حداکثر اهرم امن: ${faNum(p.safeLev)}x${p.minLev > p.safeLev ? "  ⛔ موجودی برای این ریسک کافی نیست" : ""}`, "");
  }
  L.push("<i>اهرم فقط مارجین را کم می‌کند، نه ریسک را. «اهرم امن» یعنی قیمت لیکوئید (تقریبی، مارجین ایزوله) دورتر از حد ضرر بماند. کارمزد و اسلیپیج حساب نشده است.</i>");
  return { html: L.join("\n") };
}

// ------------------------------------------------------------------ 🔔 price alerts
export const MAX_ALERTS = 10;
let schemaOk = false;
async function ensureAlerts(db) {
  if (schemaOk) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS af_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_user_id TEXT NOT NULL, chat_id TEXT NOT NULL, symbol TEXT NOT NULL, target REAL NOT NULL, side TEXT NOT NULL CHECK (side IN ('above','below')), created_price REAL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), triggered_at TEXT, triggered_price REAL)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS af_alerts_open ON af_alerts(triggered_at, symbol)").run();
  schemaOk = true;
}
export async function addAlert(env, uid, chat, symArg, targetArg) {
  const db = env.DB; await ensureAlerts(db);
  const sym = parseSymbolInput(symArg), target = Number(String(targetArg || "").replace(/[,٬]/g, "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  if (!symArg || !(target > 0)) return { html: alertUsage() };
  let c = null;
  try { c = C((await contracts(env, [sym], { maxAgeMs: 20000 })).m[sym]); } catch (e) { if (!/404000|does not exist/.test(e.message)) throw e; }
  if (!c) return { html: `این ارز در KuCoin Futures (USDT-M) وجود ندارد یا فعال نیست: <b>${SYM(sym)}</b>` };
  if (target > c.last * 3 || target < c.last / 3) return { html: `قیمت هدف خیلی دور از قیمت فعلی است (الان <code>${esc(fmtPrice(c.last))}</code>). عددی بین یک‌سوم تا سه برابر قیمت فعلی بدهید.` };
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM af_alerts WHERE telegram_user_id=? AND triggered_at IS NULL").bind(uid).first()).n;
  if (n >= MAX_ALERTS) return { html: `حداکثر ${faNum(MAX_ALERTS)} هشدار فعال مجاز است. ابتدا یکی را از «🔔 هشدار قیمت» حذف کنید.` };
  const side = target >= c.last ? "above" : "below";
  await db.prepare("INSERT INTO af_alerts(telegram_user_id,chat_id,symbol,target,side,created_price) VALUES(?,?,?,?,?,?)").bind(uid, chat, sym, target, side, c.last).run();
  const dist = ((target - c.last) / c.last) * 100;
  return { html: `🔔 هشدار ثبت شد\n<b>${SYM(sym)}</b> ${side === "above" ? "⬆️ رسیدن به بالای" : "⬇️ رسیدن به زیر"} <code>${esc(fmtPrice(target))}</code>\nقیمت فعلی <code>${esc(fmtPrice(c.last))}</code> (${esc(sign(dist))}٪ فاصله)\n<i>قیمت هر دقیقه بررسی می‌شود.</i>`, markup: alertsMarkupStub() };
}
const alertsMarkupStub = () => ({ inline_keyboard: [[{ text: "📋 هشدارهای من", callback_data: "af:al" }]] });
export function alertUsage() {
  return "🔔 <b>هشدار قیمت</b>\n\nوقتی قیمت یک ارز به عدد دلخواه شما برسد، ربات خبرتان می‌کند.\nمثال:\n<code>/alert BTC 50000</code>\n<code>هشدار ETH 3500</code>\n\nهر کاربر حداکثر " + faNum(MAX_ALERTS) + " هشدار فعال دارد؛ هشدار بعد از اعلام، خودکار حذف می‌شود.";
}
export async function listAlerts(env, uid) {
  const db = env.DB; await ensureAlerts(db);
  const rows = (await db.prepare("SELECT id,symbol,target,side,created_price FROM af_alerts WHERE telegram_user_id=? AND triggered_at IS NULL ORDER BY id").bind(uid).all()).results;
  if (!rows.length) return { html: alertUsage() + "\n\n📭 فعلاً هشدار فعالی ندارید." };
  const L = ["🔔 <b>هشدارهای فعال شما</b>", "━━━━━━━━━━━━━━"];
  for (const r of rows) L.push(`• <b>${SYM(r.symbol)}</b> ${r.side === "above" ? "⬆️" : "⬇️"} <code>${esc(fmtPrice(r.target))}</code>`);
  L.push("", "برای حذف، دکمه‌اش را بزنید. هشدار جدید: <code>/alert BTC 50000</code>");
  return { html: L.join("\n"), markup: { inline_keyboard: rows.map((r) => [{ text: `🗑 ${coinName(r.symbol)} ${r.side === "above" ? "⬆️" : "⬇️"} ${fmtPrice(r.target)}`, callback_data: `af:ad:${r.id}` }]) } };
}
export async function deleteAlert(env, uid, id) {
  const db = env.DB; await ensureAlerts(db);
  const r = await db.prepare("DELETE FROM af_alerts WHERE id=? AND telegram_user_id=? AND triggered_at IS NULL").bind(Number(id), uid).run();
  return (r.meta?.changes || 0) > 0;
}
/** Cron: checks open alerts with /api/v1/ticker (tiny payload), at most `maxSymbols` distinct coins per run (rotating). */
export async function checkAlerts(env, send, { kc = new KuCoin(), now = Date.now(), maxSymbols = 6 } = {}) {
  const db = env.DB; await ensureAlerts(db);
  const open = (await db.prepare("SELECT * FROM af_alerts WHERE triggered_at IS NULL ORDER BY id LIMIT 500").all()).results;
  if (!open.length) return 0;
  const syms = [...new Set(open.map((a) => a.symbol))].sort();
  const start = syms.length > maxSymbols ? (Math.floor(now / 60000) * maxSymbols) % syms.length : 0;
  const pick = new Set(Array.from({ length: Math.min(maxSymbols, syms.length) }, (_, i) => syms[(start + i) % syms.length]));
  const px = {};
  for (const s of pick) { try { const t = await kc.ticker(s); const p = Number(t?.price); if (p > 0) px[s] = p; } catch { /* next minute */ } }
  let n = 0;
  for (const a of open) {
    const last = px[a.symbol];
    if (!last) continue;
    const hit = a.side === "above" ? last >= a.target : last <= a.target;
    if (!hit) continue;
    const upd = await db.prepare("UPDATE af_alerts SET triggered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), triggered_price=? WHERE id=? AND triggered_at IS NULL").bind(last, a.id).run();
    if (!(upd.meta?.changes)) continue;
    n++;
    const move = a.created_price ? ` · از زمان ثبت ${esc(sign(((last - a.created_price) / a.created_price) * 100))}٪` : "";
    try { await send(a.chat_id, `🔔 <b>هشدار قیمت ${SYM(a.symbol)}</b>\n${a.side === "above" ? "⬆️ قیمت به بالای" : "⬇️ قیمت به زیر"} <code>${esc(fmtPrice(a.target))}</code> رسید.\nقیمت فعلی: <code>${esc(fmtPrice(last))}</code>${move}`, { inline_keyboard: [[{ text: "🔬 تحلیل این ارز", callback_data: "af:c:" + a.symbol }]] }); }
    catch (e) { await store.log(db, "WARN", "alerts", `send ${a.id}: ${e.message}`); }
  }
  return n;
}

// ------------------------------------------------------------------ 🗓 daily report (admins)
export async function dailyReport(env, now = Date.now()) {
  const db = env.DB, since = new Date(now - 86400000).toISOString();
  const issued = (await db.prepare("SELECT symbol,timeframe,direction FROM af_signals WHERE created_at>=? ORDER BY created_at").bind(since).all()).results;
  const closed = (await db.prepare("SELECT symbol,timeframe,direction,status,result_r FROM af_signals WHERE closed_at>=? AND result_r IS NOT NULL ORDER BY closed_at").bind(since).all()).results;
  const open = await activeSignals(db);
  const evals = (await db.prepare("SELECT COUNT(*) AS n FROM af_scan_log WHERE created_at>=?").bind(since).first()).n;
  const errs = (await db.prepare("SELECT COUNT(*) AS n FROM af_logs WHERE level='ERROR' AND created_at>=?").bind(since).first()).n;
  const net = closed.reduce((t, x) => t + (x.result_r || 0), 0);
  const L = ["🗓 <b>گزارش روزانه ADNANI FUTURES AI</b>", `<i>۲۴ ساعت گذشته تا ${esc(tsTehran(now))} تهران</i>`, "━━━━━━━━━━━━━━",
    `🔎 ارزیابی‌ها: ${faNum(evals)} · سیگنال جدید: <b>${faNum(issued.length)}</b>`];
  for (const s of issued) L.push(`   ${s.direction === "LONG" ? "🟢" : "🔴"} ${SYM(s.symbol)} ${esc(s.timeframe.toUpperCase())}`);
  L.push(`✅ بسته‌شده: <b>${faNum(closed.length)}</b>${closed.length ? ` · نتیجه خالص <b>${esc(sign(net))}R</b>` : ""}`);
  for (const s of closed) L.push(`   ${s.result_r > 0 ? "✅" : s.result_r < 0 ? "❌" : "➖"} ${SYM(s.symbol)} ${esc(s.timeframe.toUpperCase())} ${esc(sign(s.result_r))}R`);
  L.push(`📌 باز: <b>${faNum(open.length)}</b>${open.length ? " — " + open.map((s) => `${s.direction === "LONG" ? "🟢" : "🔴"} ${SYM(s.symbol)} ${esc(s.timeframe.toUpperCase())}`).join("، ") : ""}`);
  try {
    const snap = (await store.snapshot(db)).settings, m = (await contracts(env, snap.symbols)).m;
    const mv = snap.symbols.map((s) => [s, C(m[s])]).filter(([, c]) => c).sort((a, b) => b[1].chg - a[1].chg);
    if (mv.length) L.push("", `🚀 بیشترین رشد: ${SYM(mv[0][0])} ${esc(sign(mv[0][1].chg * 100))}٪ · 📉 بیشترین افت: ${SYM(mv[mv.length - 1][0])} ${esc(sign(mv[mv.length - 1][1].chg * 100))}٪`);
  } catch { /* market line is optional */ }
  L.push(errs ? `⚠️ خطاهای ثبت‌شده: ${faNum(errs)} (دکمه «⚠️ خطاها»)` : "🟢 بدون خطای ثبت‌شده", "", "<i>نتایج فوروارد تست واقعی است، نه بک‌تست؛ تضمینی برای آینده نیست.</i>");
  return L.join("\n");
}
/** Sends the daily report once per Tehran day at/after 21:00 Tehran. */
export async function maybeDailyReport(env, sendAll, now = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  if (Number(p.hour) < 21) return false;
  const day = `${p.year}-${p.month}-${p.day}`;
  if ((await store.kvGet(env.DB, "report:daily")) === day) return false;
  await store.kvSet(env.DB, "report:daily", day);
  await sendAll(await dailyReport(env, now));
  return true;
}
