// Dashboard API extension: lifecycle, cleanup, groups/subgroups, roles, configuration versions, quality board.
// Every handler checks permissions server-side (groups.js PERMS); the UI only hides what the server would refuse.
import * as cleanup from "./cleanup.js";
import * as groups from "./groups.js";
import * as versions from "./versions.js";
import { DEFAULT_MTF_FILTERS, normalizeMtfFilters, validateMtfFilters } from "./mtf_strategy.js";
import { kvGet } from "./store.js";
import * as lifecycle from "./lifecycle.js";
import { rowOut } from "./service.js";
import { snapshot } from "./store.js";
import { handleEngines } from "./api_engines.js";

const J = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });

/** Permission needed by the pre-existing endpoints (api.js). Unknown -> admin. */
export function legacyPermission(path, method) {
  if (path === "session") return "read.basic";
  if (method === "GET") {
    if (["overview", "signals", "health", "scanner"].includes(path) || path.startsWith("signals/") || path.startsWith("signal/")) return "read.basic";
    if (["users", "telegram", "database", "logs", "audit", "api-status"].includes(path)) return "read.sensitive";
    return "read";
  }
  if (path === "backtests" || path.startsWith("market/")) return "backtest";
  return "settings.write";
}

const USER_ERR = (e) => e instanceof groups.GroupError || e instanceof versions.VersionError || e instanceof lifecycle.LifecycleError || /^(invalid|unknown|select|only|run |preview|permanent|cleanup run|a reason|signal|from must|label|group|status must|.* must be)/i.test(e.message);

