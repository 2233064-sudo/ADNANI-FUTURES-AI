# ADNANI FUTURES AI: Pattern diagnostics, 2026-12-19

## Source and execution

- Source: GitHub Actions run 50515211430, artifact `adnani-checkpointed-research-65-symbols`.
- Artifact recovered successfully; 65/65 symbols, 100% candle/funding dataset coverage.
- Source report timestamp: 2026-12-19T17:07:45Z.
- The diagnostic script was corrected for the actual report schema (string `setup_reference`, object-valued 4h regime, and null-safe numeric parsing), then executed locally against the recovered JSON. Node syntax check passed.
- This is research-only. No production deployment, Telegram changes, or live trading actions were performed.

## Overall robust-quantile result

| Metric | Result |
|---|---:|
| Trades | 93 |
| Wins / losses | 18 / 75 |
| Win rate | 19.35% |
| Profit factor | 1.047 |
| Net result | +3.79R |
| Expectancy | +0.0407R/trade |
| Max drawdown | 16.63R |
| Sharpe | 0.16 |
| Median trade | -1.0615R |

The positive aggregate net R is very small relative to drawdown and is not evidence of a robust edge. The median trade is a loss; a small number of large winners carry the aggregate.

## Strongest descriptive asymmetries

### Direction

- SHORT: 65 trades, 23.1% wins, PF 1.315, +17.07R.
- LONG: 28 trades, 10.7% wins, PF 0.510, -13.28R.

The aggregate result is carried by SHORT trades. This is a hypothesis for a fresh independent test, not permission to disable LONGs in production.

### Setup reference

- LONG / falling_trendline: 16 trades, 0 wins, -17.33R.
- SHORT / rising_trendline: 16 trades, 31.25% wins, PF 2.107, +13.62R.
- SHORT / support: 49 trades, 20.4% wins, PF 1.082, +3.45R.
- LONG / resistance: 10 trades, 20% wins, PF 0.881, -1.04R.

The two trendline groups show a striking directional asymmetry, but 16 trades per group is exploratory sample size only.

### 4h regime

- BEAR: 63 trades, PF 1.144, +7.80R.
- BULL: 16 trades, PF 0.620, -5.87R.
- NEUTRAL: 14 trades, PF 1.158, +1.86R.

BULL and NEUTRAL groups are small. Regime findings need independent confirmation.

### Walk-forward folds

- Fold 1: 23 trades, PF 1.854, +14.70R.
- Fold 2: 28 trades, PF 0.919, -2.10R.
- Fold 3: 19 trades, PF 1.254, +3.81R.
- Fold 4: 23 trades, PF 0.458, -12.61R.

The untouched fold 4 is materially negative. This is a major warning against promotion.

### Exit distribution

- 75 SL exits: -81.30R combined.
- 18 TP1_TP2 exits: +85.09R combined.

This payoff shape explains the low win rate and fragile aggregate. Do not optimize the target/stop geometry on the same holdout.

## Filter probes: no promotion

All tested filters failed promotion gates:

- Directional close >= 0.65: training +13.41R, but fold-4 holdout 10 trades, 0 wins, -10.80R.
- Opposing wick <= 0.30: training +12.24R, but holdout 7 trades, 0 wins, -7.47R.
- Combined close/wick: same result as opposing-wick probe in this sample; holdout failed.
- Momentum fade <= 0: only 21 training trades, below minimum sample; holdout 8 trades, PF 0.92, -0.64R.

No filter is approved for the live signal engine.

## Research decisions

1. Preserve the current production strategy and Telegram behavior unchanged.
2. Do not merge this research branch or deploy these probes.
3. Next test should use a genuinely new chronological window, with the universe fixed before outcomes are observed and a separate untouched confirmation period.
4. Pre-register directional and trendline hypotheses; report LONG and SHORT independently, plus symbol concentration and fold stability.
5. Require meaningful sample size, positive expectancy/PF, controlled drawdown, and confirmation on the new untouched period before considering any filter change.
6. Treat active-contract universe survivorship bias as an unresolved limitation.

## Files

- Diagnostic runner: `cloudflare/research/analyze_pattern_diagnostics.mjs`.
- Study protocol: `cloudflare/research/next-entry-exit-study-plan-2026-12-19.md`.
- Original raw report is retained as the GitHub Actions artifact; it was not copied into the production tree.
