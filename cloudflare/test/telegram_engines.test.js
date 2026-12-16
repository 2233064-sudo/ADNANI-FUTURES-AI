// Telegram "🧠 موتورها و AI" admin view: read-only stats + shadow on/off; live engine and ML cannot be enabled from the bot.
import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import { handleUpdate, enginesText, parse } from "../src/telegram.js";
import { adminKeyboard } from "../src/keyboards.js";
import * as store from "../src/store.js";

const skip = !sqliteAvailable && "node:sqlite unavailable (needs Node >= 22.5)";
const ADMIN = "1729032800", USER = "555";
function setup() {
  const db = makeD1(), calls = [];
  db.raw.exec(`INSERT INTO bot_users (telegram_user_id,chat_id,status,joined_at,updated_at) VALUES ('${ADMIN}','${ADMIN}','ACTIVE','x','x'),('${USER}','${USER}','ACTIVE','x','x')`);
  globalThis.fetch = async (url, init) => { calls.push({ method: String(url).split("/").pop(), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true, result: {} })); };
  return { db, calls, env: { DB: db, TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN_abcdefghijklmnopqrstuvwxyz", ADMIN_TELEGRAM_IDS: ADMIN, PUBLIC_BASE_URL: "https://x.test" } };
}
const cb = (from, data) => ({ callback_query: { id: "q1", from: { id: Number(from) }, data, message: { message_id: 7, chat: { id: Number(from) } } } });

test("engines button is on the admin keyboard and routes to the engines command", () => {
  const all = adminKeyboard().keyboard.flat().map((b) => b.text);
  assert.ok(all.includes("🧠 موتورها و AI"));
  assert.equal(parse("🧠 موتورها و AI")[0], "engines");
  assert.equal(parse("/engines")[0], "engines");
});

test("engines view: states AI is off in live, baseline is the live engine, toggles exclude baseline", { skip }, async () => {
  const { env } = setup();
  const [txt, mk] = await enginesText(env);
  assert.match(txt, /هوش مصنوعی .*⛔ غیرفعال در اجرای زنده/);
  assert.match(txt, /موتور زنده .*موتور پایه/);
  assert.match(txt, /نمونه ناکافی/);
  const data = mk.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(!data.includes("af:e:baseline"));
  assert.deepEqual(data.filter((d) => d !== "af:e:refresh").sort(), ["af:e:A_math", "af:e:B_smc", "af:e:C_quant", "af:e:D_orderflow", "af:e:E_mtf", "af:e:center"]);
  assert.ok(data.every((d) => new TextEncoder().encode(d).length <= 64));
});

test("admin message opens the view; toggle changes only shadow_engines with an audited reason", { skip }, async () => {
  const { env, db, calls } = setup();
  await handleUpdate({ message: { from: { id: Number(ADMIN) }, chat: { id: Number(ADMIN) }, text: "🧠 موتورها و AI" } }, env, { waitUntil() {} });
  const sent = calls.find((c) => c.method === "sendMessage");
  assert.ok(sent && sent.body.text.includes("🧠 موتورها و هوش مصنوعی") && sent.body.reply_markup.inline_keyboard);
  await handleUpdate(cb(ADMIN, "af:e:B_smc"), env, {});
  let s = (await store.snapshot(db)).settings.shadow_engines;
  assert.ok(!s.includes("B_smc") && s.includes("baseline"));
  const a = db.raw.prepare("SELECT target,actor,reason FROM af_settings_audit ORDER BY id DESC LIMIT 1").get();
  assert.deepEqual({ ...a }, { target: "shadow_engines", actor: ADMIN, reason: "telegram: shadow toggle" });
  await handleUpdate(cb(ADMIN, "af:e:B_smc"), env, {});
  s = (await store.snapshot(db)).settings.shadow_engines;
  assert.ok(s.includes("B_smc"));
  assert.ok(calls.some((c) => c.method === "editMessageText"));
});

test("non-admin cannot toggle; baseline and unknown ids are ignored", { skip }, async () => {
  const { env, db } = setup();
  const before = JSON.stringify((await store.snapshot(db)).settings.shadow_engines);
  await handleUpdate(cb(USER, "af:e:A_math"), env, {});
  await handleUpdate(cb(ADMIN, "af:e:baseline"), env, {});
  await handleUpdate(cb(ADMIN, "af:e:G_lgbm"), env, {});
  assert.equal(JSON.stringify((await store.snapshot(db)).settings.shadow_engines), before);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM af_settings_audit").get().n, 0);
});
