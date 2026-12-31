// Candidate-specific unanimous AI review. Research-only, fail-closed, and tightly budgeted.
function timeframeMs(tf) {
  const m = String(tf || "").match(/^(\d+)(m|h|d)$/i);
  if (!m) return 0;
  return Number(m[1]) * ({ m: 60000, h: 3600000, d: 86400000 }[m[2].toLowerCase()]);
}

const MODELS = [
  { id: "@cf/qwen/qwen3.8-27b", name: "Qwen 3.8 27B" },
  { id: "@cf/google/gemma-4-26b-a4b-it", name: "Google Gemma 4 26B" },
  { id: "@cf/zai-org/glm-4.7-flash", name: "Z.ai GLM 4.7 Flash" },
];

export async function loadCandidateOosEvidence(db, symbol, timeframe) {
  const row = await db.prepare(
    "SELECT id,engine,symbol,timeframe,status,oos,verdict FROM af_engine_reports " +
    "WHERE engine='baseline' AND symbol=? AND timeframe=? ORDER BY id DESC LIMIT 1"
  ).bind(symbol, timeframe).first();
  if (!row) return [];
  try {
    return [{
      ...row,
      oos: typeof row.oos === "string" ? JSON.parse(row.oos || "{}") : (row.oos || {}),
      verdict: typeof row.verdict === "string" ? JSON.parse(row.verdict || "{}") : (row.verdict || {}),
    }];
  } catch {
    return null;
  }
}

export function councilEngineQualification(councilState, engineId = "baseline", currentBaselineEvidence = undefined, candidateContext = null) {
  const research = councilState?.last_report;
  const gates = research?.gates || {};
  if (councilState?.enabled !== true || !research || gates.data_healthy !== true || gates.risk_safe !== true ||
      gates.sample_sufficient !== true || gates.evidence_positive !== true) {
    return { allowed: false, reason: "research council qualification gates are not all satisfied" };
  }
  if (engineId !== "baseline") {
    const engine = research?.ai_panel?.adjudication?.engines?.[engineId];
    if (!engine || engine.decision !== "ELIGIBLE_FOR_OWNER_REVIEW") {
      return { allowed: false, reason: `engine ${engineId} has no qualifying OOS evidence; autonomous issuance vetoed` };
    }
    return { allowed: false, reason: `engine ${engineId} requires explicit owner review before promotion` };
  }
  // Candidate issuance must use a fresh D1 aggregate, not the council's daily
  // snapshot. An omitted argument is retained for pure unit/backfill callers;
  // the runtime always supplies the live aggregate and fails closed on query errors.
  const baseline = currentBaselineEvidence === undefined
    ? research.engine_evidence?.baseline
    : currentBaselineEvidence;
  if (!baseline || Number(baseline.trades) < 30 || !(Number(baseline.profit_factor) > 1) || !(Number(baseline.expectancy_r) > 0)) {
    return { allowed: false, reason: "baseline current forward-shadow evidence is insufficient or non-positive" };
  }
  // Shadow/live metrics are not OOS proof. Require a separately persisted, fully
  // qualified baseline OOS report before any autonomous candidate review can run.
  const baselineOos = (Array.isArray(research.oos_evidence) ? research.oos_evidence : [])
    .filter((row) => row?.engine === "baseline" && candidateContext &&
      row.symbol === candidateContext.symbol && row.timeframe === candidateContext.timeframe)
    .sort((a, b) => Number(b.id || 0) - Number(a.id || 0))[0];
  const oos = baselineOos?.oos || {};
  const folds = Array.isArray(oos.folds) ? oos.folds.map(Number) : [];
  const bootstrapP = Number(baselineOos?.verdict?.bootstrap_p);
  const ciLower = Number(baselineOos?.oos?.expectancy_ci95?.lower);
  const oosQualified = baselineOos?.status === "ELIGIBLE_FOR_SHADOW_PROMOTION" &&
    Number(oos.trades) >= 30 && Number(oos.pf) > 1 && Number(oos.expectancy_r) > 0 &&
    folds.length >= 3 && folds.every((value) => Number.isFinite(value) && value > 0) &&
    Number.isFinite(ciLower) && ciLower > 0 &&
    baselineOos?.verdict?.bootstrap_p != null && Number.isFinite(bootstrapP) && bootstrapP <= 0.05;
  if (!oosQualified) {
    return { allowed: false, reason: "baseline OOS must have 30+ trades, PF>1, positive expectancy, 3+ positive folds, 95% bootstrap CI lower bound >0, and bootstrap p<=0.05" };
  }
  return { allowed: true, reason: "baseline live and OOS evidence qualified; candidate still requires unanimous three-model support" };
}

