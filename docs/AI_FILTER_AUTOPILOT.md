# ADNANI FUTURES AI — Autonomous Filter Manager

Status: design specification, research-only. This document does not enable automation, modify D1, or deploy code.

## 1. Product requirement

The AI subsystem is the owner of strategy configuration, not merely a market-commentary assistant. Its responsibilities are to:

- enable or disable individual filters;
- tune validated filter parameters, weights, required flags and MTF parameters;
- compare complete configurations and combinations of filters;
- recognize market regimes and select a configuration only when evidence supports it;
- explain every change in Persian, with before/after values and evidence;
- abstain and keep signal issuance paused when no configuration has a defensible edge.

The system remains research-signal-only. It must never place orders, alter leverage, withdraw funds, or require trading API keys.

## 2. Existing components to reuse

The repository already contains useful building blocks:

- 20 rule-based filters in `cloudflare/src/filters.js` and the Python reference implementation.
- MTF strategy parameters and validation in `cloudflare/src/mtf_strategy.js`; live values are stored under D1 KV key `mtf:filters`.
- Version snapshots, audit history, rollback snapshots and one-at-a-time SHADOW configuration in `cloudflare/src/versions.js`.
- Rule engines A–E and a decision center in `cloudflare/src/engines.js`.
- Three actual ML research estimators (LightGBM, Random Forest and Logistic Regression) in `adnani/engines/harness.py`, orchestrated by `adnani/engines/competition.py`.
- Purged walk-forward validation and research proposals in `adnani/research/validation.py` and `adnani/research/optimizer.py`.
- MTF-specific walk-forward research in `cloudflare/research/mtf-optimize.mjs`.

These ML estimators and rule engines are research components today. They are not currently an autonomous production filter manager.

## 3. Gaps that must be closed

1. The Python optimizer currently searches a small set of global thresholds; it does not search the full filter enable/disable and parameter space.
2. Filter parameter changes require recomputing filter outputs. Reusing precomputed baseline filter results for a changed filter configuration would invalidate the experiment.
3. MTF values in `mtf:filters` are outside the ordinary configuration-version snapshot. They need their own immutable version, audit trail, shadow evaluation and atomic rollback.
4. Backtests must model the actual live scheduler. For the 75-symbol universe and 10 symbols per 1-minute cron tick, a symbol is revisited about every 7–8 minutes; the scanner evaluates the latest closed candle and does not backfill every missed 5-minute bar.
5. The research pipeline must distinguish closed, open, unresolved and censored trades. Segment-boundary outcomes must not silently disappear.
6. No external GPT/Claude/Gemini provider should be represented as connected unless a real authenticated integration is configured and tested.

## 4. Target architecture

### A. Data and regime layer
- Validate closed KuCoin candles, funding history and timestamps; fail closed on missing, stale or inconsistent data.
- Derive market regime from past-only features: trend, range/chop, volatility, breadth and liquidity.
- Keep order-flow features abstaining when historical/live data is unavailable. Never convert NO_DATA into a neutral confirmation.

### B. Candidate manager
- Search filter toggles, weights, required flags and schema-bounded parameters.
- Search MTF parameters separately, then test cross-engine combinations.
- Use bounded, reproducible search (coarse grid / randomized search / Bayesian optimization where compute permits). Store every candidate, seed, data window and code version.
- ML models may rank or predict candidate outcomes, but may not bypass deterministic risk and data-quality gates.
- LLMs, if later connected, may summarize evidence and propose hypotheses. They must not invent metrics or directly write production settings.

### C. Evaluation layer
Every candidate is evaluated using:
- nested, chronological, purged walk-forward folds; candidate selection uses only each fold's earlier IS data;
- the same production decision and exit lifecycle, fees, slippage, funding, cooldown and daily-loss controls;
- live scan-cadence simulation and delayed-entry stress;
- multiple symbols and distinct market regimes;
- baseline comparison, parameter-neighbour stability, bootstrap confidence intervals and multiple-testing correction;
- explicit accounting for unresolved trades and data gaps.

