// Signal lifecycle: canonical state names, administrative transitions and the event trail.
// Published levels (entry / SL / TP) are immutable in D1 (trigger af_signals_immutable). A correction is never an edit:
// the old signal is INVALIDATED with a reason and the engine issues a new signal with a new id.

export const OPEN_STATUSES = ["ACTIVE", "TP1_OPEN"];
export const CLOSED_STATUSES = ["SL", "TP1", "TP1_BE", "TP1_TP2", "EXPIRED", "TP1_EXPIRED"];
export const ADMIN_STATES = ["CANCELLED", "INVALIDATED"];

/**
 * Engine status -> canonical lifecycle name used in the panel.
 * NEW: the ISSUED event. Entry is the close of the signal candle (market entry), so ENTRY_REACHED coincides with
 * issuance. TP3 is not produced: no statistical evidence supports a third target (see docs).
 */
export const LIFECYCLE = {
  ACTIVE: "ACTIVE", TP1_OPEN: "TP1_HIT", TP1: "TP1_HIT", TP1_TP2: "TP2_HIT", SL: "STOP_LOSS", TP1_BE: "BREAK_EVEN",
  EXPIRED: "EXPIRED", TP1_EXPIRED: "EXPIRED",
};
export const LIFECYCLE_FA = {
  NEW: "جدید", ACTIVE: "فعال", ENTRY_REACHED: "ورود انجام شد", TP1_HIT: "TP1 خورد", TP2_HIT: "TP2 خورد", STOP_LOSS: "حد ضرر",
  BREAK_EVEN: "سربه‌سر", EXPIRED: "منقضی", CANCELLED: "لغوشده", INVALIDATED: "نامعتبر", ARCHIVED: "آرشیوشده",
};

/** Canonical state of a signal row (admin state and archive take precedence for display only). */
export function lifecycleOf(row, archived = false) {
  if (archived && !OPEN_STATUSES.includes(row.status)) return "ARCHIVED";
  if (row.admin_state) return row.admin_state;
  return LIFECYCLE[row.status] || row.status;
}

export class LifecycleError extends Error {}

/**
 * Cancel or invalidate an open signal. The measured outcome keeps being tracked (no survivorship bias);
 * the signal leaves active lists, risk gates and deliveries. Write-once (trigger af_signals_admin_state_once).
 */
export async function adminTransition(db, id, state, reason, actor, { now = new Date() } = {}) {
  if (!ADMIN_STATES.includes(state)) throw new LifecycleError(`state must be one of ${ADMIN_STATES.join(", ")}`);
  const why = String(reason || "").trim();
  if (why.length < 3 || why.length > 300) throw new LifecycleError("a reason of 3-300 characters is required");
  const row = await db.prepare("SELECT id,status,admin_state,entry FROM af_signals WHERE id=?").bind(String(id)).first();
  if (!row) throw new LifecycleError("signal not found");
  if (row.admin_state) throw new LifecycleError(`signal is already ${row.admin_state}`);
  if (!OPEN_STATUSES.includes(row.status)) throw new LifecycleError(`signal is closed (${row.status}); closed signals keep their result`);
  const at = now.toISOString();
  const res = await db.batch([
    db.prepare("UPDATE af_signals SET admin_state=?,admin_reason=?,admin_at=?,admin_by=? WHERE id=? AND admin_state IS NULL AND status IN ('ACTIVE','TP1_OPEN')").bind(state, why, at, String(actor), row.id),
    db.prepare("INSERT INTO af_signal_events(signal_id,event,details,event_uid,price,reason,actor) SELECT ?,?,?,?,NULL,?,? WHERE changes()>0")
      .bind(row.id, state, JSON.stringify({ previous_status: row.status, note: "outcome tracking continues for unbiased statistics" }), `${row.id}:${state}`, why, String(actor)),
    db.prepare("INSERT INTO af_settings_audit(kind,target,old_value,new_value,actor) SELECT 'signal_state',?,?,?,? WHERE changes()>0").bind(row.id, row.status, JSON.stringify({ state, reason: why }), String(actor)),
  ]);
  if (!Number(res[0]?.meta?.changes || 0)) throw new LifecycleError("signal changed concurrently; reload and retry");
  return { id: row.id, state, reason: why, at };
}

/** Full event trail of one signal, oldest first. */
export async function events(db, id) {
  return (await db.prepare("SELECT id,event,event_uid,price,reason,actor,details,created_at FROM af_signal_events WHERE signal_id=? ORDER BY id").bind(String(id)).all()).results
    .map((e) => { let d = e.details; try { d = JSON.parse(d); } catch { /* keep */ } return { ...e, details: d }; });
}
