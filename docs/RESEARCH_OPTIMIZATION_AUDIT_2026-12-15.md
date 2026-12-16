# Research Optimization Audit — 2026-12-15

## Safety boundary
- Research-only. No exchange order API, API keys, order placement, leverage changes, or withdrawals are permitted.
- No production Worker, D1 row, Cron, secret, or live setting was modified during this audit.
- Work branch: `research/robust-walkforward-20261215`
- Baseline repository commit: `a5e40c957fa22bb18991c922ff0b95ab31030524`
- Worker: `adnani-kucoin-staging`; deployed version observed: `bbeb33ab-1134-4ead-920e-f1dd168a38af`; 100% traffic.
- Cron observed: `*/1 * * * *`; Wrangler config and live worker diagram agree.
- D1 export completed successfully at bookmark `0000005d-00000248-00005142-5f279418015ffb9cccfa9670282c3550`. Export filename: `9dfd90d1-2872-483d-97dd-f841d9362c6a-0000005d-00000248-00005142-5f279418015ffb9cccfa9670282c3550.sql`. Cloudflare returned a temporary signed R2 URL; this environment could not independently download and verify the SQL bytes. Treat export generation as confirmed, local archival as unverified.
- Worker secrets are intentionally not read or exported.

## Confirmed source findings
1. `cloudflare/src/engine.js` defines `MIN_BARS = 60`; the requested 300-bar warm-up is not implemented.
2. `qualityLabel()` can return A, B, or C. `decide()` does not reject B or enforce an A/C allow-list.
3. `cloudflare/src/settings.js` defaults are risk 1%, daily loss 3R, concurrent signals 3, max drawdown 10R. There is no weekly loss setting.
4. `cloudflare/src/backtest.js` uses `MIN_BARS` for precompute; no explicit 300 warm-up or date-range validation is present there.
5. Critical validation defect: `walkForward()` passes only `isB` to `optimise()`, but `optimise()` calls `simulateRun(candles, bars,...)`; `simulateRun()` evaluates entries from IS bars against `candles.slice(b.i + 1)` without an IS boundary. Trades opened near the IS/OOS boundary can therefore exit using candles from the OOS period and influence IS parameter selection. This is cross-boundary leakage and invalidates the current walk-forward estimate until fixed and retested.
6. `simulateRun()` has a daily realized-R gate but no weekly loss gate and no explicit portfolio max-drawdown gate. The live portfolio risk gate is a separate path and must be audited independently.
7. `cloudflare/src/metrics.js` computes drawdown from a sequential cumulative trade-R curve. It is not intrabar/equity-path drawdown and does not model concurrent positions or mark-to-market excursions.
8. The backtest simulator's same-candle precedence is conservative for stop vs TP1/TP2 (stop checked first), but TP1 and TP2 can both be reached on the same candle and are both credited. That assumption must be explicitly tested and documented.
9. Existing documentation reports BTC/XBT 1h full-period results with negative expectancy and weak/negative OOS results. Those are historical simulations, not evidence of a validated edge.
10. `cloudflare/wrangler.toml` points to the staging-named Worker and a one-minute Cron. The live Cloudflare architecture confirms the deployed Worker currently receives 100% of its traffic.

## Required next implementation sequence (feature branch only)
1. Add deterministic tests that reproduce the IS/OOS boundary leakage before fixing it.
2. Add explicit simulation end-boundary handling so an IS trade cannot consume OOS bars; define how open-at-boundary trades are censored or excluded.
3. Keep the configured 300-bar warm-up separate from eligible evaluation bars; expose the boundary in every backtest snapshot and preserve the prehistory needed by indicators.
4. Add grade allow-list/rejection (A and C only; B rejected) behind a disabled-by-default research feature flag.
5. Add risk configuration for 0.5% per trade, one concurrent position, daily 2R and weekly 5R; make backtest and forward risk gates share one definition.
6. Add a data-integrity audit for UTC timestamps, duplicate/out-of-range candles, incomplete bars, gaps, funding alignment and historical order-flow availability.
7. Align trade outcome categories, Net USDT calculation, drawdown definitions and config-version snapshots.
8. Run Python/JS parity, unit, integration, look-ahead, boundary, restart/idempotency, timeout, timezone, and dry-run tests.
9. Re-run a 365-day BTC-USDT 1h test with enough prehistory for the 300-bar warm-up, four chronological OOS folds, realistic fees/slippage/funding, and a locked config hash. No tuning on the final holdout.
10. Stop on any regression or acceptance failure; do not merge or deploy automatically.

## Acceptance guardrails
- Minimum 70 OOS trades in aggregate; report per-fold sample counts and uncertainty.
- Report win-rate separately for TP2/full TP, TP1, breakeven, SL and expired outcomes.
- Report PF, Net R, Net USDT, capital, risk per R, sequential trade drawdown and any intrabar drawdown separately.
- A 70% win rate is a target, not a value to force. Profit factor, expectancy, drawdown, stability across folds and sensitivity to costs are co-equal guardrails.
- A single final holdout remains untouched until the research process and configuration are frozen.


## Follow-up execution-model correction
- Stop-market gap risk was missing: a candle opening beyond the stop was previously filled at the stop trigger. Python and JavaScript simulators now fill at the worse of the stop and candle open, including the post-TP1 breakeven stop.
- Deterministic tests cover long and short stop gaps plus a breakeven gap after TP1.
- Existing parity fixtures were checked against their candle data; none of the fixture cases exercise a stop gap, so this correction does not change those stored expected outputs. Full CI execution remains required.


## Walk-forward metric aggregation correction
- OOS folds reset portfolio state independently, so a concatenated OOS drawdown is not a continuous-portfolio drawdown. The aggregate report now labels Max DD as the worst single OOS fold drawdown.
- Annualized Sharpe now uses the sum of OOS bars, not all IS+OOS bars. Its scope is explicitly labeled as aggregate OOS trades across disjoint folds.
- The dashboard warns that the combined OOS R plot is an ordered aggregate of fold trades, not a continuous equity curve.
- Python and JavaScript regression tests assert the metric scopes and OOS bar denominator. These tests are pending execution because GitHub Actions runners are not being allocated.
