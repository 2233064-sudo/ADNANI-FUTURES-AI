// Dashboard authentication: one-time login link issued by the Telegram bot to admins only.
// Tokens are random (256-bit), stored only as SHA-256 hashes, single use, short lived.
const enc = new TextEncoder();
export const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256(s) { return b64url(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
export const LOGIN_TTL = 10 * 60000, SESSION_TTL = 12 * 3600000;

export function baseUrl(env, request = null) {
  const b = String(env.PUBLIC_BASE_URL || (request ? new URL(request.url).origin : "")).replace(/\/$/, "");
  return b;
}
export async function createLoginLink(env, uid, next = "") {
  const t = randomToken();
  await env.DB.prepare("INSERT INTO af_sessions(token_hash,telegram_user_id,csrf,kind,expires_at) VALUES (?,?,?,?,?)").bind(await sha256(t), String(uid), "-", "login", Date.now() + LOGIN_TTL).run();
  return `${baseUrl(env)}/dashboard/login?t=${t}${next ? "&next=" + encodeURIComponent(next.replace(/^#/, "")) : ""}`;
}
/** Consumes a login token atomically; returns {cookie, uid} or null. */
export async function consumeLogin(env, token) {
  if (!token || token.length > 100) return null;
  const h = await sha256(token);
  const row = await env.DB.prepare("UPDATE af_sessions SET used=1 WHERE token_hash=? AND kind='login' AND used=0 AND expires_at>? RETURNING telegram_user_id").bind(h, Date.now()).first();
  if (!row) return null;
  const sess = randomToken(), csrf = randomToken(24);
  await env.DB.prepare("INSERT INTO af_sessions(token_hash,telegram_user_id,csrf,kind,expires_at) VALUES (?,?,?,?,?)").bind(await sha256(sess), row.telegram_user_id, csrf, "session", Date.now() + SESSION_TTL).run();
  return { uid: row.telegram_user_id, cookie: `af_session=${sess}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL / 1000}` };
}
export function cookie(request, name) {
  const c = request.headers.get("cookie") || "";
  for (const part of c.split(/;\s*/)) { const i = part.indexOf("="); if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1); }
  return null;
}
export async function session(env, request) {
  const t = cookie(request, "af_session");
  if (!t || t.length > 100) return null;
  const row = await env.DB.prepare("SELECT telegram_user_id,csrf,expires_at FROM af_sessions WHERE token_hash=? AND kind='session' AND expires_at>?").bind(await sha256(t), Date.now()).first();
  return row ? { uid: row.telegram_user_id, csrf: row.csrf, hash: await sha256(t) } : null;
}
export async function logout(env, request) {
  const t = cookie(request, "af_session");
  if (t) await env.DB.prepare("DELETE FROM af_sessions WHERE token_hash=?").bind(await sha256(t)).run();
}
/** constant-time string compare */
export function safeEqual(a, b) {
  a = String(a || ""); b = String(b || "");
  let r = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return r === 0;
}