### D. Promotion controller
1. RESEARCH: generate candidate configurations; no D1 production writes.
2. SHADOW: save immutable candidate version and evaluate it on the same live closed candles as baseline; never issue or notify from shadow.
3. ELIGIBLE: only after all release gates pass.
4. ACTIVE: atomically apply a complete configuration version, preserving an automatic rollback snapshot.
5. ROLLBACK: restore the last known-good version if live monitoring breaches safety thresholds.

## 5. Initial conservative release gates

Treat these as configurable defaults to be validated, not as a promise of profitability:

- at least 100 resolved OOS trades overall and at least 30 on each of three liquid symbols;
- positive net expectancy and profit factor above 1.20 after all modeled costs;
- positive expectancy in at least 75% of OOS folds;
- 95% bootstrap lower confidence bound for expectancy above zero after multiple-testing correction;
- acceptable maximum drawdown under the configured risk budget;
- candidate remains non-negative under increased fee/slippage and one-scan-delay stress;
- no critical data-quality, unresolved-outcome or parameter-instability warnings;
- at least 100 resolved shadow outcomes and 30 calendar days of shadow observation before promotion.

A candidate that misses any required gate is REJECTED or INSUFFICIENT_SAMPLE. No gate may be weakened merely to obtain a passing result.

## 6. Autonomy and safety policy

- The AI manager may autonomously generate, test, reject and shadow-test candidates.
- It may only change the active strategy after the release gates pass, a rollback version is saved, and the change is logged with its evidence.
- The global pause switch is a hard safety boundary. The manager must not silently clear an owner-imposed pause or resume signal publication after a safety stop.
- Changes are atomic, versioned, reversible and rate-limited. Never partially apply a configuration.
- Never alter risk_pct above the existing 1% hard cap; never relax max-daily-loss, drawdown or data-quality protections.
- Never use in-sample performance alone to activate a candidate.
- No automatic order placement is permitted.

## 7. AI model strategy

Start with the three existing local ML estimators plus the statistical optimizer and regime classifier. They can run without paying for five external language-model APIs. Add external model providers only as optional, replaceable adapters after explicit credential and cost approval.

A multi-model council is useful for independent critique, code review and hypothesis generation. It is not a substitute for reproducible statistical evidence. Model disagreement should lower confidence or cause abstention, never be averaged into a fabricated probability.

## 8. Existing ML evidence (2026-12-17 report)

The committed multi-market competition report tested nine engines across nine market/timeframe combinations (81 comparisons) with Bonferroni correction. No engine reached `ELIGIBLE_FOR_SHADOW_PROMOTION`.

Examples:
- ETH 1h Random Forest: 27 OOS trades, PF 2.252 and +11.982R, but rejected for insufficient sample and multiple-testing significance.
- ETH 1h decision center: 38 OOS trades, PF 1.385 and +6.537R, but rejected because the result was not significant after correction and did not beat baseline with 95% confidence.
- SOL 1h baseline: 90 OOS trades, PF 1.065 and +2.813R, but positive expectancy appeared in only 2/4 folds.
- Most other ML and rule-engine results were negative or had too few trades.

This is evidence that the project already contains real ML experiments, but none has demonstrated a sufficiently robust edge for promotion. The report is historical and must not be presented as current live performance.

## 9. Required delivery sequence

1. Correct live-cadence and censored-trade handling in the MTF research harness.
2. Build a candidate schema that covers filter enable/disable, weights, required flags, parameters and MTF parameters.
3. Recompute filter outputs for every candidate; add deterministic tests proving changed filter settings really change the evaluated results.
4. Add MTF configuration versioning, shadow mode and atomic rollback.
5. Build the controller state machine, audit log, Persian status/reason reports and admin kill switch.
6. Integrate the existing ML models as candidate scorers; add regime-aware validation only after baseline validation is sound.
7. Test on historical OOS data, then live shadow; only then consider automatic activation.
8. Keep signal issuance paused until the owner deliberately resumes it after reviewing the verified release evidence.

## 10. Acceptance criteria

