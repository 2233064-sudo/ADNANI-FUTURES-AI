// coin display name: KuCoin "XBTUSDTM" -> "BTC-USDT" (internal ids unchanged)
const ds = (x) => { const m = /^([A-Z0-9]+?)USDTM$/.exec(String(x || "")); return m ? `${m[1] === "XBT" ? "BTC" : m[1]}-USDT` : String(x || ""); };
// ADNANI FUTURES AI dashboard (vanilla JS, no external dependencies). All text goes through textContent.
const SECTIONS = [
  ["dashboard", "داشبورد", "Dashboard"], ["scanner", "اسکنر زنده بازار", "Live Market Scanner"], ["signals", "سیگنال‌ها", "Signals"],
  ["history", "تاریخچه سیگنال", "Signal History"], ["filters", "مدیریت فیلترها", "Filter Management"], ["strategy", "تنظیمات استراتژی", "Strategy Settings"],
  ["risk", "مدیریت ریسک", "Risk Management"], ["backtest", "بک‌تست", "Backtesting"], ["performance", "عملکرد", "Performance"],
  ["telegram", "مدیریت تلگرام", "Telegram Management"], ["users", "کاربران و دسترسی‌ها", "Users & Permissions"], ["logs", "لاگ‌های سیستم", "System Logs"],
  ["database", "وضعیت پایگاه داده", "Database Status"], ["api", "وضعیت API", "API Status"], ["health", "سلامت سیستم", "System Health"],
  ["engines", "موتورها و رقابت Shadow", "Engines & Shadow"], ["quality", "کیفیت سیگنال", "Signal Quality"], ["versions", "نسخه‌های استراتژی", "Strategy Versions"],
  ["groups", "گروه‌ها و زیرگروه‌ها", "Groups"], ["cleanup", "پاکسازی و بایگانی", "Cleanup"],
];
let CSRF = null;
const $main = document.getElementById("main");

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "html") throw new Error("no html"); else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}
const fmt = (x, d = 2) => (x === null || x === undefined || Number.isNaN(x) ? "-" : Number(x).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const price = (x) => (x === null || x === undefined ? "-" : Math.abs(x) >= 1000 ? fmt(x, 1) : Math.abs(x) >= 1 ? fmt(x, 4) : fmt(x, 8));
const ts = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "-");
const iso = (s) => (s ? String(s).slice(0, 16).replace("T", " ") : "-");
const pct = (x) => (x === null || x === undefined ? "-" : fmt(x * 100, 1) + "%");
function toast(msg, bad = false) { const t = h("div", { class: "toast " + (bad ? "err" : "") }, msg); document.body.append(t); setTimeout(() => t.remove(), 4500); }
async function api(path, opts = {}) {
  const r = await fetch("/api/" + path, { method: opts.method || "GET", headers: { "content-type": "application/json", ...(opts.method && opts.method !== "GET" ? { "x-csrf-token": CSRF } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: "same-origin" });
  if (r.status === 401) { location.href = "/dashboard/login"; throw new Error("login required"); }
  const j = await r.json().catch(() => ({ ok: false, error: "bad response" }));
  if (!j.ok) throw new Error(j.error || "request failed");
  return j;
}
const post = (path, body) => api(path, { method: "POST", body });
const kpi = (label, value, cls = "") => h("div", { class: "card kpi" }, h("div", { class: "v " + cls }, value), h("div", { class: "l" }, label));
const title = (fa, en) => h("h1", {}, fa, h("small", {}, en));
function table(cols, rows) {
  return h("table", {}, h("thead", {}, h("tr", {}, cols.map((c) => h("th", { class: c.num ? "num" : "" }, c.t)))), h("tbody", {}, rows.length ? rows.map((r) => h("tr", {}, cols.map((c) => h("td", { class: c.num ? "num" : "" }, c.f(r))))) : h("tr", {}, h("td", { colspan: cols.length, class: "muted" }, "داده‌ای وجود ندارد / no data"))));
}
const dir = (d) => h("b", { class: d }, d === "LONG" ? "🟢 LONG" : d === "SHORT" ? "🔴 SHORT" : "⚪ " + (d || "NO TRADE"));
function sigTable(rows) {
  return table([
    { t: "ID", f: (s) => h("a", { href: "#signals/" + encodeURIComponent(s.id) }, s.id) }, { t: "جهت", f: (s) => dir(s.direction) }, { t: "نماد", f: (s) => `${ds(s.symbol)} ${s.timeframe}` },
    { t: "Entry", num: 1, f: (s) => h("span", { class: "entry" }, price(s.entry)) }, { t: "SL", num: 1, f: (s) => h("span", { class: "sl" }, price(s.stop_loss)) }, { t: "TP1", num: 1, f: (s) => h("span", { class: "tp" }, price(s.tp1)) }, { t: "TP2", num: 1, f: (s) => h("span", { class: "tp" }, price(s.tp2)) },
    { t: "امتیاز کیفیت", num: 1, f: (s) => fmt(s.setup_score, 1) }, { t: "Q", f: (s) => s.quality }, { t: "وضعیت", f: (s) => s.status }, { t: "R", num: 1, f: (s) => (s.result_r === null || s.result_r === undefined ? "-" : fmt(s.result_r, 2)) }, { t: "زمان", f: (s) => ts(s.bar_time) },
  ], rows);
}
function curve(points) { // [[label, value]]
  const W = 800, H = 220, P = 24;
  if (points.length < 2) return h("p", { class: "muted" }, "برای نمودار حداقل دو نقطه لازم است.");
  const vs = points.map((p) => p[1]), mn = Math.min(0, ...vs), mx = Math.max(0, ...vs), sp = mx - mn || 1;
  const xy = points.map((p, i) => [P + (i * (W - 2 * P)) / (points.length - 1), H - P - ((p[1] - mn) * (H - 2 * P)) / sp]);
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "chart"); svg.setAttribute("preserveAspectRatio", "none");
  const zero = document.createElementNS(ns, "line"); const zy = H - P - ((0 - mn) * (H - 2 * P)) / sp;
  Object.entries({ x1: P, x2: W - P, y1: zy, y2: zy, stroke: "currentColor", "stroke-opacity": ".25", "stroke-dasharray": "4 4" }).forEach(([k, v]) => zero.setAttribute(k, v));
  const pl = document.createElementNS(ns, "polyline");
  Object.entries({ points: xy.map((p) => p.join(",")).join(" "), fill: "none", stroke: "var(--accent)", "stroke-width": "2", "vector-effect": "non-scaling-stroke" }).forEach(([k, v]) => pl.setAttribute(k, v));
  svg.append(zero, pl);
  return h("div", {}, svg, h("div", { class: "muted" }, `R تجمعی: ${fmt(vs[vs.length - 1], 2)} | کمینه ${fmt(Math.min(...vs), 2)} | بیشینه ${fmt(Math.max(...vs), 2)}`));
}
function metricsCards(m, walkForward = false) {
  return h("div", { class: "grid" }, kpi("تعداد معاملات", m.total_trades), kpi("Win rate", pct(m.win_rate)), kpi("Net R", fmt(m.net_r, 2), m.net_r >= 0 ? "ok" : "err"), kpi("Expectancy R", fmt(m.expectancy_r, 3)),
    kpi("Profit factor", fmt(m.profit_factor, 2)), kpi(walkForward ? "بیشترین DD در یک Fold OOS" : "Max drawdown R", fmt(m.max_drawdown_r, 2)), kpi(walkForward ? "Sharpe تقریبی OOS" : "Sharpe (annualised)", fmt(m.sharpe, 2)), kpi("Net USDT (فرضی)", fmt(m.net_profit_usdt, 0)),
    kpi("Sortino", fmt(m.sortino, 2)), kpi("بیشترین ضرر متوالی", m.max_consecutive_losses ?? "-"),
    kpi("وضعیت نمونه", m.sample_status === "OK" ? "OK" : "INSUFFICIENT_TRADES", m.sample_status === "OK" ? "ok" : "warn"));
}

// ------------------------------------------------------------------ pages
const pages = {};
pages.dashboard = async () => {
  const o = await api("overview");
  const hb = o.heartbeat;
  const [hs, q] = await Promise.all([api("health/summary").catch(() => null), api("quality").catch(() => null)]);
  return [title("داشبورد", "Dashboard"),
    h("div", { class: "grid" }, kpi("وضعیت اسکنر", o.settings.paused ? "⏸ متوقف" : "▶️ فعال", o.settings.paused ? "warn" : "ok"), kpi("آخرین اجرای cron", hb ? Math.round((Date.now() - hb.at) / 1000) + " ثانیه پیش" : "-"),
      kpi("سیگنال‌های فعال", `${o.portfolio.active}/${o.settings.max_concurrent}`), kpi("کل سیگنال‌ها", o.counts.signals), kpi("نتیجه امروز (R)", fmt(o.portfolio.today_r, 2)), kpi("Drawdown (R)", fmt(o.portfolio.drawdown_r, 2)),
      kpi("فیلترهای فعال", `${o.enabled_filters}/${o.total_filters}`), kpi("ارزیابی‌های ثبت‌شده", o.counts.scans)),
    hs ? h("div", { class: "grid" }, kpi("حالت سیستم", "RESEARCH SIGNALS ONLY", "ok"), kpi("Cron", hs.cron.healthy ? "🟢 سالم" : "🔴 تأخیر", hs.cron.healthy ? "ok" : "err"), kpi("KuCoin (آخرین دقیقه)", hs.kucoin.last_minute_rate_limited === null ? "-" : hs.kucoin.last_minute_rate_limited ? "⚠️ محدودیت نرخ 429" : "🟢 عادی", hs.kucoin.last_minute_rate_limited ? "warn" : "ok"),
      kpi("تلگرام", hs.telegram.configured ? "🟢 توکن تنظیم شده" : "⚪ توکن تنظیم نشده", hs.telegram.configured ? "ok" : "warn"), kpi("نمادهای پایش‌شده", hs.counts.symbols), kpi("سیگنال باز", hs.counts.active), kpi("سیگنال بسته", hs.counts.closed), kpi("منقضی", hs.counts.expired), kpi("لغو/نامعتبر", hs.counts.admin_closed),
      kpi("جفت‌های دارای خطا", hs.counts.pair_errors, hs.counts.pair_errors ? "warn" : ""), kpi("آخرین بک‌تست", hs.last_backtest ? `#${hs.last_backtest.id} ${ds(hs.last_backtest.symbol)} ${hs.last_backtest.timeframe}` : "-"),
      q ? kpi("NO TRADE (۷ روز)", q.rejections_7d.no_trade) : null, q ? kpi("رد به دلیل داده ناقص (۷ روز)", q.rejections_7d.data_issues, q.rejections_7d.data_issues ? "warn" : "") : null) : null,
    hs && hs.last_errors.length ? h("details", {}, h("summary", {}, `آخرین خطاها/هشدارها (${hs.last_errors.length})`), table([{ t: "سطح", f: (e) => e.level }, { t: "منبع", f: (e) => e.source }, { t: "پیام", f: (e) => h("span", { class: "reason ltr" }, String(e.message).slice(0, 220)) }, { t: "زمان", f: (e) => iso(e.created_at) }], hs.last_errors)) : null,
    q && q.rejections_7d.top.length ? h("details", {}, h("summary", {}, "دلایل اصلی رد سیگنال (۷ روز)"), table([{ t: "دلیل", f: (x) => h("span", { class: "ltr" }, x[0]) }, { t: "تعداد", num: 1, f: (x) => x[1] }], q.rejections_7d.top)) : null,
    h("h2", {}, "وضعیت جفت‌ها / Pairs"),
    table([{ t: "نماد", f: (p) => ds(p.symbol) }, { t: "TF", f: (p) => p.timeframe }, { t: "آخرین کندل ارزیابی‌شده", f: (p) => ts(p.last_bar) }, { t: "تصمیم", f: (p) => dir(p.last_decision) }, { t: "زمان ارزیابی", f: (p) => iso(p.last_eval_at) }, { t: "خطا", f: (p) => h("span", { class: "err" }, p.last_error || "") }], o.pairs),
    h("div", { class: "row" }, h("button", { onclick: async (e) => { e.target.disabled = true; try { await post("scan-now", {}); toast("اسکن شروع شد؛ چند ثانیه بعد صفحه اسکنر را ببینید."); } catch (x) { toast(x.message, true); } e.target.disabled = false; } }, "🔎 اسکن فوری همه جفت‌ها")),
    h("h2", {}, "آخرین سیگنال‌ها"), sigTable(o.last_signals)];
};
pages.scanner = async () => {
  const s = await api("scanner");
  const out = [title("اسکنر زنده بازار", "Live Market Scanner"), h("p", { class: "muted" }, "هر جفت فقط روی کندل بسته‌شده ارزیابی می‌شود. NO TRADE یعنی شرایط کافی نبود.")];
  for (const p of s.pairs) {
    const d = p.scan && p.scan.details;
    out.push(h("div", { class: "card", style: "margin-bottom:10px" },
      h("div", { class: "row" }, h("b", {}, `${ds(p.symbol)} ${p.timeframe}`), dir(p.scan ? p.scan.decision : null), d ? h("span", { class: "pill" }, `Score ${fmt(d.setup_score, 1)} · موافق ${d.agree} · مخالف ${d.oppose} · فعال ${d.active_directional}`) : null, p.scan ? h("span", { class: "muted" }, ts(p.scan.bar_time) + " · " + fmt(p.scan.elapsed_ms, 2) + " ms") : h("span", { class: "muted" }, "هنوز ارزیابی نشده")),
      d ? h("div", {}, d.rejections.length ? h("ul", {}, d.rejections.map((r) => h("li", { class: "reason" }, r))) : null,
        h("details", {}, h("summary", {}, "نتیجه همه فیلترها"), table([{ t: "فیلتر", f: (r) => s.names[r.id] || r.id }, { t: "وضعیت", f: (r) => r.st }, { t: "رأی", f: (r) => (r.v > 0 ? "⬆️" : r.v < 0 ? "⬇️" : "➖") }, { t: "قدرت", num: 1, f: (r) => fmt(r.s, 2) }, { t: "سهم", num: 1, f: (r) => fmt(r.c, 1) }, { t: "دلیل", f: (r) => h("span", { class: "reason" }, r.r + (r.b && r.b.length ? " | blocks: " + r.b.join(",") : "")) }], d.results))) : null));
  }
  out.push(h("h2", {}, "ارزیابی‌های اخیر"), table([{ t: "#", f: (r) => r.id }, { t: "نماد", f: (r) => `${ds(r.symbol)} ${r.timeframe}` }, { t: "کندل", f: (r) => ts(r.bar_time) }, { t: "تصمیم", f: (r) => dir(r.decision) }, { t: "Score", num: 1, f: (r) => fmt(r.score, 1) }, { t: "ms", num: 1, f: (r) => fmt(r.elapsed_ms, 2) }], s.recent));
  return out;
};
async function regimeLine(s) {
  try {
    const r = await api(`engines/regime?symbol=${encodeURIComponent(s.symbol)}&tf=${encodeURIComponent(s.timeframe)}&bar=${encodeURIComponent(s.bar_time)}`);
    return h("p", {}, "رژیم بازار در کندل صدور: ", h("b", {}, r.regime ? `${r.regime_fa} (${r.regime})` : "ثبت نشده (قبل از فعال شدن موتور رژیم)"));
  } catch { return null; }
}
async function signalDetail(id) {
  const { signal: s } = await api("signal/" + encodeURIComponent(id));
  return [title("جزئیات سیگنال", s.id), h("div", { class: "grid" }, kpi("جهت", dir(s.direction)), kpi("Entry", price(s.entry), "entry"), kpi("Stop Loss", price(s.stop_loss), "sl"), kpi("TP1", price(s.tp1), "tp"), kpi("TP2", price(s.tp2), "tp"), kpi("RR تا TP1", fmt(s.rr, 2)), kpi("Net RR (blended)", fmt(s.risk && s.risk.net_rr_blended, 2)), kpi("امتیاز کیفیت (نه احتمال برد)", `${fmt(s.setup_score, 1)} / ${s.quality}`), kpi("حجم (قرارداد)", s.risk ? s.risk.lots : "-"), kpi("وضعیت", s.status), kpi("نتیجه", s.result_r === null ? "-" : fmt(s.result_r, 2) + "R")),
    h("p", {}, "Confidence: ", h("b", {}, (s.confidence && s.confidence.label) || "Not validated")),
    await regimeLine(s),
    h("h2", {}, "دلایل"), h("ul", {}, (s.reasons || []).map((r) => h("li", {}, r))),
    h("h2", {}, "فیلترها در لحظه صدور"), table([{ t: "فیلتر", f: (r) => r.name }, { t: "وضعیت", f: (r) => r.status }, { t: "رأی", f: (r) => r.vote }, { t: "سهم", num: 1, f: (r) => fmt(r.contribution, 1) }, { t: "دلیل", f: (r) => h("span", { class: "reason" }, r.reason) }], s.filters || []),
    await signalAdminBox(s), ...(await signalEventsBox(s.id)),
    h("p", { class: "muted" }, "سطوح سیگنال پس از انتشار در پایگاه داده قفل هستند (trigger) و بی‌صدا تغییر نمی‌کنند.")];
}
pages.signals = async (arg) => { if (arg) return signalDetail(arg); const a = await api("signals?status=active"), r = await api("signals?status=all&limit=30"); return [title("سیگنال‌ها", "Signals"), h("h2", {}, "فعال"), sigTable(a.signals), h("h2", {}, "اخیر"), sigTable(r.signals)]; };
pages.history = async () => { const r = await api("signals?status=closed&limit=200"); return [title("تاریخچه سیگنال", "Signal History"), sigTable(r.signals)]; };

function paramInput(key, sch, value) {
  if (sch.type === "bool") return h("input", { type: "checkbox", "data-k": key, checked: !!value });
  if (sch.type === "choice") return h("select", { "data-k": key }, sch.choices.map((c) => h("option", { value: c, selected: c === value }, c)));
  if (sch.type === "list") return h("input", { "data-k": key, value: (value || []).join(","), class: "ltr" });
  return h("input", { "data-k": key, type: "number", step: sch.type === "int" ? "1" : "any", min: sch.min, max: sch.max, value, class: "ltr" });
}
function readInputs(root) { const o = {}; root.querySelectorAll("[data-k]").forEach((el) => { o[el.dataset.k] = el.type === "checkbox" ? el.checked : el.value; }); return o; }
pages.filters = async () => {
  const f = await api("filters");
  const out = [title("مدیریت فیلترها", "Filter Management"), h("p", { class: "muted" }, `تغییرات در D1 ذخیره، پس از ری‌استارت حفظ و در audit ثبت می‌شوند. آخرین ارزیابی: ${f.last_eval ? ds(f.last_eval.symbol) + " " + f.last_eval.timeframe + " " + ts(f.last_eval.bar_time) : "-"}`),
    h("div", { class: "row" }, h("button", { class: "danger", onclick: async () => { if (!confirm("همه فیلترها و تنظیمات به پیش‌فرض برگردند؟")) return; try { await post("reset-all", {}); toast("بازنشانی شد"); route(); } catch (e) { toast(e.message, true); } } }, "♻️ بازنشانی همه به پیش‌فرض"))];
  for (const x of f.filters) {
    const card = h("div", { class: "card filter", style: "margin-bottom:10px" });
    const params = h("div", { class: "params" }, Object.entries(x.schema).map(([k, s]) => h("label", { title: s.help || "" }, `${k}${s.min !== undefined ? ` (${s.min}–${s.max})` : ""}`, paramInput(k, s, x.state.params[k]))));
    const toggle = h("input", { type: "checkbox", checked: x.state.enabled, title: "روشن/خاموش" });
    const save = async () => { try { const p = readInputs(params); const reason = prompt(`دلیل تغییر فیلتر ${x.id} (در تاریخچه ثبت می‌شود):`, ""); if (reason === null) return; await post("filters/" + x.id, { enabled: toggle.checked, params: p, version: x.state.version, reason }); toast(`${x.id} ذخیره شد`); route(); } catch (e) { toast(e.message, true); } };
    toggle.addEventListener("change", save);
    const l = x.last;
    card.append(h("div", {}, h("div", { class: "row" }, toggle, h("b", {}, `${x.name_fa} / ${x.name}`), h("span", { class: "pill" }, x.category), x.directional ? null : h("span", { class: "pill warn" }, "فقط مسدودکننده"), x.state.params.required ? h("span", { class: "pill warn" }, "الزامی") : null),
      h("div", { class: "reason" }, `آخرین ارزیابی: ${l ? `${l.st} · رأی ${l.v} · قدرت ${fmt(l.s, 2)} · سهم ${fmt(l.c, 1)} · ${l.r}${l.b && l.b.length ? " · blocks " + l.b.join(",") : ""}` : "-"}`),
      h("div", { class: "reason" }, `نسخه ${x.state.version} · آخرین تغییر ${iso(x.state.updated_at)} توسط ${x.state.updated_by || "-"}`), params),
      h("div", {}, h("button", { onclick: save }, "ذخیره"), " ", h("button", { class: "ghost", onclick: async () => { try { await post(`filters/${x.id}/reset`, {}); toast("پیش‌فرض شد"); route(); } catch (e) { toast(e.message, true); } } }, "پیش‌فرض")));
    out.push(card);
  }
  return out;
};
const settingsTable = (cols, rows) => { const t = table(cols, rows); t.classList.add("settings"); return t; };
async function settingsPage(groups, fa, en, note) {
  const s = await api("settings");
  const out = [title(fa, en), note ? h("p", { class: "muted" }, note) : null];
  const rows = Object.entries(s.schema).filter(([, v]) => groups.includes(v.group));
  out.push(settingsTable([{ t: "کلید", f: ([k]) => h("code", {}, k) }, { t: "مقدار", f: ([k, sch]) => { const inp = paramInput(k, sch, s.values[k]); const b = h("button", { class: "ghost", onclick: async () => { try { const v = inp.type === "checkbox" ? inp.checked : inp.value; const reason = prompt(`دلیل تغییر ${k} (در تاریخچه تغییرات ثبت می‌شود):`, ""); if (reason === null) return; await post("settings", { key: k, value: v, reason }); toast(`${k} ذخیره شد`); } catch (e) { toast(e.message, true); } } }, "ذخیره"); return h("div", { class: "row" }, inp, b); } }, { t: "بازه", f: ([, sch]) => (sch.min !== undefined ? `${sch.min} – ${sch.max}` : sch.type) }, { t: "توضیح", f: ([, sch]) => h("span", { class: "reason" }, sch.help || "") }], rows));
  return out;
}
pages.strategy = () => settingsPage(["scanner", "strategy", "data"], "تنظیمات استراتژی", "Strategy Settings", "نمادها با کاما جدا شوند (مثلاً XBTUSDTM,ETHUSDTM). حداکثر ۶ نماد و ۱۲ جفت به دلیل محدودیت پلن رایگان Cloudflare.");
pages.risk = async () => {
  const o = await api("overview");
  return [...(await settingsPage(["risk"], "مدیریت ریسک", "Risk Management", "ریسک هر معامله حداکثر ۱٪ سرمایه فرضی است. کارمزد، اسلیپیج و فاندینگ در RR و حجم لحاظ می‌شوند.")),
    h("h2", {}, "وضعیت پرتفوی فرضی"), h("div", { class: "grid" }, kpi("سیگنال فعال", o.portfolio.active), kpi("امروز (R)", fmt(o.portfolio.today_r, 2)), kpi("Equity (R)", fmt(o.portfolio.equity_r, 2)), kpi("Peak (R)", fmt(o.portfolio.peak_r, 2)), kpi("Drawdown (R)", fmt(o.portfolio.drawdown_r, 2))),
    await positionCalculator()];
};
// Position-size calculator: the same parity-tested function the engine uses (engine/risk.js positionSize). Nothing is sent anywhere.
async function positionCalculator() {
  const rk = await import("/assets/engine/risk.js");
  const st = await api("settings"), v = st.values;
  const f = (label, val, attrs = {}) => { const i = h("input", { type: "number", step: "any", class: "ltr", value: val, ...attrs }); return [i, h("label", {}, label, i)]; };
  const [eq, eqL] = f("سرمایه فرضی (USDT)", 1000), [rp, rpL] = f("ریسک هر معامله (٪، حداکثر ۱)", Math.min(1, v.risk_pct ?? 1), { max: 1, min: 0.01 });
  const [en, enL] = f("Entry", ""), [sl, slL] = f("Stop Loss", ""), [mul, mulL] = f("ضریب قرارداد (multiplier)", 0.001), [lev, levL] = f("حداکثر اهرم", v.max_leverage ?? 5);
  const dirSel = h("select", {}, h("option", { value: "LONG" }, "LONG"), h("option", { value: "SHORT" }, "SHORT"));
  const out = h("div", {});
  const calc = () => {
    try {
      const e = Number(en.value), s2 = Number(sl.value), d = dirSel.value;
      if (!(e > 0 && s2 > 0)) throw new Error("Entry و Stop Loss را وارد کنید");
      if ((d === "LONG" && !(s2 < e)) || (d === "SHORT" && !(s2 > e))) throw new Error(d === "LONG" ? "در LONG حد ضرر باید زیر Entry باشد" : "در SHORT حد ضرر باید بالای Entry باشد");
      const r = rk.positionSize(e, s2, Number(eq.value), Number(rp.value), v.taker_fee, v.slippage_bps, { multiplier: Number(mul.value), maxLeverage: Number(lev.value) });
      out.replaceChildren(h("div", { class: "grid" }, kpi("حجم (لات)", r.lots), kpi("حجم (کوین)", fmt(r.qty_base, 6)), kpi("ارزش پوزیشن (USDT)", fmt(r.notional, 2)), kpi("اهرم لازم", fmt(r.leverage_needed, 2) + "x"),
        kpi("ریسک مجاز (USDT)", fmt(r.risk_amount, 2)), kpi("ریسک واقعی با هزینه‌ها", fmt(r.actual_risk, 2), r.actual_risk > r.risk_amount ? "warn" : ""), kpi("کارمزد تخمینی", fmt(r.est_fees, 2)), kpi("اسلیپیج تخمینی", fmt(r.est_slippage, 2))),
        r.capped_by_leverage ? h("p", { class: "warn" }, "حجم به دلیل سقف اهرم محدود شد.") : null, r.lots === 0 ? h("p", { class: "warn" }, "با این سرمایه و فاصله حد ضرر حتی یک لات هم مجاز نیست.") : null);
    } catch (x) { out.replaceChildren(h("p", { class: "err" }, x.message)); }
  };
  return h("div", { class: "card" }, h("h2", {}, "ماشین‌حساب حجم پوزیشن"), h("p", { class: "muted" }, "فقط محاسبه است؛ هیچ سفارشی ثبت نمی‌شود. کارمزد و اسلیپیج از تنظیمات فعلی خوانده می‌شود."),
    h("div", { class: "filter" }, h("div", { class: "params" }, h("label", {}, "جهت", dirSel), eqL, rpL, enL, slL, mulL, levL)), h("div", { class: "row" }, h("button", { onclick: calc }, "محاسبه")), out);
}

pages.backtest = async () => {
  const [st, perf] = await Promise.all([api("settings"), api("performance")]);
  const sym = h("select", {}, st.values.symbols.map((s) => h("option", { value: s }, ds(s))));
  const tf = h("select", {}, ["15m", "30m", "1h", "2h", "4h", "8h", "12h", "1d"].map((t) => h("option", { value: t, selected: t === st.values.timeframes[0] }, t)));
  const days = h("input", { type: "number", min: 30, max: 400, value: 365, class: "ltr", style: "width:90px" });
  const mode = h("select", {}, h("option", { value: "backtest" }, "Backtest (کل دوره)"), h("option", { value: "walkforward" }, "Walk-forward OOS"));
  const folds = h("input", { type: "number", min: 2, max: 8, value: 4, class: "ltr", style: "width:70px" });
  const bar = h("div", {}); const prog = h("div", { class: "progress" }, bar); const status = h("div", { class: "muted" }, ""); const result = h("div", {});
  const run = h("button", {}, "▶️ اجرا روی داده واقعی KuCoin");
  const exportBtn = h("button", { disabled: true }, "📥 دانلود کندل‌ها و تنظیمات");
  let lastDataset = null;
  exportBtn.addEventListener("click", () => {
    if (!lastDataset) return;
    const blob = new Blob([JSON.stringify(lastDataset)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ADNANI-" + lastDataset.symbol + "-" + lastDataset.timeframe + "-" + lastDataset.requested_days + "d-" + lastDataset.dataset_sha256.slice(0, 8) + "-dataset.json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  run.addEventListener("click", async () => {
    run.disabled = true; exportBtn.disabled = true; lastDataset = null; result.replaceChildren(); bar.style.width = "0";
    const [fl, ss] = await Promise.all([api("filters"), api("settings")]);
    const snapshot = { settings: ss.values, filters: Object.fromEntries(fl.filters.map((x) => [x.id, { enabled: x.state.enabled, params: x.state.params }])) };
    const w = new Worker("/assets/bt-worker.js", { type: "module" });
    w.onmessage = async (ev) => {
      const m = ev.data;
      if (m.type === "progress") { if (m.p !== null) bar.style.width = Math.round(m.p * 100) + "%"; status.textContent = m.text; return; }
      w.terminate(); run.disabled = false;
      if (m.type === "error") { status.textContent = "❌ " + m.error; exportBtn.disabled = true; return; }
      lastDataset = m.dataset || null;
      exportBtn.disabled = !lastDataset;
      bar.style.width = "100%"; status.textContent = `✅ انجام شد در ${fmt(m.seconds, 1)} ثانیه · ${m.candles} کندل · ${m.gaps} گپ داده · ${lastDataset ? "داده خام آماده دانلود" : "بسته داده در دسترس نیست"}`;
      const r = m.result;
      result.append(h("h2", {}, mode.value === "walkforward" ? "نتیجه Out-of-sample (واک‌فوروارد)" : "نتیجه بک‌تست"), metricsCards(r.metrics, mode.value === "walkforward"));
      if (r.overfitting) result.append(h("div", { class: "card" }, h("b", {}, "تشخیص Overfitting: "), r.overfitting.flags.length ? h("ul", {}, r.overfitting.flags.map((f) => h("li", { class: "warn" }, f))) : h("span", { class: "ok" }, "هشداری نیست"), h("div", { class: "reason" }, `میانگین expectancy درون‌نمونه ${fmt(r.overfitting.mean_is_expectancy, 3)} · برون‌نمونه ${fmt(r.overfitting.mean_oos_expectancy, 3)}`)),
        table([{ t: "Fold", f: (f) => f.fold }, { t: "Optimizer", f: (f) => f.optimization_status === "INSUFFICIENT_TRADES" ? "نمونه ناکافی؛ پارامتر پایه" : "بهینه‌سازی معتبر" }, { t: "IS/OOS bars", f: (f) => `${f.is_bars}/${f.oos_bars}` }, { t: "best params", f: (f) => h("span", { class: "ltr" }, JSON.stringify(f.best_params)) }, { t: "IS trades/exp", f: (f) => `${f.is.total_trades} / ${fmt(f.is.expectancy_r, 3)}` }, { t: "OOS trades/exp", f: (f) => `${f.oos.total_trades} / ${fmt(f.oos.expectancy_r, 3)}` }], r.folds));
      let eq = 0; result.append(h("h2", {}, mode.value === "walkforward" ? "R تجمعی معاملات OOS (تجمیعی)" : "منحنی R"), curve(r.trades.map((t) => [t.exit_ts, (eq += t.result_r)])));
      if (mode.value === "walkforward") result.append(h("p", { class: "muted" }, "هشدار روش‌شناسی: هر Fold یک پنجره آزمون مستقل است و وضعیت پورتفو در مرز Fold ریست می‌شود. نمودار R فقط جمع معاملات OOS را به‌ترتیب نشان می‌دهد و منحنی سرمایه پیوسته نیست. Max DD برابر بیشترین افت در یک Fold است؛ Sharpe نیز از معاملات OOS در پنجره‌های جداگانه به‌صورت تجمیعی برآورد شده است."));
      result.append(h("h2", {}, "معاملات"), table([{ t: "ورود", f: (t) => ts(t.entry_ts) }, { t: "جهت", f: (t) => dir(t.direction) }, { t: "Entry", num: 1, f: (t) => price(t.entry) }, { t: "SL", num: 1, f: (t) => price(t.stop_loss) }, { t: "وضعیت", f: (t) => t.status }, { t: "R", num: 1, f: (t) => fmt(t.result_r, 2) }, { t: "Q", f: (t) => t.quality }], r.trades.slice(-300)));
      try { const sv = await post("backtests", { kind: mode.value, symbol: sym.value, timeframe: tf.value, start_ms: m.start_ms, end_ms: m.end_ms, bars: r.metrics.bars_evaluated || m.bars, settings: snapshot.settings, trades: r.trades, overfitting: r.overfitting || null, folds: r.folds || null, gaps: m.gaps, candles: m.candles, data_sha256: m.sha256 }); toast(`نتیجه با شناسه ${sv.id} ذخیره شد (برای Confidence استفاده می‌شود).`); } catch (e) { toast("ذخیره نشد: " + e.message, true); }
    };
    w.onerror = (e) => { run.disabled = false; status.textContent = "❌ " + (e.message || "worker error"); };
    w.postMessage({ symbol: sym.value, tf: tf.value, days: Number(days.value), mode: mode.value, folds: Number(folds.value), snapshot });
  });
  return [title("بک‌تست", "Backtesting"),
    h("p", { class: "muted" }, "بک‌تست در مرورگر شما با همان موتور سیگنال (کد یکسان با سرور، تست‌شده با پیاده‌سازی مرجع) روی کندل‌های واقعی و بسته‌شده KuCoin اجرا می‌شود؛ بدون نگاه به آینده، با کارمزد، اسلیپیج و فاندینگ واقعی. فیلترهای Order-flow در بک‌تست NO_DATA هستند چون KuCoin تاریخچه عمومی آن‌ها را ندارد. نتایج تاریخی هستند، نه عملکرد واقعی."),
    h("div", { class: "card" }, h("div", { class: "row" }, "نماد", sym, "تایم‌فریم", tf, "روز", days, "حالت", mode, "Folds", folds, run, exportBtn), prog, status), result,
    h("h2", {}, "اجراهای ذخیره‌شده"), table([{ t: "#", f: (r) => r.id }, { t: "نوع", f: (r) => r.kind }, { t: "نماد", f: (r) => `${ds(r.symbol)} ${r.timeframe}` }, { t: "بازه", f: (r) => `${ts(r.start_ms).slice(0, 10)} → ${ts(r.end_ms).slice(0, 10)}` }, { t: "Trades", num: 1, f: (r) => r.metrics.total_trades }, { t: "Net R", num: 1, f: (r) => fmt(r.metrics.net_r, 2) }, { t: "PF", num: 1, f: (r) => fmt(r.metrics.profit_factor, 2) }, { t: "هشدار", f: (r) => h("span", { class: "warn" }, (r.extra.flags || []).map((f) => f.split(":")[0]).join(", ")) }, { t: "زمان", f: (r) => iso(r.created_at) }], perf.runs)];
};
pages.performance = async () => {
  const p = await api("performance");
  return [title("عملکرد", "Performance"), h("p", { class: "muted" }, "فوروارد تست = سیگنال‌های واقعاً صادرشده و بسته‌شده روی بازار زنده (نه بک‌تست). تا قبل از ۳۰ معامله، آمار معنادار نیست و Confidence نمایش داده نمی‌شود."),
    h("h2", {}, "فوروارد تست (همه جفت‌ها)"), metricsCards(p.forward), curve(p.equity_curve),
    h("h2", {}, "به تفکیک جفت"), table([{ t: "جفت", f: ([k]) => k }, { t: "Trades", num: 1, f: ([, m]) => m.total_trades }, { t: "Win", num: 1, f: ([, m]) => pct(m.win_rate) }, { t: "Net R", num: 1, f: ([, m]) => fmt(m.net_r, 2) }, { t: "Exp", num: 1, f: ([, m]) => fmt(m.expectancy_r, 3) }], Object.entries(p.forward_by_pair)),
    h("h2", {}, "بک‌تست‌ها (تاریخی)"), table([{ t: "#", f: (r) => r.id }, { t: "نوع", f: (r) => r.kind }, { t: "جفت", f: (r) => `${ds(r.symbol)} ${r.timeframe}` }, { t: "Trades", num: 1, f: (r) => r.metrics.total_trades }, { t: "Win", num: 1, f: (r) => pct(r.metrics.win_rate) }, { t: "Net R", num: 1, f: (r) => fmt(r.metrics.net_r, 2) }, { t: "MaxDD", num: 1, f: (r) => fmt(r.metrics.max_drawdown_r, 2) }, { t: "هشدار", f: (r) => h("span", { class: "warn" }, (r.extra.flags || []).join(" | ")) }], p.runs)];
};
pages.telegram = async () => {
  const t = await api("telegram");
  return [title("مدیریت تلگرام", "Telegram Management"), h("div", { class: "grid" }, kpi("ربات", t.bot ? "@" + t.bot.username : "❌"), kpi("Webhook", t.webhook && t.webhook.configured ? "✅ متصل" : "❌", t.webhook && t.webhook.configured ? "ok" : "err"), kpi("پیام در صف", t.webhook ? t.webhook.pending : "-"), kpi("مشترکین سیگنال", t.signal_subscribers), kpi("مدیران", t.admins.length)),
    t.webhook && t.webhook.last_error ? h("p", { class: "warn" }, "آخرین خطای webhook: " + t.webhook.last_error) : null, t.error ? h("p", { class: "err" }, t.error) : null,
    h("p", { class: "muted" }, "توکن ربات فقط به‌صورت Secret در Cloudflare نگهداری می‌شود و هرگز نمایش داده نمی‌شود. Webhook با هدر X-Telegram-Bot-Api-Secret-Token احراز می‌شود."),
    ...(await settingsPage(["telegram"], "تنظیمات ارسال", "Delivery")).slice(1),
    h("div", { class: "row" }, h("button", { onclick: async () => { try { await post("telegram/test", {}); toast("پیام آزمایشی ارسال شد"); } catch (e) { toast(e.message, true); } } }, "ارسال پیام آزمایشی به من")),
    h("p", { class: "muted" }, "مدیریت اشتراک‌ها، درخواست عضویت و ارسال پیام همگانی از پنل تلگرام (👥 کاربران، 🛂 درخواست‌ها، 💎 تعرفه‌ها، 📣 ارسال پیام) انجام می‌شود.")];
};
pages.users = async () => {
  const u = await api("users");
  const idIn = h("input", { placeholder: "Telegram user id", class: "ltr" });
  return [title("کاربران و دسترسی‌ها", "Users & Permissions"), h("div", { class: "grid" }, kpi("کاربران", u.users.length), kpi("درخواست‌های در انتظار", u.pending_requests ?? "-"), kpi("طرح‌ها", u.plans.length)),
    h("h2", {}, "مدیران"), h("div", { class: "row" }, idIn, h("button", { onclick: async () => { try { await post("users/admin", { id: idIn.value.trim(), action: "add" }); toast("اضافه شد"); route(); } catch (e) { toast(e.message, true); } } }, "افزودن مدیر"), h("button", { class: "danger", onclick: async () => { if (!confirm("حذف مدیر؟")) return; try { await post("users/admin", { id: idIn.value.trim(), action: "remove" }); toast("حذف شد"); route(); } catch (e) { toast(e.message, true); } } }, "حذف مدیر")),
    h("p", { class: "muted" }, `مدیران ثابت (Cloudflare ADMIN_TELEGRAM_IDS): ${u.env_admins.join(", ")}`),
    h("h2", {}, "کاربران ربات"), table([{ t: "ID", f: (x) => x.telegram_user_id }, { t: "نام", f: (x) => `${x.first_name || ""} ${x.username ? "@" + x.username : ""}` }, { t: "وضعیت", f: (x) => x.status }, { t: "طرح", f: (x) => x.plan || "-" }, { t: "انقضا", f: (x) => iso(x.expires_at) }, { t: "مدیر", f: (x) => (x.is_admin ? "✅" : "") }, { t: "عضویت", f: (x) => iso(x.joined_at) }], u.users),
    h("h2", {}, "طرح‌های اشتراک"), table([{ t: "#", f: (p) => p.id }, { t: "عنوان", f: (p) => p.title }, { t: "امکانات", f: (p) => h("span", { class: "ltr reason" }, p.features_json) }, { t: "فعال", f: (p) => (p.is_active ? "✅" : "⛔") }], u.plans)];
};
pages.logs = async () => {
  const [l, a] = await Promise.all([api("logs"), api("audit")]);
  return [title("لاگ‌های سیستم", "System Logs"), table([{ t: "زمان", f: (x) => iso(x.created_at) }, { t: "سطح", f: (x) => h("b", { class: x.level === "ERROR" ? "err" : x.level === "WARN" ? "warn" : "" }, x.level) }, { t: "منبع", f: (x) => x.source }, { t: "پیام", f: (x) => h("span", { class: "reason" }, x.message) }], l.logs),
    h("h2", {}, "Audit تغییرات تنظیمات"), table([{ t: "زمان", f: (x) => iso(x.created_at) }, { t: "کاربر", f: (x) => x.actor }, { t: "نوع", f: (x) => x.kind }, { t: "هدف", f: (x) => x.target }, { t: "قبلی", f: (x) => h("span", { class: "reason ltr" }, String(x.old_value || "").slice(0, 160)) }, { t: "جدید", f: (x) => h("span", { class: "reason ltr" }, String(x.new_value || "").slice(0, 160)) }], a.audit)];
};
pages.database = async () => {
  const d = await api("database");
  return [title("وضعیت پایگاه داده", "Database Status"), h("div", { class: "grid" }, kpi("موتور", d.engine), kpi("زمان شمارش", d.latency_ms + " ms")),
    h("h2", {}, "جدول‌های موتور سیگنال (af_*)"), table([{ t: "جدول", f: ([k]) => k }, { t: "ردیف‌ها", num: 1, f: ([, v]) => (v === null ? "❌" : fmt(v, 0)) }], d.af_tables.map((t) => [t, d.tables[t]])),
    h("h2", {}, "جدول‌های موجود قبلی (حفظ‌شده، بدون تغییر)"), table([{ t: "جدول", f: ([k]) => k }, { t: "ردیف‌ها", num: 1, f: ([, v]) => (v === null ? "❌" : fmt(v, 0)) }], d.legacy_tables.map((t) => [t, d.tables[t]]))];
};
pages.api = async () => {
  const a = await api("api-status");
  const st = (x) => (x.ok ? h("b", { class: "ok" }, "✅ " + (x.latency_ms !== undefined ? x.latency_ms + " ms" : "")) : h("b", { class: "err" }, "❌ " + x.error));
  return [title("وضعیت API", "API Status"), h("div", { class: "grid" }, h("div", { class: "card kpi" }, h("div", { class: "v" }, st(a.kucoin)), h("div", { class: "l" }, "KuCoin Futures public API" + (a.kucoin.ok ? ` · clock skew ${a.kucoin.clock_skew_ms} ms` : ""))), h("div", { class: "card kpi" }, h("div", { class: "v" }, st(a.telegram)), h("div", { class: "l" }, "Telegram Bot API")), h("div", { class: "card kpi" }, h("div", { class: "v" }, st(a.d1)), h("div", { class: "l" }, "Cloudflare D1"))),
    h("p", {}, a.note), h("ul", { class: "ltr" }, a.endpoints.map((e) => h("li", {}, e)))];
};
pages.health = async () => {
  const x = await api("health");
  return [title("سلامت سیستم", "System Health"), h("div", { class: "grid" }, kpi("Cron", x.cron.healthy ? "🟢 سالم" : "🔴 تأخیر", x.cron.healthy ? "ok" : "err"), kpi("آخرین اجرا", x.cron.age_s === null ? "-" : x.cron.age_s + " s"), kpi("خطاهای ۲۴ ساعت", x.errors_24h, x.errors_24h ? "warn" : "ok"), kpi("CPU موتور (میانگین/بیشینه)", `${fmt(x.engine_cpu_ms.avg_ms, 2)} / ${fmt(x.engine_cpu_ms.max_ms, 2)} ms`)),
    h("p", { class: "muted" }, x.plan), x.pair_errors.length ? table([{ t: "جفت", f: (p) => `${ds(p.symbol)} ${p.timeframe}` }, { t: "خطا", f: (p) => h("span", { class: "err" }, p.last_error) }], x.pair_errors) : h("p", { class: "ok" }, "هیچ جفتی خطای داده ندارد."),
    h("h2", {}, "آخرین اجرای cron"), h("pre", {}, JSON.stringify(x.cron.last, null, 2))];
};


// ------------------------------------------------------------------ research upgrade pages
let ROLE = "VIEWER";
const ROLE_FA = { SUPER_ADMIN: "مدیر ارشد", ADMIN: "مدیر", GROUP_MANAGER: "مدیر گروه", SUBGROUP_MANAGER: "مدیر زیرگروه", ANALYST: "تحلیل‌گر", VIEWER: "مشاهده‌گر" };
const SECTION_ROLES = { // server enforces the same rules; this only hides pages the server would refuse
  cleanup: ["SUPER_ADMIN", "ADMIN"], versions: ["SUPER_ADMIN", "ADMIN", "ANALYST"], groups: ["SUPER_ADMIN", "ADMIN", "GROUP_MANAGER", "SUBGROUP_MANAGER"],
  filters: ["SUPER_ADMIN", "ADMIN", "ANALYST"], strategy: ["SUPER_ADMIN", "ADMIN", "ANALYST"], risk: ["SUPER_ADMIN", "ADMIN", "ANALYST"], backtest: ["SUPER_ADMIN", "ADMIN", "ANALYST"],
  performance: ["SUPER_ADMIN", "ADMIN", "ANALYST"], history: ["SUPER_ADMIN", "ADMIN", "ANALYST"], telegram: ["SUPER_ADMIN", "ADMIN"], users: ["SUPER_ADMIN", "ADMIN"], logs: ["SUPER_ADMIN", "ADMIN"],
  database: ["SUPER_ADMIN", "ADMIN"], api: ["SUPER_ADMIN", "ADMIN"], engines: ["SUPER_ADMIN", "ADMIN", "ANALYST"], scanner: ["SUPER_ADMIN", "ADMIN", "ANALYST", "VIEWER"],
};
const canSee = (id) => !SECTION_ROLES[id] || SECTION_ROLES[id].includes(ROLE);
function modal(children) {
  const box = h("div", { class: "modal-bg" }, h("div", { class: "modal card" }, children));
  box.addEventListener("click", (e) => { if (e.target === box) box.remove(); });
  document.body.append(box);
  return box;
}

pages.quality = async () => {
  const q = await api("quality");
  const mini = (rows) => table([{ t: "ID", f: (s) => h("a", { href: "#signals/" + encodeURIComponent(s.id) }, s.id) }, { t: "جهت", f: (s) => dir(s.direction) }, { t: "نماد", f: (s) => `${ds(s.symbol)} ${s.timeframe}` },
    { t: "Score", num: 1, f: (s) => fmt(s.setup_score, 1) }, { t: "Q", f: (s) => s.quality }, { t: "وضعیت", f: (s) => s.lifecycle }, { t: "زمان باقی‌مانده", f: (s) => (s.minutes_left === null ? "-" : s.minutes_left + " دقیقه") }], rows);
  const r = q.rejections_7d;
  return [title("کیفیت سیگنال", "Signal Quality"), h("p", { class: "muted" }, "برچسب کیفیت، احتمال قطعی موفقیت نیست؛ تا اثبات مزیت آماری OOS فقط برای پژوهش است. " + q.note),
    h("div", { class: "grid" }, kpi("ارزیابی‌های ۷ روز", r.evaluations), kpi("NO TRADE", r.no_trade), kpi("رد به دلیل داده ناقص", r.data_issues, r.data_issues ? "warn" : ""), kpi("رد به دلیل تأخیر (stale)", r.stale, r.stale ? "warn" : ""),
      kpi("سیگنال کیفیت A", q.high_quality.length), kpi("نزدیک انقضا", q.near_expiry.length), kpi("تضاد با تایم‌فریم بالاتر", q.htf_conflicts.length, q.htf_conflicts.length ? "warn" : "")),
    h("h2", {}, "بهترین سیگنال‌های فعال"), mini(q.best), h("h2", {}, "نزدیک به انقضا"), mini(q.near_expiry), h("h2", {}, "دارای تضاد با تایم‌فریم بالاتر"), mini(q.htf_conflicts),
    h("h2", {}, "رایج‌ترین دلایل رد (۷ روز)"), table([{ t: "دلیل", f: (x) => h("span", { class: "ltr" }, x[0]) }, { t: "تعداد", num: 1, f: (x) => x[1] }], r.top),
    h("h2", {}, "ستاپ‌های امتیازدار ولی ردشده (Score ≥ 30)"), table([{ t: "نماد", f: (x) => `${ds(x.symbol)} ${x.timeframe}` }, { t: "زمان", f: (x) => ts(x.bar_time) }, { t: "Score", num: 1, f: (x) => fmt(x.score, 1) }, { t: "دلایل", f: (x) => h("span", { class: "reason ltr" }, (x.rej || []).join(" · ")) }], q.rejected_recent)];
};

pages.cleanup = async () => {
  const c = await api("cleanup");
  const out = [title("مدیریت و پاک‌سازی سیگنال‌ها", "Signal Management & Cleanup"),
    h("p", { class: "muted" }, "هیچ سیگنالی حذف نمی‌شود: پاک‌سازی سیگنال‌ها فقط آن‌ها را از فهرست‌ها آرشیو می‌کند و در آمار عملکرد باقی می‌مانند. سیگنال‌های فعال هرگز آرشیو نمی‌شوند. حذف دائمی فقط برای کش و لاگ‌های قدیمی است و تأیید دوم (تایپ DELETE) می‌خواهد.")];
  const boxes = c.actions.map((a) => { const cb = h("input", { type: "checkbox", value: a.id }); return [a, cb]; });
  const sel = { symbol: h("input", { class: "ltr", placeholder: "XBTUSDTM" }), timeframe: h("input", { class: "ltr", placeholder: "1h" }), status: h("input", { class: "ltr", placeholder: "SL / EXPIRED / TP1_TP2" }), from: h("input", { type: "date" }), to: h("input", { type: "date" }) };
  const params = () => { const p = {}; for (const [k, el] of Object.entries(sel)) if (el.value) p[k] = el.value; return p; };
  let running = null;
  const stopBtn = h("button", { class: "danger", disabled: true, onclick: async () => { if (!running) return; try { await post("cleanup/cancel", { run_id: running }); toast("درخواست توقف ثبت شد"); } catch (e) { toast(e.message, true); } } }, "⏹ توقف عملیات");
  async function run(actions) {
    if (!actions.length) return toast("حداقل یک عملیات را انتخاب کنید", true);
    let pv; try { pv = await post("cleanup/preview", { actions, params: params() }); } catch (e) { return toast(e.message, true); }
    const confirmIn = h("input", { class: "ltr", placeholder: "DELETE" });
    const go = h("button", { onclick: async () => {
      if (pv.requires_delete_confirmation && confirmIn.value !== "DELETE") return toast("برای حذف دائمی، DELETE را دقیقاً تایپ کنید", true);
      go.disabled = true; running = pv.run_id; stopBtn.disabled = false;
      try { const r = await post("cleanup/execute", { run_id: pv.run_id, token: pv.token, confirm_text: confirmIn.value });
        m.querySelector(".modal").replaceChildren(h("h2", {}, `گزارش اجرای #${r.run_id}: ${r.status}`), table([{ t: "عملیات", f: (x) => x[0] }, { t: "تعداد اثرگذار", num: 1, f: (x) => x[1].affected }, { t: "دائمی", f: (x) => (x[1].permanent ? "بله" : "خیر") }], Object.entries(r.actions)), h("button", { onclick: () => { m.remove(); route(); } }, "بستن"));
      } catch (e) { toast(e.message, true); go.disabled = false; } finally { running = null; stopBtn.disabled = true; }
    } }, pv.requires_delete_confirmation ? "⚠️ تأیید و اجرا (شامل حذف دائمی)" : "✅ تأیید و اجرا");
    const m = modal([h("h2", {}, `پیش‌نمایش #${pv.run_id} – مجموع ${pv.total} مورد`), table([{ t: "عملیات", f: (i) => i.label || i.id }, { t: "تعداد", num: 1, f: (i) => i.count }], pv.items),
      h("p", { class: "muted" }, `این پیش‌نمایش ${Math.round(pv.expires_in_s / 60)} دقیقه اعتبار دارد و فقط توسط شما قابل اجراست.`),
      pv.requires_delete_confirmation ? h("label", {}, "تأیید دوم – DELETE را تایپ کنید:", confirmIn) : null,
      h("div", { class: "row" }, pv.total ? go : h("span", { class: "muted" }, "موردی برای اجرا نیست."), h("button", { class: "ghost", onclick: () => m.remove() }, "انصراف"))]);
  }
  out.push(h("div", { class: "card" }, h("h2", {}, "عملیات"), h("div", { class: "params" }, boxes.map(([a, cb]) => h("label", { class: "chk" }, cb, a.label, a.permanent ? h("span", { class: "pill warn" }, "حذف دائمی") : null))),
    h("h2", {}, "فیلتر پاک‌سازی انتخابی"), h("div", { class: "params" }, h("label", {}, "نماد", sel.symbol), h("label", {}, "تایم‌فریم", sel.timeframe), h("label", {}, "وضعیت", sel.status), h("label", {}, "از تاریخ", sel.from), h("label", {}, "تا تاریخ", sel.to)),
    h("div", { class: "row" },
      h("button", { onclick: () => run(boxes.filter(([, cb]) => cb.checked).map(([a]) => a.id)) }, "👁 پیش‌نمایش عملیات انتخاب‌شده"),
      h("button", { class: "primary", onclick: () => run(["archive_expired", "archive_cancelled", "archive_invalidated", "invalidate_duplicates", "invalidate_stale", "archive_closed", "purge_cache"]) }, "🧠 اجرای پاک‌سازی هوشمند"), stopBtn),
    h("p", { class: "muted" }, "پاک‌سازی هوشمند: آرشیو منقضی/لغوشده/نامعتبر/بسته‌شده، علامت‌گذاری تکراری‌ها و سیگنال‌های قدیمی در فهرست فعال و پاک‌سازی کش؛ لاگ‌ها جدا و فقط با تأیید DELETE.")));
  const pol = c.policy;
  out.push(h("div", { class: "card" }, h("h2", {}, "پاک‌سازی خودکار دوره‌ای"), h("p", {}, `وضعیت: ${pol.auto_cleanup ? "فعال (روزی یک بار، ساعت ۰۳ UTC)" : "غیرفعال"} · عملیات: ${(pol.auto_cleanup_actions || []).join(", ") || "-"} · نگهداری لاگ: ${pol.log_retention_days} روز · نگهداری لاگ اسکن: ${pol.scan_log_retention_days} روز`),
    h("p", { class: "muted" }, "افزودن purge_logs به عملیات خودکار، رضایت صریح و ثبت‌شده در audit برای حذف دائمی لاگ‌های قدیمی است."), ...(await settingsPage(["maintenance"], "سیاست نگهداری", "Retention Policy", null)).slice(1)));
  out.push(h("h2", {}, "تاریخچه اجرای پاک‌سازی"), table([{ t: "#", f: (r) => r.id }, { t: "وضعیت", f: (r) => r.status }, { t: "عملیات", f: (r) => h("span", { class: "ltr" }, r.actions.join(", ")) }, { t: "نتیجه", f: (r) => (r.result ? Object.entries(r.result.actions || {}).map(([k, v]) => `${k}: ${v.affected}`).join(" · ") : r.preview ? "پیش‌نمایش: " + r.preview.items.map((i) => i.count).join("/") : "-") }, { t: "توسط", f: (r) => r.actor }, { t: "زمان", f: (r) => iso(r.created_at) }], c.runs));
  return out;
};

pages.groups = async (arg) => {
  const g = await api("groups");
  const byId = new Map(g.groups.map((x) => [x.id, x]));
  const kids = (pid) => g.groups.filter((x) => x.parent_id === pid || (pid === null && !byId.has(x.parent_id) && x.parent_id !== null && false));
  const roots = g.groups.filter((x) => x.parent_id === null || !byId.has(x.parent_id));
  const tree = h("ul", { class: "tree" });
  const walk = (list, ul) => { for (const x of list) { const li = h("li", {}, h("a", { href: "#groups/" + x.id }, x.name), ` · ${x.members} عضو`, x.enabled ? "" : h("span", { class: "pill warn" }, "غیرفعال"), x.effective && !x.effective.enabled ? h("span", { class: "pill warn" }, "غیرفعال به دلیل والد") : null); const sub = g.groups.filter((y) => y.parent_id === x.id); if (sub.length) { const u = h("ul"); walk(sub, u); li.append(u); } ul.append(li); } };
  walk(roots, tree);
  const out = [title("گروه‌ها و زیرگروه‌ها", "Groups & Subgroups"), h("p", { class: "muted" }, `نقش شما: ${ROLE_FA[ROLE] || ROLE}. وراثت: زیرگروه ← گروه والد ← پیش‌فرض سیستم؛ منبع هر مقدار نمایش داده می‌شود. همه تغییرات نسخه‌دار و در audit ثبت می‌شوند.`)];
  const nameIn = h("input", { placeholder: "نام گروه" }), parentSel = h("select", {}, g.can_create_root ? h("option", { value: "" }, "— گروه اصلی —") : null, g.groups.map((x) => h("option", { value: x.id }, x.effective.path.join(" / "))));
  out.push(h("div", { class: "card" }, h("h2", {}, "ساخت گروه / زیرگروه"), h("div", { class: "row" }, nameIn, parentSel, h("button", { onclick: async () => { try { const r = await post("groups", { name: nameIn.value, parent_id: parentSel.value || null }); toast("ساخته شد"); location.hash = "#groups/" + r.id; } catch (e) { toast(e.message, true); } } }, "➕ ساخت"))));
  out.push(h("div", { class: "card" }, h("h2", {}, "ساختار"), g.groups.length ? tree : h("p", { class: "muted" }, "هنوز گروهی وجود ندارد.")));
  if (arg) {
    const d = await api("groups/" + arg);
    const eff = d.effective, own = d.group.settings || {};
    const inputs = {};
    const rows = Object.entries(g.schema).map(([k, sp]) => {
      const v = k in own ? own[k] : eff.settings[k];
      const el = sp.type === "bool" ? h("input", { type: "checkbox", checked: !!v }) : sp.type === "quality" ? h("select", {}, ["A", "B", "C"].map((q) => h("option", { value: q, selected: q === v }, q))) : ["int", "float"].includes(sp.type) ? h("input", { type: "number", step: sp.type === "int" ? "1" : "any", min: sp.min, max: sp.max, value: v, class: "ltr" }) : h("input", { class: "ltr", value: Array.isArray(v) ? v.join(",") : v ?? "" });
      const inherit = h("input", { type: "checkbox", checked: !(k in own), title: "ارث‌بری" });
      inputs[k] = { el, inherit, sp };
      return [k, sp, el, inherit];
    });
    const read = () => { const s = {}; for (const [k, { el, inherit, sp }] of Object.entries(inputs)) { if (inherit.checked) { if (k in own) s[k] = null; continue; } s[k] = sp.type === "bool" ? el.checked : ["int", "float"].includes(sp.type) ? Number(el.value) : ["symbols", "timeframes", "directions", "filters", "alerts"].includes(sp.type) ? el.value.split(",").map((x) => x.trim()).filter(Boolean) : el.value; } return s; };
    const reason = h("input", { placeholder: "دلیل تغییر (برای تاریخچه)" });
    const src = (k) => (eff.source[k] === "system" ? "پیش‌فرض سیستم" : eff.source[k] === `group:${d.group.id}` ? "همین گروه" : "به ارث از " + (byId.get(Number(eff.source[k].split(":")[1]))?.name || eff.source[k]));
    out.push(h("div", { class: "card" }, h("h2", {}, `تنظیمات «${eff.path.join(" / ")}» (نسخه ${d.group.version})`), eff.enabled ? null : h("p", { class: "warn" }, "این گروه یا یکی از والدهایش غیرفعال است؛ سیگنالی دریافت نمی‌کند."),
      table([{ t: "تنظیم", f: (r) => r[1].fa }, { t: "مقدار", f: (r) => r[2] }, { t: "ارث‌بری", f: (r) => r[3] }, { t: "منبع مقدار فعلی", f: (r) => src(r[0]) }], rows),
      h("div", { class: "row" }, reason, h("button", { onclick: async () => { try { await post("groups/" + d.group.id, { settings: read(), reason: reason.value, expected_version: d.group.version }); toast("ذخیره شد"); route(); } catch (e) { toast(e.message, true); } } }, "💾 ذخیره"),
        h("button", { class: "ghost", onclick: async () => { try { await post("groups/" + d.group.id, { enabled: !d.group.enabled, expected_version: d.group.version }); route(); } catch (e) { toast(e.message, true); } } }, d.group.enabled ? "⏸ غیرفعال‌سازی" : "▶️ فعال‌سازی"),
        h("button", { class: "ghost", onclick: async () => { const np = prompt("شناسه والد جدید (خالی = گروه اصلی):", d.group.parent_id ?? ""); if (np === null) return; try { await post(`groups/${d.group.id}/move`, { parent_id: np || null }); toast("منتقل شد"); route(); } catch (e) { toast(e.message, true); } } }, "↪️ انتقال"),
        h("button", { class: "danger", onclick: async () => { if (!confirm("گروه حذف شود؟ (حذف نرم؛ تاریخچه حفظ می‌شود)")) return; try { await api("groups/" + d.group.id, { method: "DELETE" }); toast("حذف شد"); location.hash = "#groups"; } catch (e) { toast(e.message, true); } } }, "🗑 حذف"))));
    const uidIn = h("input", { class: "ltr", placeholder: "Telegram user id" });
    out.push(h("div", { class: "card" }, h("h2", {}, `اعضا (${d.members.length})`), h("div", { class: "row" }, uidIn, h("button", { onclick: async () => { try { await post("groups/members", { telegram_user_id: uidIn.value, group_id: d.group.id }); toast("عضو اضافه/منتقل شد"); route(); } catch (e) { toast(e.message, true); } } }, "➕ افزودن / انتقال به این گروه")),
      table([{ t: "کاربر", f: (m) => `${m.telegram_user_id} ${m.username ? "@" + m.username : ""}` }, { t: "وضعیت", f: (m) => m.status || "-" }, { t: "افزوده در", f: (m) => iso(m.added_at) }, { t: "", f: (m) => h("button", { class: "ghost", onclick: async () => { try { await post("groups/members", { telegram_user_id: m.telegram_user_id, group_id: null }); route(); } catch (e) { toast(e.message, true); } } }, "حذف از گروه") }], d.members)));
    const ruid = h("input", { class: "ltr", placeholder: "Telegram user id" }), rsel = h("select", {}, ["GROUP_MANAGER", "SUBGROUP_MANAGER"].map((r) => h("option", { value: r }, ROLE_FA[r])));
    out.push(h("div", { class: "card" }, h("h2", {}, "مدیر این گروه"), h("div", { class: "row" }, ruid, rsel, h("button", { onclick: async () => { try { await post("roles", { telegram_user_id: ruid.value, role: rsel.value, group_id: d.group.id }); toast("نقش داده شد"); } catch (e) { toast(e.message, true); } } }, "تعیین نقش"), h("button", { class: "ghost", onclick: async () => { try { await post("roles", { telegram_user_id: ruid.value, role: rsel.value, group_id: d.group.id, revoke: true }); toast("نقش گرفته شد"); } catch (e) { toast(e.message, true); } } }, "لغو نقش"))));
    out.push(h("h2", {}, "تاریخچه نسخه‌ها"), table([{ t: "نسخه", f: (x) => x.version }, { t: "تنظیمات", f: (x) => h("code", { class: "ltr" }, JSON.stringify(x.settings)) }, { t: "توسط", f: (x) => x.actor }, { t: "دلیل", f: (x) => x.reason }, { t: "زمان", f: (x) => iso(x.created_at) }], d.history));
  }
  if (["SUPER_ADMIN", "ADMIN"].includes(ROLE)) {
    const r = await api("roles");
    const u = h("input", { class: "ltr", placeholder: "Telegram user id" }), s = h("select", {}, ["ADMIN", "ANALYST", "VIEWER"].map((x) => h("option", { value: x }, ROLE_FA[x])));
    out.push(h("div", { class: "card" }, h("h2", {}, "نقش‌ها"), h("p", { class: "muted" }, `مدیران ارشد از ADMIN_TELEGRAM_IDS: ${r.env_super_admins.join(", ") || "-"}`), h("div", { class: "row" }, u, s, h("button", { onclick: async () => { try { await post("roles", { telegram_user_id: u.value, role: s.value }); toast("ثبت شد"); route(); } catch (e) { toast(e.message, true); } } }, "اعطای نقش")),
      table([{ t: "کاربر", f: (x) => x.telegram_user_id }, { t: "نقش", f: (x) => ROLE_FA[x.role] || x.role }, { t: "گروه", f: (x) => x.group_name || "-" }, { t: "توسط", f: (x) => x.granted_by }, { t: "", f: (x) => h("button", { class: "ghost", onclick: async () => { try { await post("roles", { telegram_user_id: x.telegram_user_id, role: x.role, group_id: x.group_id, revoke: true }); route(); } catch (e) { toast(e.message, true); } } }, "لغو") }], r.roles)));
  }
  return out;
};

pages.versions = async () => {
  const v = await api("versions");
  const label = h("input", { placeholder: "نام نسخه، مثلاً baseline-dec" }), note = h("input", { placeholder: "یادداشت" });
  const a = h("select", {}, h("option", { value: "defaults" }, "پیش‌فرض"), h("option", { value: "live" }, "تنظیمات فعلی"), v.versions.map((x) => h("option", { value: x.id }, `v${x.id} ${x.label}`)));
  const b = a.cloneNode(true); b.value = "live";
  const diffBox = h("div");
  const out = [title("نسخه‌های تنظیمات و Shadow", "Config Versions & Shadow"),
    h("p", { class: "muted" }, "هر بازگردانی ابتدا یک نسخه پشتیبان خودکار از وضعیت فعلی می‌سازد و سپس همه تغییرات را یکجا (اتمیک) اعمال می‌کند. نسخه Shadow روی همان کندل‌ها اجرا می‌شود ولی هیچ سیگنالی صادر یا ارسال نمی‌کند؛ پیش از تأیید باید با ابزار walk-forward / OOS سنجیده شود."),
    h("div", { class: "card" }, h("h2", {}, "ذخیره نسخه از تنظیمات فعلی"), h("div", { class: "row" }, label, note, h("button", { onclick: async () => { try { await post("versions", { label: label.value, note: note.value }); toast("ذخیره شد"); route(); } catch (e) { toast(e.message, true); } } }, "💾 ذخیره نسخه"))),
    h("div", { class: "card" }, h("h2", {}, "مقایسه"), h("div", { class: "row" }, a, " ↔ ", b, h("button", { onclick: async () => { try { const d = await api(`versions/compare?a=${a.value}&b=${b.value}`); diffBox.replaceChildren(table([{ t: "مسیر", f: (x) => h("code", { class: "ltr" }, x.path) }, { t: "از", f: (x) => h("code", { class: "ltr" }, JSON.stringify(x.from)) }, { t: "به", f: (x) => h("code", { class: "ltr" }, JSON.stringify(x.to)) }], d.diff)); } catch (e) { toast(e.message, true); } } }, "مقایسه")), diffBox),
    h("div", { class: "card" }, h("h2", {}, "عملیات گروهی فیلترها"), h("div", { class: "row" },
      h("button", { onclick: async () => { if (!confirm("همه فیلترها فعال شوند؟ (نسخه پشتیبان خودکار ساخته می‌شود)")) return; try { const r = await post("filters/bulk", { enabled: true }); toast(`${r.changed} تغییر؛ پشتیبان v${r.rollback_version}`); route(); } catch (e) { toast(e.message, true); } } }, "✅ فعال‌سازی همه فیلترها"),
      h("button", { class: "ghost", onclick: async () => { const ids = prompt("شناسه فیلترهایی که غیرفعال شوند (با کاما):", ""); if (!ids) return; try { const r = await post("filters/bulk", { enabled: false, ids: ids.split(",").map((x) => x.trim()).filter(Boolean) }); toast(`${r.changed} تغییر؛ پشتیبان v${r.rollback_version}`); route(); } catch (e) { toast(e.message, true); } } }, "⏸ غیرفعال‌سازی فیلترهای انتخابی"),
      h("button", { class: "danger", onclick: async () => { if (!confirm("بازگشت به تنظیمات پیش‌فرض؟ (پشتیبان خودکار ساخته می‌شود)")) return; try { const r = await post("versions/defaults/restore", {}); toast(`${r.changed} تغییر؛ پشتیبان v${r.rollback_version}`); route(); } catch (e) { toast(e.message, true); } } }, "♻️ بازگشت به پیش‌فرض")),
      h("p", { class: "muted" }, "کنترل‌های کیفیت داده (کندل ناقص، شکاف، تأخیر، حداقل تعداد کندل) فیلتر قابل خاموش‌کردن نیستند؛ خاموش کردن فیلترها هرگز اجازه صدور سیگنال با داده خراب نمی‌دهد.")),
    v.shadow ? h("div", { class: "card" }, h("h2", {}, `Shadow فعال: v${v.shadow.id}`), h("div", { class: "grid" }, kpi("ارزیابی‌ها", v.shadow.report.evaluations), kpi("توافق با تنظیمات فعلی", v.shadow.report.agreement === null ? "-" : pct(v.shadow.report.agreement)), kpi("سیگنال فرضی Shadow", v.shadow.report.shadow_trades), kpi("سیگنال واقعی", v.shadow.report.live_trades)), h("p", { class: "muted" }, v.shadow.report.note), h("button", { class: "ghost", onclick: async () => { try { await post("versions/shadow", { id: null }); route(); } catch (e) { toast(e.message, true); } } }, "توقف Shadow")) : null,
    h("h2", {}, "نسخه‌ها"), table([{ t: "#", f: (x) => "v" + x.id }, { t: "نام", f: (x) => x.label }, { t: "منبع", f: (x) => x.source }, { t: "وضعیت", f: (x) => x.status }, { t: "توسط", f: (x) => x.created_by || x.actor || "-" }, { t: "زمان", f: (x) => iso(x.created_at) },
      { t: "", f: (x) => h("span", {}, h("button", { class: "ghost", onclick: async () => { if (!confirm(`بازگردانی v${x.id}؟`)) return; try { const r = await post(`versions/${x.id}/restore`, {}); toast(`${r.changed} تغییر؛ پشتیبان v${r.rollback_version}`); route(); } catch (e) { toast(e.message, true); } } }, "بازگردانی"), " ", h("button", { class: "ghost", onclick: async () => { try { await post("versions/shadow", { id: x.id }); toast("Shadow فعال شد"); route(); } catch (e) { toast(e.message, true); } } }, "Shadow")) }], v.versions)];
  return out;
};

async function signalAdminBox(s) {
  if (!["SUPER_ADMIN", "ADMIN"].includes(ROLE) || !["ACTIVE", "TP1_OPEN"].includes(s.status) || s.admin_state) return s.admin_state ? h("p", { class: "warn" }, `وضعیت مدیریتی: ${s.admin_state} – ${s.admin_reason || ""} (${iso(s.admin_at)} توسط ${s.admin_by})`) : null;
  const why = h("input", { placeholder: "دلیل (الزامی)" });
  const act = (state) => async () => { if (!confirm(`سیگنال ${state === "CANCELLED" ? "لغو" : "نامعتبر"} شود؟ نتیجه واقعی آن همچنان برای آمار اندازه‌گیری می‌شود.`)) return; try { await post(`signals/${encodeURIComponent(s.id)}/state`, { state, reason: why.value }); toast("ثبت شد"); route(); } catch (e) { toast(e.message, true); } };
  return h("div", { class: "card" }, h("h2", {}, "مدیریت سیگنال"), h("div", { class: "row" }, why, h("button", { class: "ghost", onclick: act("CANCELLED") }, "لغو سیگنال"), h("button", { class: "danger", onclick: act("INVALIDATED") }, "نامعتبر")));
}
async function signalEventsBox(id) {
  const e = await api(`signals/${encodeURIComponent(id)}/events`);
  return [h("h2", {}, "رویدادهای چرخه عمر"), table([{ t: "رویداد", f: (x) => x.event }, { t: "شناسه رویداد", f: (x) => h("code", { class: "ltr" }, x.event_uid || x.id) }, { t: "قیمت", num: 1, f: (x) => price(x.price) }, { t: "دلیل", f: (x) => x.reason || "-" }, { t: "عامل", f: (x) => x.actor || "-" }, { t: "زمان", f: (x) => iso(x.created_at) }], e.events)];
}

// ------------------------------------------------------------------ engines & shadow competition
const STATUS_FA = { BASELINE: ["موتور پایه", ""], REJECTED: ["رد شده – مزیت اثبات نشد", "err"], INSUFFICIENT_SAMPLE: ["نمونه ناکافی", "warn"], NO_TRADES: ["بدون معامله", "warn"], ELIGIBLE_FOR_SHADOW_PROMOTION: ["واجد شرایط بررسی", "ok"] };
const badge = (st) => { const [t, c] = STATUS_FA[st] || [st, ""]; return h("span", { class: "pill " + c }, t); };
pages.engines = async () => {
  const e = await api("engines");
  const admin = ["SUPER_ADMIN", "ADMIN"].includes(ROLE);
  const out = [title("موتورها و رقابت Shadow", "Engines & Shadow competition"),
    h("div", { class: "card" }, h("b", { class: "warn" }, "مزیت آماری هیچ موتوری اثبات نشده است."), h("p", {}, "صدور سیگنال زنده همیشه با «موتور پایه» انجام می‌شود. سایر موتورها فقط در حالت Shadow روی همان کندل‌ها نظر می‌دهند و نتیجه فرضی آن‌ها اندازه‌گیری می‌شود؛ هیچ سیگنالی از آن‌ها صادر یا ارسال نمی‌شود. امتیاز هر موتور «امتیاز کیفیت» است و احتمال برد نیست."),
      h("p", { class: "muted" }, "ارتقای یک موتور به صدور زنده از داشبورد ممکن نیست: نیاز به گزارش OOS با وضعیت «واجد شرایط بررسی»، تغییر کد در Pull Request و تأیید صریح مالک دارد."),
      h("p", {}, "موارد واجد شرایط فعلی: ", h("b", {}, e.eligible.length ? e.eligible.join("، ") : "هیچ"))),
  ];
  // toggles
  const boxes = Object.entries(e.registry).map(([id, r]) => { const c = h("input", { type: "checkbox", checked: e.enabled.includes(id), disabled: !admin }); c.dataset.id = id; return [c, h("label", { class: "chk" }, c, r.fa)]; });
  out.push(h("div", { class: "card" }, h("h2", {}, "موتورهای فعال در Shadow"), h("div", { class: "params" }, boxes.map((b) => b[1])),
    admin ? h("div", { class: "row" }, h("button", { onclick: async () => { const reason = prompt("دلیل تغییر موتورهای Shadow:", ""); if (reason === null) return; try { await post("settings", { key: "shadow_engines", value: boxes.filter((b) => b[0].checked).map((b) => b[0].dataset.id).join(","), reason }); toast("ذخیره شد"); route(); } catch (x) { toast(x.message, true); } } }, "ذخیره")) : h("p", { class: "muted" }, "فقط مدیر می‌تواند تغییر دهد.")));
  // live stats
  const L = e.live.engines;
  out.push(h("h2", {}, `نتایج زنده Shadow (${e.live.days} روز اخیر)`), h("p", { class: "muted" }, "فرضی؛ بدون محدودیت‌های پرتفوی و بدون فاندینگ. زیر ۳۰ معامله بسته‌شده، نمونه برای هر نتیجه‌گیری کافی نیست."),
    table([{ t: "موتور", f: ([id]) => e.registry[id].fa }, { t: "ارزیابی", num: 1, f: ([, x]) => x.evaluations }, { t: "سیگنال فرضی", num: 1, f: ([, x]) => x.signals }, { t: "باز", num: 1, f: ([, x]) => x.open },
      { t: "بسته", num: 1, f: ([, x]) => x.trades }, { t: "Win rate", num: 1, f: ([, x]) => pct(x.win_rate) }, { t: "PF", num: 1, f: ([, x]) => fmt(x.profit_factor, 2) }, { t: "Expectancy (R)", num: 1, f: ([, x]) => fmt(x.expectancy_r, 3) },
      { t: "Net R", num: 1, f: ([, x]) => fmt(x.net_r, 2) }, { t: "اختلاف با پایه", num: 1, f: ([, x]) => fmt(x.delta_expectancy_vs_baseline, 3) }, { t: "نمونه", f: ([, x]) => (x.sample_ok ? h("span", { class: "pill ok" }, "کافی") : h("span", { class: "pill warn" }, "ناکافی")) }],
    Object.entries(L)));
  // regime
  out.push(h("h2", {}, "رژیم بازار (ارزیابی‌های موتور پایه)"), table([{ t: "رژیم", f: ([k]) => `${e.regimes_fa[k] || k} (${k})` }, { t: "تعداد کندل", num: 1, f: ([, n]) => n },
    ...Object.keys(e.registry).filter((id) => id !== "baseline").map((id) => ({ t: id + " Exp", num: 1, f: ([k]) => fmt(L[id].by_regime[k] ? L[id].by_regime[k].expectancy_r : null, 3) }))], Object.entries(e.live.regime_counts)));
  // research
  out.push(h("h2", {}, "نتایج پژوهش برون‌نمونه (Walk-forward OOS)"), h("p", { class: "muted" }, "خروجی دستور python -m adnani compete روی داده واقعی KuCoin؛ وضعیت در سرور دوباره بررسی می‌شود (ادعای «واجد شرایط» بدون شواهد رد می‌شود)."),
    table([{ t: "نماد", f: (r) => `${ds(r.symbol)} ${r.timeframe} · ${r.days} روز` }, { t: "موتور", f: (r) => r.engine }, { t: "وضعیت", f: (r) => badge(r.status) }, { t: "معاملات", num: 1, f: (r) => r.oos.trades },
      { t: "PF", num: 1, f: (r) => fmt(r.oos.pf, 2) }, { t: "Exp (R)", num: 1, f: (r) => fmt(r.oos.expectancy_r, 3) }, { t: "Max DD (R)", num: 1, f: (r) => fmt(r.oos.max_dd_r, 1) }, { t: "Foldها", f: (r) => h("span", { class: "ltr" }, (r.oos.folds || []).map((x) => (x === null ? "–" : fmt(x, 2))).join(" | ")) },
      { t: "دلایل", f: (r) => h("div", { class: "reason ltr", style: "text-align:left" }, ((r.verdict && r.verdict.reasons) || []).map((x) => h("div", {}, "• " + x))) }], e.reports));
  if (admin) {
    const file = h("input", { type: "file", accept: "application/json" });
    out.push(h("div", { class: "card" }, h("h2", {}, "بارگذاری گزارش پژوهش"), h("div", { class: "row" }, file, h("button", { onclick: async () => { try { if (!file.files[0]) throw new Error("فایل JSON را انتخاب کنید"); const report = JSON.parse(await file.files[0].text()); const r = await post("engines/reports", { report }); toast(`${r.inserted} ردیف ثبت شد`); route(); } catch (x) { toast(x.message, true); } } }, "بارگذاری"))));
  }
  out.push(h("h2", {}, "آخرین نظرهای فرضی موتورها"), table([{ t: "زمان", f: (r) => ts(r.bar_time) }, { t: "موتور", f: (r) => r.engine }, { t: "نماد", f: (r) => `${ds(r.symbol)} ${r.timeframe}` }, { t: "جهت", f: (r) => dir(r.decision) },
    { t: "امتیاز کیفیت", num: 1, f: (r) => fmt(r.score, 1) }, { t: "رژیم", f: (r) => e.regimes_fa[r.regime] || r.regime }, { t: "وضعیت", f: (r) => r.status }, { t: "R", num: 1, f: (r) => fmt(r.result_r, 2) }, { t: "دلیل", f: (r) => h("span", { class: "reason ltr" }, r.reason) }], e.recent));
  out.push(h("p", { class: "muted" }, e.note));
  return out;
};

// ------------------------------------------------------------------ router
async function route() {
  const [name, arg] = (location.hash.slice(1) || "dashboard").split("/");
  const page = pages[name] ? name : "dashboard";
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.p === page));
  $main.replaceChildren(h("p", { class: "muted" }, "در حال بارگذاری…"));
  try { $main.replaceChildren(...[].concat(await pages[page](arg ? decodeURIComponent(arg) : null)).filter(Boolean)); }
  catch (e) { $main.replaceChildren(h("p", { class: "err" }, "خطا: " + e.message)); }
}
async function heartbeat() { try { const x = await api("health"); const el = document.getElementById("hb"); el.textContent = x.cron.healthy ? "🟢 cron سالم" : "🔴 cron متوقف/کند"; } catch { /* ignore */ } }
(async () => {
  const nav = document.getElementById("nav");
  const s = await api("session"); CSRF = s.csrf; ROLE = s.role || "VIEWER";
  for (const [id, fa, en] of SECTIONS) if (canSee(id)) nav.append(h("a", { href: "#" + id, "data-p": id, title: en }, fa));
  const rb = document.getElementById("role"); if (rb) rb.textContent = ROLE_FA[ROLE] || ROLE;
  document.getElementById("logout").addEventListener("click", async () => { await fetch("/dashboard/logout", { method: "POST", headers: { "x-csrf-token": CSRF } }); location.href = "/dashboard/login"; });
  window.addEventListener("hashchange", route); route(); heartbeat(); setInterval(heartbeat, 60000);
})();
