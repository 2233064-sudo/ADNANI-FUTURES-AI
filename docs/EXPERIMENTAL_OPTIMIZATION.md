# Experimental optimization protocol

**Scope:** research-only diagnostics on `feature/audit-v1`. This document and its helper modules do not change production signal decisions, Telegram behavior, database schemas, or Cloudflare deployment configuration.

## Implemented diagnostics

- `adnani/analysis/regime.py` and `cloudflare/src/regime.js` provide matching, isolated helpers for ADX, normalized Bollinger Band Width, RSI slope, and a three-zone ADX classifier.
- ADX uses Wilder smoothing, excludes the first DM/TR observation, and for period 14 first provides DI at index 14 and ADX at index 27. Warm-up values are `None` / `null`.
- ADX is trend-strength only. +DI/-DI provide directional context; ADX itself does not identify LONG or SHORT.
- The classifier returns `range` below 20, `transition` from 20 through 25 inclusive, `trend` above 25, and `unknown` when data is missing or non-numeric.
- Bollinger width is normalized as (upper - lower) / middle using population standard deviation and is a volatility diagnostic, not a directional signal.
- RSI slope is the change in RSI points over the requested number of closed candles.
- The helpers are not registered as filters and are not called by the live engine. Existing defaults remain unchanged.

## Initial public-data ADX experiment (2026-12-28)

A reproducible research-only run used KuCoin public Futures REST data for 365 days, 1H, XBTUSDTM, ETHUSDTM and SOLUSDTM. Each symbol had 8,759 closed candles, 8,458 evaluated bars, four purged OOS folds and 1,098 historical funding points. The run used repository defaults: 0.06% taker fee per fill and 3 bps slippage per fill.

| Symbol | Variant | Trades | PF | Expectancy (R) | Net R | Max DD (R) |
|---|---|---:|---:|---:|---:|---:|
| XBTUSDTM | Baseline | 83 | 0.681 | -0.1664 | -13.811 | 15.627 |
| XBTUSDTM | ADX > 25 | 57 | 0.561 | -0.2456 | -14.001 | 14.954 |
| ETHUSDTM | Baseline | 88 | 0.660 | -0.1982 | -17.441 | 21.910 |
| ETHUSDTM | ADX > 25 | 56 | 0.840 | -0.0863 | -4.834 | 8.671 |
| SOLUSDTM | Baseline | 87 | 0.949 | -0.0266 | -2.312 | 10.669 |
| SOLUSDTM | ADX > 25 | 57 | 0.840 | -0.0868 | -4.949 | 12.920 |

**Result: ADX trend gate NOT SUPPORTED.** It reduced trade counts, but every symbol still had PF below 1 and negative OOS expectancy. It worsened XBT and SOL. ETH improved relative to baseline and beat baseline expectancy in 3/4 folds, but still had PF 0.84 and expectancy -0.0863R. The gate beat baseline in 0/4 XBT folds, 3/4 ETH folds and 2/4 SOL folds. No production edge was demonstrated.

### Next-bar-open fill sensitivity

The same public-data run was repeated with the research-only next-bar-open simulator. It enters at the next candle open, includes that entry candle in the stop/target path, applies configured fee/slippage and historical funding, retains signal-candle structural SL/TP levels, and skips opens already beyond SL or TP1.

| Symbol | Variant | Trades | PF | Expectancy (R) | Net R | Max DD (R) |
|---|---|---:|---:|---:|---:|---:|
| XBTUSDTM | Next-open baseline | 83 | 0.682 | -0.1663 | -13.804 | 15.568 |
| XBTUSDTM | Next-open ADX > 25 | 57 | 0.562 | -0.2454 | -13.987 | 14.976 |
| ETHUSDTM | Next-open baseline | 88 | 0.659 | -0.1985 | -17.469 | 21.929 |
| ETHUSDTM | Next-open ADX > 25 | 56 | 0.843 | -0.0847 | -4.744 | 8.661 |
| SOLUSDTM | Next-open baseline | 87 | 0.942 | -0.0300 | -2.609 | 10.764 |
| SOLUSDTM | Next-open ADX > 25 | 57 | 0.833 | -0.0905 | -5.158 | 12.920 |

The next-open model reaches the same decision: **ADX trend gate NOT SUPPORTED**. All three next-open baseline results remain negative expectancy and below PF 1; the ADX gate remains negative on all three. ETH improves relative to baseline but is still not profitable.

The next-open model is more realistic than signal-close entry, but it is still a candle-open proxy, not a full live execution simulator. It does not model order-book spread/depth, network latency, market impact or partial fills. The checked-in offline fixture was insufficient: it produced zero trades in both variants, so it was not used for performance conclusions.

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
