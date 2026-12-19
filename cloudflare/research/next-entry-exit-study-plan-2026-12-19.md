# Next research stage: entry and exit failure analysis
Date: 2026-12-19
Branch: `research/quality-filter-probes-65-20261219`

## Stage A: deterministic trade diagnostics
Offline utility:
`cloudflare/research/analyze_pattern_diagnostics.mjs`

Run from `cloudflare/` after placing the existing research artifact at `artifacts/paired-pattern-ab.json`:

```bash
node research/analyze_pattern_diagnostics.mjs artifacts/paired-pattern-ab.json artifacts/pattern-diagnostics.json
```

It summarizes the existing robust-mode trades by symbol, direction, original direction, fold, exit status, setup, reference type, 4h regime, direction-by-fold, reference-by-direction, setup-by-direction, and pre-entry feature buckets (entry drift, score, net RR, similarity, dominance, momentum and extension).

This utility is offline and read-only. It does not fetch market data, change strategy parameters, call an exchange, deploy a Worker, or interact with Telegram.

## Stage B: hypotheses to test on a fresh period
These are hypotheses, not conclusions or approved filters:

1. **LONG asymmetry:** determine whether poor LONG results are concentrated in BEAR/NEUTRAL 4h regimes, particular symbols, or a specific setup/reference. Do not disable LONG globally based on the prior sample.
2. **Falling-trendline failure:** inspect whether losses cluster around low touch count, weak close confirmation, excessive entry drift, or immediate invalidation. Do not remove the reference type until a fresh sample confirms it.
3. **Entry quality vs. target geometry:** compare actual entry drift, initial stop distance in ATR, net RR, target distance, and realized R. Determine whether losses are caused by late fills, overly wide stops, unrealistic targets, or signal direction.
4. **Exit behavior:** separate SL, TP, breakeven, and expiry exits, then inspect maximum favorable/adverse excursion only if the simulator can calculate them without lookahead.

## Stage C: validation protocol
- Freeze all hypotheses and thresholds using training data only.
- Collect a new chronological data window; do not re-use the old fold-4 holdout for tuning.
- Keep the same symbols and data hashes across paired comparisons.
- Use purged/embargoed walk-forward folds, closed candles, fees, slippage, and signed funding.
- Report each direction, setup, symbol, and regime separately, while enforcing minimum sample sizes.
- Require positive net R and PF above 1 in every training fold, at least 30 training trades, and at least 15 positive untouched holdout trades before a candidate can even be considered.
- Report bootstrap uncertainty and sensitivity to realistic cost increases before proposing promotion.
- No production or Telegram change without separate review and explicit approval.

## Current decision
No strategy filter, direction switch, target adjustment, or stop adjustment is approved. The prior 65-symbol results showed unstable fold performance and a negative untouched holdout. The next step is explanation and fresh evidence, not parameter optimization.