The feature is not complete until:
- a filter can be automatically disabled or enabled in a research candidate and its parameters can be tuned;
- all changes are validated against the declared schema and risk bounds;
- the candidate is tested with recomputed filter outputs, realistic scan cadence and costs;
- rejected candidates cannot be promoted;
- shadow results are stored and compared with baseline on identical bars;
- activation creates a rollback point and an audit record;
- rollback restores all settings, including MTF parameters;
- tests prove the production bot's Telegram UI, signal tracking and research-only/no-orders boundary remain intact.

## 11. Product mode: AI Council / virtual expert team

The requested Telegram control is a first-class operating mode, not a chat-only feature.

Exact Persian button label:
**🤖 تمام ربات تلگرام در اختیار AI**

The button is an owner/admin-only master switch for the AI Council. It must show an explicit ON/OFF state, current controller, last completed cycle, current task, provider health, and any blocked action. Enabling this mode delegates routine bot operations to the council within the permission matrix below. Disabling it returns control to the owner/admin without deleting settings, history, signals, or audit records.

The council must not claim to be conscious, continuously learning, or infallible. It is a coordinated set of specialist agents with fixed responsibilities, shared verified evidence, independent reports, and an auditable orchestrator.

### 11.1 Specialist seats

1. **Chief Coordinator / مدیر ارشد:** receives scheduled and event-driven tasks, assigns work, checks completion, resolves conflicts, and writes the final Persian report. It cannot override hard safety gates.
2. **Market Structure Analyst / تحلیل‌گر ساختار بازار:** trend, swing structure, BOS/CHoCH, liquidity areas, pivots, support/resistance, and multi-timeframe alignment.
3. **Quant Researcher / پژوهشگر کمی:** strategy hypotheses, reproducible backtests, expectancy, PF, drawdown, confidence intervals, walk-forward folds, and multiple-testing correction.
4. **Risk Officer / مسئول ریسک:** entry/stop/target geometry, net RR after costs, correlated exposure, daily loss limits, volatility, and invalidation. It has veto power over a proposed signal.
5. **Skeptical Reviewer / منتقد مستقل:** constructs the strongest opposing case, searches for lookahead, data leakage, regime mismatch, and reasons to reject the setup.
6. **Data & Operations Sentinel / ناظر داده و عملیات:** validates candle closure, freshness, gaps, funding, exchange responses, rate limits, scheduler health, webhook, and Telegram delivery.
7. **Bot Operations Steward / مدیر عملیات تلگرام:** handles permitted routine bot operations, status reports, watchlists, scan requests, user-facing explanations, and queue triage. It cannot grant admin privileges, alter ownership, expose secrets, or change commercial entitlements.

Seats may use different model providers, local ML models, deterministic engines, or a combination. A role is not considered active merely because its name appears in the UI: its provider, model/version, last successful execution, latency, and error state must be recorded.

### 11.2 Council decision protocol

For every candidate signal:
1. The deterministic scanner creates a candidate from closed, validated market data.
2. Specialist agents receive the same immutable evidence packet and data timestamp. They return schema-validated findings, confidence rationale, risks, and explicit abstain/reject/accept status.
3. The skeptical reviewer must attempt to falsify the thesis.
4. The risk officer and data sentinel have hard vetoes. A veto, stale data, missing required data, unresolved provider failure, or contradictory critical evidence means no signal.
5. The coordinator produces a concise Persian decision report with supporting evidence and dissent. It may not turn a model's natural-language confidence into a statistical win probability.
6. The deterministic signal engine validates entry, stop, targets, RR, risk and lifecycle. Only that engine may issue a research signal after all configured gates pass.

A simple majority vote is not sufficient. Record each seat's response and the reason for the final decision. Missing responses are not affirmative votes. Disagreement lowers confidence and may force abstention.

### 11.3 Autonomous duty cycle

