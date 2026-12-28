# Experimental optimization protocol

**Scope:** research-only diagnostics on `feature/opt-v1`. This document and its helper modules do not change production signal decisions, Telegram behavior, database schemas, or Cloudflare deployment configuration.

## Implemented diagnostics

- `adnani/analysis/regime.py` and `cloudflare/src/regime.js` provide matching, isolated helpers for ADX, normalized Bollinger Band Width, RSI slope, and a three-zone ADX classifier.
- ADX uses Wilder smoothing, excludes the first DM/TR observation, and for period 14 first provides DI at index 14 and ADX at index 27. Warm-up values are `None` / `null`.
- ADX is trend-strength only. +DI/-DI provide directional context; ADX itself does not identify LONG or SHORT.
- The classifier returns `range` below 20, `transition` from 20 through 25 inclusive, `trend` above 25, and `unknown` when data is missing or non-numeric.
- Bollinger width is normalized as (upper - lower) / middle using population standard deviation and is a volatility diagnostic, not a directional signal.
- RSI slope is the change in RSI points over the requested number of closed candles.
- The helpers are not registered as filters and are not called by the live engine. Existing defaults remain unchanged.

## Required experiment matrix

Keep the current engine as Version A. Run the following variants on identical datasets and costs:

1. A: baseline, unchanged.
2. B: ADX/BB regime diagnostics only, initially report-only. Test a separate regime gate only after the diagnostics are validated.
3. C: RSI slope as an isolated confirmation, with thresholds swept rather than hard-coded.
4. D: RVOL threshold sweep at 1.0, 1.3, 1.5, 1.75, and 2.0.
5. E: Pattern Engine on versus off, with all other settings identical.
6. F: combined variant using only components that individually show stable out-of-sample benefit.

Do not change the default RSI thresholds, RVOL threshold, stop model, targets, or Pattern Engine settings during these diagnostic tests.

## Validation rules

- Use closed candles only and preserve the existing warm-up boundary.
- Model entry at the next executable price, including gap and slippage. If the current simulator cannot model this faithfully, report the limitation and do not claim executable performance.
- Keep taker fee at the repository's configured 0.06% per fill and slippage at 3 bps per fill unless a separately sourced scenario is explicitly tested. Include funding when available.
- Use multiple symbols and market regimes; do not infer an edge from a single six-month BTC/ETH slice.
- Report total trades, PF, expectancy in R, net R, max drawdown, Sharpe, win rate, average holding time, LONG/SHORT splits, per-symbol and per-timeframe results, and fold-level results.
- Keep in-sample optimization separate from untouched out-of-sample evaluation. Report low sample sizes and uncertainty; never tune to the final OOS window.
- Require Python/JavaScript numerical parity for every new diagnostic before using it in an experiment.
- No performance threshold alone authorizes production rollout. A positive PF with too few trades or unstable folds is insufficient.

## Safety and release

- No live engine integration, Telegram changes, D1 migrations, secrets, or Worker deployments are part of this phase.
- Experimental modules remain unused by default.
- A separate reviewed PR is required for any later engine integration.
- Production rollout requires a distinct explicit release decision after code review and reproducible validation.