export function adjudicateCandidate(candidate, reviews) {
  const expected = candidate.direction === "LONG" ? "SUPPORT_LONG"
    : candidate.direction === "SHORT" ? "SUPPORT_SHORT" : null;
  const valid = expected && Array.isArray(reviews) && reviews.length === 3 &&
    reviews.every((r, i) => r && r.status === "OK" && r.model === MODELS[i].name &&
      r.candidate_id === candidate.id && ["SUPPORT_LONG", "SUPPORT_SHORT", "REJECT", "ABSTAIN"].includes(r.vote));
  const unanimous = Boolean(valid && reviews.every((r) => r.vote === expected));
  return {
    stage: "CANDIDATE_SPECIFIC_UNANIMOUS_REVIEW",
    candidate_id: candidate.id,
    direction: candidate.direction,
    votes: (reviews || []).map((r) => ({ model: r.model, vote: r.vote, reason: String(r.reason || "").slice(0, 280) })),
    unanimous,
    decision: unanimous ? "UNANIMOUS_SUPPORT" : "REJECT_OR_ABSTAIN",
    levels_immutable: true,
  };
}

function parseModelJson(raw) {
  const s = String(raw || "").trim();
  const match = s.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("model returned no JSON object");
  const x = JSON.parse(match[0]);
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("invalid model JSON");
  return x;
}

