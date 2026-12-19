# Quality-filter probe analysis
Date: 2026-12-19
Branch: `research/quality-filter-probes-65-20261219`
Source run: https://github.com/2233064-sudo/ADNANI-FUTURES-AI/actions/runs/50515211430
Artifact: `adnani-checkpointed-research-65-symbols`

## Scope and safeguards
- Research-only branch. No deployment, no exchange orders, and no Telegram changes.
- 65/65 selected symbols passed strict candle, funding, and 4h coverage checks.
- 1h timeframe, 5,500 candles, 4 walk-forward folds, closed candles, fees/slippage/funding included.
- Current active-contract universe has survivorship-bias limitations.
- Promotion gate requires at least 30 training trades, at least 10 trades and positive PF/net R in every training fold, and at least 15 positive untouched holdout trades.

## Baseline comparison
| Mode | Trades | Wins | Win rate | PF | Net R |
|---|---:|---:|---:|---:|---:|
| Legacy best match | 86 | 14 | 16.28% | 0.961 | -3.029 |
| Robust quantile | 93 | 18 | 19.35% | 1.047 | +3.792 |

The aggregate robust result is only slightly positive and is not stable across folds. It is not evidence of a deployable edge.

## Direction and setup diagnostics
Robust mode:
- SHORT: 65 trades, 15 wins, +17.068 R aggregate.
- LONG: 28 trades, 3 wins, -13.278 R aggregate.
- Setup B: 91 trades, 17 wins, -1.296 R.
- Setup A: 2 trades, insufficient sample.
- `falling_trendline` reference: 16 trades, 0 wins, -17.326 R.
- `rising_trendline` reference: 16 trades, 5 wins, +13.621 R.
- Support reference: 49 trades, 10 wins, +3.447 R aggregate, but unstable by fold.

These are descriptive slices, not independently validated filters. They must not be used to select parameters against the holdout.

## Fold stability
Robust mode:
| Fold | Trades | Wins | Net R |
|---|---:|---:|---:|
| 1 | 23 | 7 | +14.696 |
| 2 | 28 | 4 | -2.100 |
| 3 | 19 | 5 | +3.806 |
| 4 (untouched holdout) | 23 | 2 | -12.612 |

The training folds are not consistently profitable. The untouched holdout is materially negative.

## Quality-filter probes
| Probe | Training trades | Training PF | Training net R | Holdout trades | Holdout PF | Holdout net R |
|---|---:|---:|---:|---:|---:|---:|
| Directional close >= 0.65 | 42 | 1.405 | +13.413 | 10 | 0.000 | -10.804 |
| Opposing wick <= 0.30 | 39 | 1.395 | +12.236 | 7 | 0.000 | -7.473 |
| Both | 39 | 1.395 | +12.236 | 7 | 0.000 | -7.473 |
| Momentum fade <= 0 | 21 | 1.879 | +14.256 | 8 | 0.920 | -0.637 |

No probe passes the promotion gate. Momentum fade is also below the minimum training sample.

## Research decision
1. Reject promotion of every quality filter from this experiment.
2. Do not alter production strategy, Cloudflare deployment, Telegram behavior, or keyboard.
3. Next investigation should focus on why performance reverses across folds, especially the LONG/SHORT asymmetry and the high-loss falling-trendline reference. Treat these as hypotheses only.
4. Any follow-up must pre-register the hypothesis and thresholds using training data only, then evaluate once on a newly collected untouched time window. Do not re-tune against fold 4.