The controller runs scheduled and event-driven jobs while the owner is away:
- monitor the approved KuCoin USDT-M universe and market-data health;
- scan on the existing scheduler, respecting exchange rate limits and the live per-symbol revisit cadence;
- prioritize candidates for deeper multi-agent review rather than calling every external LLM on every candle;
- maintain watchlists and track already-issued research signals, including invalidation and closure;
- run bounded research jobs on a separate queue, never blocking live signal tracking;
- inspect filter performance and market regimes; propose, test, reject, or shadow-test settings;
- produce periodic Persian summaries and urgent alerts for operational failures or important signal lifecycle events;
- maintain a durable task queue so a Worker restart does not lose work, and use leases/idempotency to prevent duplicate jobs or Telegram messages.

Each job must have a deadline, retry limit, provider budget, and a terminal status. Repeated failure triggers safe degradation and an owner alert, not endless retries.

### 11.4 Telegram master-switch semantics

The master switch controls AI delegation, not the global signal safety pause:
- ai_council_enabled: whether the council may run its permitted tasks.
- paused: whether new research signals may be issued.
- Turning AI Council ON must never silently change paused=false.
- If signal publication is paused, the council may continue surveillance, tracking, research and reporting, but it must label candidate signals as **پیش‌نویس / متوقف به‌علت مکث ایمنی** and must not publish them as active signals.
- Only the owner/admin's explicit resume action may clear an owner-imposed pause.
- The master switch OFF stops new delegated jobs, lets safe in-flight tracking finish, and leaves all configuration/history intact.

### 11.5 Delegated permission matrix

**Allowed autonomously (within existing limits):**
- read market data and project diagnostics;
- scan, rank and maintain watchlists;
- track and update the lifecycle of existing research signals;
- create research candidates and run historical tests;
- enable/disable filters and tune parameters in isolated candidate configurations;
- run shadow comparisons and reject weak candidates;
- activate a candidate only after every release gate passes, a rollback snapshot is verified, and the controller records the complete evidence;
- restart/retry recoverable application tasks where supported and safe;
- answer routine bot questions using verified project state.

**Never allowed:**
- place, modify, or cancel exchange orders;
- change leverage, withdraw, transfer, or access trading permissions;
- access or request trading-enabled API keys;
- exceed the 1% risk hard cap or relax hard risk/data-quality controls;
- clear the owner's global pause;
- change owner/admin identity, grant admin rights, remove the owner, or change subscription/payment entitlements;
- expose secrets, API keys, personal user data, or private logs to external model providers;
- invent market data, backtest results, model identities, or successful provider connections.

**Require owner confirmation:**
- enabling a new paid external AI provider or increasing its budget;
- sending a mass broadcast to all Telegram users;
- changing subscription tariffs or access policy;
- destructive actions, deleting history, resetting user records, or changing ownership/security settings;
- resuming signal publication after an owner safety pause.

### 11.6 Multi-provider model gateway

Implement replaceable adapters behind one internal gateway. Candidate providers may include OpenAI, Anthropic Claude, and Google Gemini; additional providers are optional, not mandatory. The gateway must support:
- provider/model registry and per-role routing;
- secret storage in Cloudflare secrets, never source code, D1 plaintext, Telegram messages, or logs;
- timeouts, retries with bounded backoff, circuit breakers, concurrency caps and per-provider token/cost budgets;
- structured JSON outputs validated against versioned schemas;
- prompt/version tracking, model/version tracking, request IDs, latency and sanitized error logs;
- fallback routing only when the fallback provider is configured and authorized;
- data minimization: send only the minimum public market evidence needed, never exchange credentials or private Telegram user content;
- deterministic operation when all external providers are unavailable.

External LLMs are optional expert reviewers, not the source of truth for prices, candles, indicators, trade outcomes or risk calculations. Those values must come from exchange data and reproducible code. Never represent a provider as connected until a real credential is configured, a health check succeeds, and an end-to-end test is recorded.

No external provider should be enabled or incur cost without the owner's explicit approval of the provider, credential setup, and spending ceiling. Keep a local-only mode available.

### 11.7 Owner dashboard and Telegram reporting

