// coin display name: KuCoin "XBTUSDTM" -> "BTC-USDT" (internal ids unchanged)
const ds = (x) => { const m = /^([A-Z0-9]+?)USDTM$/.exec(String(x || "")); return m ? `${m[1] === "XBT" ? "BTC" : m[1]}-USDT` : String(x || ""); };
// ADNANI FUTURES AI dashboard (vanilla JS, no external dependencies). All text goes through textContent.
const SECTIONS = [
  ["dashboard", "داشبورد", "Dashboard"], ["scanner", "اسکنر زنده بازار", "Live Market Scanner"], ["signals", "سیگنال‌ها", "Signals"],
  ["history", "تاریخچه سیگنال", "Signal History"], ["filters", "مدیریت فیلترها", "Filter Management"], ["strategy", "تنظیمات استراتژی", "Strategy Settings"],
  ["risk", "مدیریت ریسک", "Risk Management"], ["backtest", "بک‌تست", "Backtesting"], ["performance", "عملکرد", "Performance"],
  ["telegram", "مدیریت تلگرام", "Telegram Management"], ["users", "کاربران و دسترسی‌ها", "Users & Permissions"], ["logs", "لاگ‌های سیستم", "System Logs"],
  ["database", "وضعیت پایگاه داده", "Database Status"], ["api", "وضعیت API", "API Status"], ["health", "سلامت سیستم", "System Health"],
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
    { t: "Entry", num: 1, f: (s) => price(s.entry) }, { t: "SL", num: 1, f: (s) => price(s.stop_loss) }, { t: "TP1", num: 1, f: (s) => price(s.tp1) }, { t: "TP2", num: 1, f: (s) => price(s.tp2) },
    { t: "Score", num: 1, f: (s) => fmt(s.setup_score, 1) }, { t: "Q", f: (s) => s.quality }, { t: "وضعیت", f: (s) => s.status }, { t: "R", num: 1, f: (s) => (s.result_r === null || s.result_r === undefined ? "-" : fmt(s.result_r, 2)) }, { t: "زمان", f: (s) => ts(s.bar_time) },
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
  return [title("داشبورد", "Dashboard"),
    h("div", { class: "grid" }, kpi("وضعیت اسکنر", o.settings.paused ? "⏸ متوقف" : "▶️ فعال", o.settings.paused ? "warn" : "ok"), kpi("آخرین اجرای cron", hb ? Math.round((Date.now() - hb.at) / 1000) + " ثانیه پیش" : "-"),
      kpi("سیگنال‌های فعال", `${o.portfolio.active}/${o.settings.max_concurrent}`), kpi("کل سیگنال‌ها", o.counts.signals), kpi("نتیجه امروز (R)", fmt(o.portfolio.today_r, 2)), kpi("Drawdown (R)", fmt(o.portfolio.drawdown_r, 2)),
      kpi("فیلترهای فعال", `${o.enabled_filters}/${o.total_filters}`), kpi("ارزیابی‌های ثبت‌شده", o.counts.scans)),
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
async function signalDetail(id) {
  const { signal: s, events } = await api("signal/" + encodeURIComponent(id));
  return [title("جزئیات سیگنال", s.id), h("div", { class: "grid" }, kpi("جهت", dir(s.direction)), kpi("Entry", price(s.entry)), kpi("Stop Loss", price(s.stop_loss)), kpi("TP1", price(s.tp1)), kpi("TP2", price(s.tp2)), kpi("RR تا TP1", fmt(s.rr, 2)), kpi("Net RR (blended)", fmt(s.risk && s.risk.net_rr_blended, 2)), kpi("Score / Quality", `${fmt(s.setup_score, 1)} / ${s.quality}`), kpi("حجم (قرارداد)", s.risk ? s.risk.lots : "-"), kpi("وضعیت", s.status), kpi("نتیجه", s.result_r === null ? "-" : fmt(s.result_r, 2) + "R")),
    h("p", {}, "Confidence: ", h("b", {}, (s.confidence && s.confidence.label) || "Not validated")),
    h("h2", {}, "دلایل"), h("ul", {}, (s.reasons || []).map((r) => h("li", {}, r))),
    h("h2", {}, "فیلترها در لحظه صدور"), table([{ t: "فیلتر", f: (r) => r.name }, { t: "وضعیت", f: (r) => r.status }, { t: "رأی", f: (r) => r.vote }, { t: "سهم", num: 1, f: (r) => fmt(r.contribution, 1) }, { t: "دلیل", f: (r) => h("span", { class: "reason" }, r.reason) }], s.filters || []),
    h("h2", {}, "رویدادها"), table([{ t: "رویداد", f: (e) => e.event }, { t: "زمان", f: (e) => iso(e.created_at) }, { t: "جزئیات", f: (e) => h("span", { class: "reason ltr" }, (e.details || "").slice(0, 200)) }], events),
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
    const save = async () => { try { const p = readInputs(params); await post("filters/" + x.id, { enabled: toggle.checked, params: p, version: x.state.version }); toast(`${x.id} ذخیره شد`); route(); } catch (e) { toast(e.message, true); } };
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
async function settingsPage(groups, fa, en, note) {
  const s = await api("settings");
  const out = [title(fa, en), note ? h("p", { class: "muted" }, note) : null];
  const rows = Object.entries(s.schema).filter(([, v]) => groups.includes(v.group));
  out.push(table([{ t: "کلید", f: ([k]) => h("code", {}, k) }, { t: "مقدار", f: ([k, sch]) => { const inp = paramInput(k, sch, s.values[k]); const b = h("button", { class: "ghost", onclick: async () => { try { const v = inp.type === "checkbox" ? inp.checked : inp.value; await post("settings", { key: k, value: v }); toast(`${k} ذخیره شد`); } catch (e) { toast(e.message, true); } } }, "ذخیره"); return h("div", { class: "row" }, inp, b); } }, { t: "بازه", f: ([, sch]) => (sch.min !== undefined ? `${sch.min} – ${sch.max}` : sch.type) }, { t: "توضیح", f: ([, sch]) => h("span", { class: "reason" }, sch.help || "") }], rows));
  return out;
}
pages.strategy = () => settingsPage(["scanner", "strategy"], "تنظیمات استراتژی", "Strategy Settings", "نمادها با کاما جدا شوند (مثلاً XBTUSDTM,ETHUSDTM). حداکثر ۶ نماد و ۱۲ جفت به دلیل محدودیت پلن رایگان Cloudflare.");
pages.risk = async () => {
  const o = await api("overview");
  return [...(await settingsPage(["risk"], "مدیریت ریسک", "Risk Management", "ریسک هر معامله حداکثر ۱٪ سرمایه فرضی است. کارمزد، اسلیپیج و فاندینگ در RR و حجم لحاظ می‌شوند.")),
    h("h2", {}, "وضعیت پرتفوی فرضی"), h("div", { class: "grid" }, kpi("سیگنال فعال", o.portfolio.active), kpi("امروز (R)", fmt(o.portfolio.today_r, 2)), kpi("Equity (R)", fmt(o.portfolio.equity_r, 2)), kpi("Peak (R)", fmt(o.portfolio.peak_r, 2)), kpi("Drawdown (R)", fmt(o.portfolio.drawdown_r, 2)))];
};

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
  for (const [id, fa, en] of SECTIONS) nav.append(h("a", { href: "#" + id, "data-p": id, title: en }, fa));
  const s = await api("session"); CSRF = s.csrf;
  document.getElementById("logout").addEventListener("click", async () => { await fetch("/dashboard/logout", { method: "POST", headers: { "x-csrf-token": CSRF } }); location.href = "/dashboard/login"; });
  window.addEventListener("hashchange", route); route(); heartbeat(); setInterval(heartbeat, 60000);
})();
