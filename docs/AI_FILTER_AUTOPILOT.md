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