export async function runCandidateCouncil(env, db, draft, evidence, now = Date.now()) {
  const enabled = String(env?.AI_COUNCIL_AUTONOMOUS_ISSUANCE || "false").toLowerCase() === "true";
  if (!enabled) return { allowed: false, reason: "autonomous candidate review is disabled" };
  // Both independent gates are required: enabling signal review must never silently
  // activate paid external inference before the account's free-tier boundary is verified.
  const externalEnabled = String(env?.AI_COUNCIL_EXTERNAL_ENABLED || "false").toLowerCase() === "true";
  if (!externalEnabled) return { allowed: false, reason: "external model inference is disabled pending free-tier cost verification" };
  if (!env?.AI || typeof env.AI.run !== "function") return { allowed: false, reason: "Workers AI binding unavailable" };

  const direction = String(draft?.decision || "");
  const candles = Array.isArray(evidence) ? evidence.slice(-40) : [];
  const barTime = Number(draft?.bar_time);
  const step = timeframeMs(draft?.timeframe);
  const last = candles[candles.length - 1];
  if (!draft?.symbol || !draft?.timeframe || !["LONG", "SHORT"].includes(direction) ||
      !Number.isFinite(barTime) || !step || !last || Number(last.ts) !== barTime ||
      now - (barTime + step) > 15 * 60 * 1000 || barTime + step > now ||
      candles.some((c) => ![c.ts,c.open,c.high,c.low,c.close].every((v) => Number.isFinite(Number(v))))) {
    return { allowed: false, reason: "candidate data missing, malformed, or stale" };
  }
  const levels = draft.levels || {};
  if (![levels.entry, levels.stop_loss, levels.tp1, levels.tp2].every((v) => Number.isFinite(Number(v)) && Number(v) > 0)) {
    return { allowed: false, reason: "candidate levels invalid" };
  }
  const engineId = String(draft.engine_id || "baseline");
  const councilRow = await db.prepare("SELECT value FROM af_kv WHERE key=?").bind("ai:council:state").first();
  let councilState = null;
  try { councilState = JSON.parse(councilRow?.value || "null"); } catch {}
  let currentBaselineEvidence = undefined;
  if (engineId === "baseline") {
    // OOS uploads can arrive between the daily council cycles. Read the latest
    // pair-specific D1 report at candidate time instead of trusting a stale
    // snapshot embedded in ai:council:state.
    let latestOos;
    try {
      latestOos = await loadCandidateOosEvidence(db, draft.symbol, draft.timeframe);
    } catch {
      return { allowed: false, reason: "baseline OOS evidence query unavailable" };
    }
    if (latestOos === null) return { allowed: false, reason: "baseline OOS evidence is malformed" };
    if (councilState?.last_report) {
      councilState = { ...councilState, last_report: { ...councilState.last_report, oos_evidence: latestOos } };
    }
    try {
      const since = new Date(now - 90 * 86400000).toISOString();
      const live = await db.prepare(
        "SELECT COUNT(*) AS trades, " +
        "SUM(CASE WHEN result_r>0 THEN result_r ELSE 0 END) AS gross_win_r, " +
        "SUM(CASE WHEN result_r<0 THEN -result_r ELSE 0 END) AS gross_loss_r, " +
        "AVG(result_r) AS expectancy_r " +
        "FROM af_engine_shadow WHERE engine='baseline' AND symbol=? AND timeframe=? AND created_at>=? " +
        "AND status IN ('SL','TP1_BE','TP1_TP2','TP2','EXPIRED','TP1_EXPIRED') AND result_r IS NOT NULL"
      ).bind(draft.symbol, draft.timeframe, since).first();
      const grossWin = Number(live?.gross_win_r) || 0;
      const grossLoss = Number(live?.gross_loss_r) || 0;
      currentBaselineEvidence = {
        trades: Number(live?.trades) || 0,
        profit_factor: grossLoss > 0 ? grossWin / grossLoss : null,
        expectancy_r: live?.expectancy_r == null ? null : Number(live.expectancy_r),
        as_of: new Date(now).toISOString(),
      };
    } catch {
      currentBaselineEvidence = null;
    }
  }
  const qualification = councilEngineQualification(councilState, engineId, currentBaselineEvidence, {
    symbol: draft.symbol, timeframe: draft.timeframe,
  });
  if (!qualification.allowed) return qualification;
  const candidate = {
    id: [engineId, draft.symbol, draft.timeframe, barTime, direction].join("|"),
    engine_id: engineId,
    symbol: draft.symbol, timeframe: draft.timeframe, bar_time: barTime, direction,
    levels: { entry: Number(levels.entry), stop_loss: Number(levels.stop_loss), tp1: Number(levels.tp1), tp2: Number(levels.tp2) },
    score: Number(draft.setup_score) || 0, quality: String(draft.quality || ""),
    net_rr: Number(draft.net_rr) || null,
    reasons: (draft.reasons || []).slice(0, 6).map((v) => String(v).slice(0, 180)),
    closed_candles: candles.map((c) => ({ ts:Number(c.ts),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume)||0 })),
  };

  const candidateText = JSON.stringify(candidate);
  if (candidateText.length > 12000) {
    return { allowed: false, reason: "candidate evidence exceeds the 12000-character free-tier payload limit" };
  }

  // Hard cap: exactly one candidate panel per UTC day (three model calls total).
  // Atomic reservation prevents parallel cron/manual/mode scans multiplying free-tier use.
  const day = new Date(now).toISOString().slice(0, 10);
  const key = "ai:council:candidate-budget:" + day;
  const reservation = await db.prepare(
    "INSERT OR IGNORE INTO af_kv(key,value,updated_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
  ).bind(key, JSON.stringify({ candidate_id: candidate.id, status: "RUNNING", reserved_at: now })).run();
  if (!reservation?.meta?.changes) {
    const row = await db.prepare("SELECT value FROM af_kv WHERE key=?").bind(key).first();
    let saved = null; try { saved = JSON.parse(row?.value || "null"); } catch {}
    if (saved?.candidate_id === candidate.id && saved?.status === "COMPLETE" && saved?.adjudication) {
      return { allowed: saved.adjudication.unanimous === true, reason: "cached candidate council result", adjudication: saved.adjudication };
    }
    return { allowed: false, reason: "daily three-model review budget already used" };
  }

  const lenses = [
    "تمرکز: ساختار کندل‌ها و شواهد مستقل جهت بازار؛ شواهد مخالف را بررسی کن.",
    "تمرکز: ریسک نامتقارن، کیفیت نقطه ورود و احتمال شکست سناریو.",
    "تمرکز: اعتبار داده، تازگی کندل بسته‌شده و ابطال‌پذیری فرضیه.",
  ];
  const reviews = await Promise.allSettled(MODELS.map(async (model, i) => {
    const prompt = [
      "تو داور مستقل و بدبین یک بررسی پژوهشی هستی.",
      "فقط همین نامزد و کندل‌های بسته‌شده را بررسی کن؛ واقعیت تازه نساز.",
      "شناسه candidate_id را دقیقاً و بدون تغییر از داده کپی کن.",
      "vote فقط یکی از SUPPORT_LONG، SUPPORT_SHORT، REJECT یا ABSTAIN باشد؛ فقط جهت دقیق نامزد را تأیید کن.",
      "هرگز Entry، حدضرر، هدف، اهرم، اندازه یا ریسک را تغییر نده و سفارش ثبت نکن.",
      "اگر شواهد کافی نیست، ABSTAIN بده. فقط JSON با کلیدهای candidate_id، vote و reason برگردان.",
      "reason یک جمله کوتاه فارسی و حداکثر ۸۰ نویسه باشد؛ Markdown و متن اضافی ممنوع است.",
      lenses[i], candidateText,
    ].join("\n\n");
    const result = await env.AI.run(model.id, {
      messages: [
        { role: "system", content: "فقط فارسی پاسخ بده. شناسه نامزد را دقیقاً حفظ کن و فقط یک JSON معتبر و کوتاه برگردان." },
        { role: "user", content: prompt },
      ],
      max_tokens: 120, temperature: 0.1,
      chat_template_kwargs: { enable_thinking: false },
    });
    const rawValue = result?.response ?? result?.choices?.[0]?.message?.content ?? result?.result?.response ?? "";
    const raw = typeof rawValue === "string" ? rawValue :
      rawValue && typeof rawValue === "object" ? JSON.stringify(rawValue) : "";
    const x = parseModelJson(raw);
    if (typeof x.candidate_id !== "string" || x.candidate_id !== candidate.id ||
        !["SUPPORT_LONG","SUPPORT_SHORT","REJECT","ABSTAIN"].includes(x.vote) ||
        typeof x.reason !== "string" || !x.reason.trim()) throw new Error("malformed or mismatched model vote");
    return { model: model.name, status: "OK", candidate_id: candidate.id, vote: x.vote, reason: x.reason.slice(0, 280) };
  }));

  const normalized = reviews.map((r, i) => r.status === "fulfilled" ? r.value :
    ({ model: MODELS[i].name, status: "ERROR", candidate_id: candidate.id, vote: "ABSTAIN", reason: String(r.reason?.message || "model error").slice(0, 180) }));
  const adjudication = adjudicateCandidate(candidate, normalized);
  await db.prepare("UPDATE af_kv SET value=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key=?")
    .bind(JSON.stringify({ candidate_id: candidate.id, status: "COMPLETE", adjudication, completed_at: now }), key).run();
  await db.prepare("INSERT INTO af_kv(key,value,updated_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
    .bind("ai:council:candidate:" + candidate.id, JSON.stringify(adjudication)).run();
  return { allowed: adjudication.unanimous, reason: adjudication.unanimous ? "three-model unanimous support" : "no unanimous three-model support", adjudication };
}
