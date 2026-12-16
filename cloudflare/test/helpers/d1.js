// Minimal Cloudflare D1 emulation on top of node:sqlite (Node >= 22.5; CI uses Node 22).
// All migrations in ../../migrations are applied in order, exactly as wrangler would.
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

let DatabaseSync = null;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch { /* Node < 22.5 */ }
export const sqliteAvailable = !!DatabaseSync;
const MIG = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations");

const norm = (v) => (typeof v === "boolean" ? (v ? 1 : 0) : v === undefined ? null : v);
class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...a) { return new Stmt(this.db, this.sql, a.map(norm)); }
  _p() { return this.db.raw.prepare(this.sql); }
  async first(col) { const r = this._p().get(...this.args); if (!r) return null; const o = { ...r }; return col ? o[col] : o; }
  async all() { return { results: this._p().all(...this.args).map((r) => ({ ...r })), success: true }; }
  async run() { const r = this._p().run(...this.args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  _runSync() { const r = this._p().run(...this.args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
}
export function makeD1({ migrate = true } = {}) {
  if (!DatabaseSync) throw new Error("node:sqlite unavailable");
  const raw = new DatabaseSync(":memory:");
  const db = {
    raw,
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) {
      raw.exec("BEGIN");
      try { const out = stmts.map((s) => (/^\s*(SELECT|WITH)/i.test(s.sql) ? { results: s._p().all(...s.args).map((r) => ({ ...r })) } : s._runSync())); raw.exec("COMMIT"); return out; }
      catch (e) { raw.exec("ROLLBACK"); throw e; }
    },
    async exec(sql) { raw.exec(sql); return { count: 1 }; },
  };
  if (migrate) for (const f of readdirSync(MIG).filter((x) => /^\d{4}_.*\.sql$/.test(x)).sort()) raw.exec(readFileSync(join(MIG, f), "utf8"));
  return db;
}