The AI control screen and Telegram admin menu should display:
- AI Council: ON/OFF and mode (local-only / multi-provider);
- active specialist seats and provider health;
- current market regime and last successful universe scan;
- symbols scanned, candidates reviewed, signals accepted/rejected/abstained;
- current and recent research tasks with status;
- active filter/config version and last validated change;
- shadow performance versus baseline, sample size, OOS PF, expectancy and drawdown;
- data-quality warnings, API errors, rate limits, and Telegram delivery status;
- last owner pause/resume action and whether signal publication is still paused;
- a chronological, searchable audit trail with before/after settings and evidence references.

All reports must be Persian-first, concise, readable on Android, and avoid dense tables in Telegram. Important actions must include an explanation and a link/reference to the detailed report.

### 11.8 Cost-aware orchestration

Do not fan out every scan to every paid model. Use deterministic rules and existing local estimators for routine filtering. Call external models only for shortlisted candidates, disputes, periodic strategy reviews, and high-impact configuration proposals. Cache identical evidence packets, deduplicate requests, and enforce hard daily/monthly spend ceilings. If the ceiling is reached, fall back to local analysis and explicitly report reduced review coverage.

### 11.9 New acceptance tests

The feature is not complete until tests prove:
- owner-only master switch ON/OFF works and survives Worker restarts;
- AI mode and global signal pause are independent and cannot clear one another;
- every specialist produces a schema-valid, traceable response or an explicit failure/abstention;
- risk/data vetoes prevent signal publication regardless of LLM consensus;
- provider timeout, malformed output, rate limit, budget exhaustion and total provider outage fail safely;
- external provider requests never contain exchange secrets or private Telegram user data;
- duplicate cron delivery/retries cannot create duplicate signals or duplicate Telegram notifications;
- the council can continue tracking existing signals while new signal publication is paused;
- autonomous configuration changes are atomic, versioned, reversible, and pass the existing OOS/shadow gates;
- all protected Telegram commands, keyboards, filters, subscriptions, admin controls and signal history remain backward-compatible;
- no code path can place an exchange order or change leverage/withdrawal permissions;
- integration tests cover the full flow from scheduled scan to council review, deterministic risk gate, Telegram report, audit log and rollback.


### 11.10 Verified integration points in the current repository

The current main-branch Telegram implementation has been inspected. The first implementation should extend, not replace, these existing paths:
- cloudflare/src/keyboards.js: adminKeyboard() for the exact persistent reply-keyboard button and BUTTONS for button routing. Existing keyboard entries must remain intact.
- cloudflare/src/telegram.js: ADMIN_CMDS, doAdmin(), and handleUpdate() for admin authorization, master-switch handling, status rendering, and callbacks. The current admin menu already contains “🧠 موتورها و AI”; the new master switch must be an additional control, not a replacement.
- cloudflare/src/store.js: kvGet()/kvSet() and existing audit helpers for durable controller state. Add a dedicated migration/table only if queue concurrency, audit retention, or transactional guarantees cannot be met safely with the current schema.
- cloudflare/src/index.js: scheduled() for bounded orchestration after the existing signal lifecycle tick. AI jobs must not delay or prevent signal tracking, alerts, daily reports, webhook maintenance, or cleanup.
- cloudflare/src/mtf_service.js and cloudflare/src/service.js: existing scanner and lifecycle boundaries. The AI Council must consume candidate/evidence events without creating a parallel scanner or bypassing the deterministic issuance gate.

Implementation order:
1. Add isolated, unit-tested controller state and permission checks.
2. Add the owner-only master switch and a truthful status screen; initially OFF by default.
3. Add a durable, bounded task queue and operational audit events.
4. Add local-only specialist review using verified existing engine outputs; clearly identify it as local/rule-based until an actual model provider is configured.
5. Add external provider adapters only after secret configuration and owner-approved spending limits.
6. Connect candidate review to the deterministic signal pipeline in shadow mode first.
7. Only after end-to-end tests, enable delegated operation. Never auto-resume the currently owner-paused signal publisher.

Do not expose a live-looking ON state when the controller has no runnable specialist seats. The UI must report “آماده‌سازی / provider not configured” or keep the feature unavailable until a tested local or external seat is operational.