export async function handleExt(ctxt) {
  const { db, path, method, pr, actor, readBody, env } = ctxt;
  let m;
  const need = (perm, byId = null, gid = null) => groups.authorize(pr, perm, byId, gid);
  try {
    if (path === "me") return J({ ok: true, uid: pr.uid, role: pr.role, scopes: pr.scopes, perms: groups.PERMS[pr.role] });

    // ------------------------------------------------------------ lifecycle
    if ((m = path.match(/^signals\/([A-Za-z0-9_-]{4,80})\/events$/)) && method === "GET") { need("read.basic"); return J({ ok: true, events: await lifecycle.events(db, m[1]) }); }
    if ((m = path.match(/^signals\/([A-Za-z0-9_-]{4,80})\/state$/)) && method === "POST") {
      need("signals.manage"); const b = await readBody();
      return J({ ok: true, result: await lifecycle.adminTransition(db, m[1], String(b.state || ""), b.reason, actor) });
    }

    // ------------------------------------------------------------ cleanup
    if (path === "cleanup" && method === "GET") {
      need("cleanup");
      const s = (await snapshot(db)).settings;
      return J({ ok: true, actions: Object.entries(cleanup.ACTIONS).map(([id, a]) => ({ id, label: a.fa, kind: a.kind, permanent: a.kind === "delete" })), runs: await cleanup.runs(db),
        policy: { log_retention_days: s.log_retention_days, scan_log_retention_days: s.scan_log_retention_days, auto_cleanup: s.auto_cleanup, auto_cleanup_actions: s.auto_cleanup_actions } });
    }
    if (path === "cleanup/preview" && method === "POST") {
      need("cleanup"); const b = await readBody(); const s = (await snapshot(db)).settings;
      const params = { log_retention_days: s.log_retention_days, scan_log_retention_days: s.scan_log_retention_days, ...(b.params || {}) };
      return J({ ok: true, ...(await cleanup.preview(db, b.actions, params, actor)) });
    }
    if (path === "cleanup/execute" && method === "POST") { need("cleanup"); const b = await readBody(); return J({ ok: true, ...(await cleanup.execute(db, b.run_id, b.token, actor, { confirmText: String(b.confirm_text || "") })) }); }
    if (path === "cleanup/cancel" && method === "POST") { need("cleanup"); const b = await readBody(); await cleanup.requestCancel(db, b.run_id); return J({ ok: true }); }

    // ------------------------------------------------------------ groups
    if (path === "groups" && method === "GET") {
      need("groups.read");
      const byId = await groups.loadAll(db);
      const visible = [...byId.values()].filter((g) => groups.inScope(pr, byId, g.id));
      return J({ ok: true, schema: groups.GROUP_SCHEMA, groups: visible.map((g) => ({ ...g, effective: groups.resolve(byId, g.id) })), can_create_root: groups.has(pr.role, "groups.create_root") });
    }
    if (path === "groups" && method === "POST") { const b = await readBody(); return J({ ok: true, id: await groups.create(db, pr, b) }); }
    if ((m = path.match(/^groups\/(\d+)$/))) {
      const id = Number(m[1]);
      if (method === "GET") {
        const byId = await groups.loadAll(db); need("groups.read", byId, id);
        if (!byId.has(id)) return J({ ok: false, error: "group not found" }, 404);
        return J({ ok: true, group: byId.get(id), effective: groups.resolve(byId, id), members: await groups.members(db, id), history: await groups.history(db, id) });
      }
      if (method === "POST") { const b = await readBody(); return J({ ok: true, version: await groups.update(db, pr, id, b) }); }
      if (method === "DELETE") { await groups.remove(db, pr, id); return J({ ok: true }); }
    }
    if ((m = path.match(/^groups\/(\d+)\/move$/)) && method === "POST") { const b = await readBody(); await groups.move(db, pr, Number(m[1]), b.parent_id); return J({ ok: true }); }
    if (path === "groups/members" && method === "POST") { const b = await readBody(); return J({ ok: true, changed: await groups.setMember(db, pr, b.telegram_user_id, b.group_id ?? null) }); }
    if (path === "roles" && method === "GET") { need("read.sensitive"); return J({ ok: true, roles: await groups.roles(db), env_super_admins: [...ctxt.envAdmins] }); }
    if (path === "roles" && method === "POST") { const b = await readBody(); return J({ ok: true, changed: await groups.grantRole(db, pr, b.telegram_user_id, String(b.role || ""), b.group_id ?? null, !!b.revoke) }); }

    // ------------------------------------------------------------ MTF strategy filter pack (versioned, admin-write only)
    if (path === "mtf/filters" && method === "GET") {
      need("read"); const filters = normalizeMtfFilters(await kvGet(db, "mtf:filters", DEFAULT_MTF_FILTERS));
      return J({ ok: true, filters });
    }
    if (path === "mtf/filters" && method === "POST") {
      need("filters.write"); const b = await readBody(); const filters = validateMtfFilters(b.filters);
      const rollback_version = await versions.save(db, { label: "before MTF filter update", source: "auto-before-mtf-update", note: "Automatic rollback point before changing MTF strategy filters.", actor });
      await db.batch([
        db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES ('mtf:filters',?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(JSON.stringify(filters)),
        db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor,reason) VALUES ('mtf_filter','mtf:filters',?,?,?,?)")
          .bind(null, JSON.stringify(filters), String(actor), "Validated MTF filter update; rollback version " + rollback_version),
      ]);
      return J({ ok: true, filters, rollback_version });
    }
    // ------------------------------------------------------------ configuration versions / shadow
    if (path === "versions" && method === "GET") { need("read"); const sh = await versions.shadowVersion(db); return J({ ok: true, versions: await versions.list(db), shadow: sh ? { id: sh.id, report: await versions.shadowReport(db, sh.id) } : null }); }
    if (path === "versions" && method === "POST") { need("filters.write"); const b = await readBody(); return J({ ok: true, id: await versions.save(db, { label: b.label, note: b.note, actor }) }); }
    if (path === "versions/compare" && method === "GET") { need("read"); const u = ctxt.url.searchParams; return J({ ok: true, diff: await versions.compare(db, u.get("a") || "defaults", u.get("b") || "live") }); }
    if ((m = path.match(/^versions\/(\d+|defaults)\/restore$/)) && method === "POST") {
      need("filters.write");
      const target = m[1] === "defaults" ? versions.defaultsSnapshot() : null;
      return J({ ok: true, ...(await versions.restore(db, m[1] === "defaults" ? "defaults" : Number(m[1]), actor, { target })) });
    }
    if (path === "versions/shadow" && method === "POST") { need("filters.write"); const b = await readBody(); return J({ ok: true, shadow: await versions.setShadow(db, b.id === null || b.id === undefined ? null : Number(b.id), actor) }); }
    if ((m = path.match(/^versions\/(\d+)\/shadow-report$/)) && method === "GET") { need("read"); return J({ ok: true, report: await versions.shadowReport(db, Number(m[1])) }); }
    if (path === "filters/bulk" && method === "POST") {
      // enable all / disable selected, applied atomically through a version restore (rollback point saved first)
      need("filters.write"); const b = await readBody();
      const live = await versions.currentSnapshot(db);
      const ids = Array.isArray(b.ids) ? b.ids.map(String) : Object.keys(live.filters);
      for (const id of ids) { if (!live.filters[id]) throw new groups.GroupError(`unknown filter ${id}`); live.filters[id].enabled = !!b.enabled; }
      return J({ ok: true, ...(await versions.restore(db, `bulk:${b.enabled ? "enable" : "disable"}`, actor, { target: versions.validateSnapshot(live) })) });
    }

    // ------------------------------------------------------------ quality board + health summary
    if (path === "quality" && method === "GET") {
      need("read.basic");
      const now = Date.now();
      const open = (await db.prepare("SELECT s.* FROM af_signals s WHERE s.status IN ('ACTIVE','TP1_OPEN') AND s.admin_state IS NULL ORDER BY s.setup_score DESC").all()).results.map(rowOut);
      const withTime = open.map((s) => ({ ...s, lifecycle: lifecycle.lifecycleOf(s), minutes_left: s.valid_until ? Math.round((s.valid_until - now) / 60000) : null,
        htf_conflict: Array.isArray(s.filters) && s.filters.some((f) => f.filter_id === "htf" && f.status === "OK" && f.vote === (s.direction === "LONG" ? -1 : 1)) }));
      const since = now - 7 * 86400000;
      const scans = (await db.prepare("SELECT decision, details FROM af_scan_log WHERE bar_time >= ? ORDER BY id DESC LIMIT 2000").bind(since).all()).results;
      const reasons = {}; let noTrade = 0, dataIssues = 0, stale = 0;
      for (const r of scans) {
        if (r.decision !== "NO_TRADE") continue; noTrade++;
        let d; try { d = JSON.parse(r.details); } catch { continue; }
        for (const x of d.rejections || []) {
          const key = String(x).replace(/[-+]?\d+(\.\d+)?/g, "#").replace(/\(have .*$/, "").slice(0, 80);
          reasons[key] = (reasons[key] || 0) + 1;
          if (/missing|gap|insufficient data|unavailable|directional filters with valid data/.test(x)) dataIssues++;
          if (/^stale/.test(x)) stale++;
        }
      }
      const rejected = (await db.prepare("SELECT id, symbol, timeframe, bar_time, score, json_extract(details,'$.rejections') AS rej, json_extract(details,'$.decision') AS raw FROM af_scan_log WHERE decision='NO_TRADE' AND json_extract(details,'$.setup_score') >= 30 ORDER BY id DESC LIMIT 20").all()).results
        .map((r) => ({ ...r, rej: (() => { try { return JSON.parse(r.rej); } catch { return []; } })() }));
      return J({ ok: true, best: withTime.slice(0, 5), high_quality: withTime.filter((s) => s.quality === "A"), near_expiry: withTime.filter((s) => s.minutes_left !== null && s.minutes_left <= 120 && s.minutes_left >= 0),
        htf_conflicts: withTime.filter((s) => s.htf_conflict), rejected_recent: rejected,
        rejections_7d: { evaluations: scans.length, no_trade: noTrade, data_issues: dataIssues, stale, top: Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 12) },
        note: "Entry is the close of the signal candle, so 'near entry' equals issuance; signals are listed by score. Quality labels are not calibrated probabilities." });
    }
    if (path === "health/summary" && method === "GET") {
      need("read.basic");
      const hb = await db.prepare("SELECT value, updated_at FROM af_kv WHERE key='heartbeat:cron'").first();
      const h = hb ? JSON.parse(hb.value) : null;
      const c = await db.prepare("SELECT (SELECT COUNT(*) FROM af_signals WHERE status IN ('ACTIVE','TP1_OPEN') AND admin_state IS NULL) AS active, (SELECT COUNT(*) FROM af_signals WHERE status NOT IN ('ACTIVE','TP1_OPEN')) AS closed, (SELECT COUNT(*) FROM af_signals WHERE status IN ('EXPIRED','TP1_EXPIRED')) AS expired, (SELECT COUNT(*) FROM af_signals WHERE admin_state IS NOT NULL) AS admin_closed, (SELECT COUNT(DISTINCT symbol) FROM af_pair_state) AS symbols, (SELECT COUNT(*) FROM af_pair_state WHERE last_error IS NOT NULL) AS pair_errors").first();
      const errs = (await db.prepare("SELECT level, source, message, created_at FROM af_logs WHERE level IN ('ERROR','WARN') ORDER BY id DESC LIMIT 10").all()).results;
      const bt = await db.prepare("SELECT id, symbol, timeframe, engine, created_at FROM af_backtest_runs ORDER BY id DESC LIMIT 1").first();
      const { telegramConfigured } = await import("./brand.js");
      return J({ ok: true, cron: { last_at: h ? h.at : null, healthy: !!h && Date.now() - h.at < 180000, kucoin_calls: h ? h.kucoin_calls : null, kucoin_429: h ? h.kucoin_429 : null, scanned: h ? h.scanned : [] },
        kucoin: { last_minute_rate_limited: h ? (h.kucoin_429 || 0) > 0 : null }, counts: c, last_errors: errs, last_backtest: bt, telegram: { configured: telegramConfigured(env) }, trading: "disabled (research signals only)" });
    }
    if (path.startsWith("engines")) { const r = await handleEngines({ db, path, method, need, readBody, actor, J, url: ctxt.url }); if (r) return r; }
    return null;
  } catch (e) {
    if (/^forbidden/.test(e.message)) return J({ ok: false, error: e.message }, 403);
    if (USER_ERR(e)) return J({ ok: false, error: e.message }, 400);
    throw e;
  }
}
