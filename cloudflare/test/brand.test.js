import test from "node:test";
import assert from "node:assert/strict";
import { welcomeHtml } from "../src/welcome.js";
import { applyBranding, sendBanner, _brandText } from "../src/brand.js";

function fakeDb() {
  const kv = new Map();
  return { kv, prepare(sql) { return { bind(...a) { return { first: async () => (sql.startsWith("SELECT") && kv.has(a[0]) ? { value: kv.get(a[0]) } : null), run: async () => { kv.set(a[0], a[1]); } }; } }; } };
}
function mockFetch(calls, fail = {}) {
  return async (url, init) => {
    const method = url.split("/").pop(); calls.push({ method, init });
    if (fail[method]) return new Response(JSON.stringify({ ok: false, description: fail[method] }), { status: 400 });
    const result = method === "sendPhoto" ? { photo: [{ file_id: "small" }, { file_id: "BIG" }] } : true;
    return new Response(JSON.stringify({ ok: true, result }));
  };
}

test("welcome text is accurate, HTML-safe and short enough", () => {
  for (const o of [{ admin: true }, { active: true }, {}]) {
    const t = welcomeHtml(o);
    assert.ok(t.length < 4000);
    assert.ok(!/WATCH|۱۵ دقیقه/.test(t), "no outdated WATCH / 15m claims");
    assert.ok(t.includes("wa.me/989169004357") && t.includes("09169004357"));
    assert.equal((t.match(/<b>/g) || []).length, (t.match(/<\/b>/g) || []).length);
  }
});

test("Telegram limits for descriptions and commands", () => {
  assert.ok(_brandText.DESC_FA.length <= 512 && _brandText.DESC_EN.length <= 512);
  assert.ok(_brandText.SHORT_FA.length <= 120 && _brandText.SHORT_EN.length <= 120);
  for (const [c, d] of [..._brandText.USER_CMDS_FA, ..._brandText.ADMIN_EXTRA]) { assert.match(c, /^[a-z0-9_]{1,32}$/); assert.ok(d.length <= 256); }
});

test("applyBranding runs once, reports per step and uploads files as multipart", async () => {
  const calls = []; const old = globalThis.fetch; globalThis.fetch = mockFetch(calls, { setMyName: "Too Many Requests" });
  try {
    const env = { DB: fakeDb(), TELEGRAM_BOT_TOKEN: "x" };
    const r = await applyBranding(env, ["1729032800"]);
    assert.equal(r.name, "Telegram setMyName failed: Too Many Requests");
    assert.equal(r.profile_photo, "ok"); assert.equal(r.commands_admin_1729032800, "ok"); assert.equal(r.preview_1729032800, "ok");
    const pp = calls.find((c) => c.method === "setMyProfilePhoto");
    assert.ok(pp.init.body instanceof FormData && pp.init.body.get("avatar").size > 1000);
    assert.equal(env.DB.kv.get("brand:banner_file_id"), "BIG");
    assert.equal(await applyBranding(env, ["1729032800"]), null, "second run is a no-op");
    calls.length = 0; assert.equal(await sendBanner(env, 5), true);
    assert.equal(JSON.parse(calls[0].init.body).photo, "BIG", "cached file_id reused");
  } finally { globalThis.fetch = old; }
});
