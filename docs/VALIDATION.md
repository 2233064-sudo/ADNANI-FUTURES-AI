# Validation report – real KuCoin data

**These are historical simulations, not live trading results. They do not predict future performance.**

- Data: KuCoin Futures public REST, real closed klines + real historical funding, 2025-12-14 → 2026-12-14 (365 days).
- Defaults of v1.0.0, all 20 filters enabled (order-flow filters and open interest return NO_DATA in backtests because no public history exists).
- Costs: taker fee 0.06 % per fill, slippage 3 bps per fill, funding every 8 h. Risk: fixed 1 % of a hypothetical 10 000 USDT per trade (non-compounded).
- Exit model: 50 % at TP1 (1.5R) and stop to break-even, rest at TP2 (3R); stop assumed first if both are touched in one bar; expiry 24 bars.
- Walk-forward: 4 folds, ~70 % in-sample optimisation (12 parameter combos: min_score, min_agree, rr_tp1), ~30 % out-of-sample. Only out-of-sample trades are counted in the walk-forward rows.
- Reproduce: `python -m adnani backtest XBTUSDTM 1h --days 365` and `... --walkforward --folds 4`.

| Run | Symbol | TF | Trades | Win% | PF | Net R | Net USDT | MaxDD R | Expectancy R | Avg win/loss R | Sharpe | Recovery | LONG n / R | SHORT n / R | Overfit flags |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| backtest | ETHUSDTM | 1h | 194 | 40.2 | 0.85 | -15.17 | -1517 | 30.82 | -0.078 | 1.10 / -0.87 | -0.99 | -0.49 | 90 / -17.7 | 104 / 2.6 | n/a |
| walkforward (OOS only) | ETHUSDTM | 1h | 27 | 48.1 | 1.56 | 6.47 | 647 | 6.31 | 0.239 | 1.38 / -0.82 | 0.97 | 1.02 | 10 / 3.5 | 17 / 2.9 | LOW SAMPLE: only 27 OOS trades - not statistically meaningful |
| backtest | ETHUSDTM | 4h | 52 | 36.5 | 0.86 | -3.62 | -362 | 12.08 | -0.070 | 1.21 / -0.81 | -0.46 | -0.30 | 21 / -5.7 | 31 / 2.1 | n/a |
| walkforward (OOS only) | ETHUSDTM | 4h | 14 | 35.7 | 0.66 | -3.15 | -315 | 5.16 | -0.225 | 1.23 / -1.03 | -0.69 | -0.61 | 6 / -1.7 | 8 / -1.5 | LOW SAMPLE: only 14 OOS trades - not statistically meaningful; UNSTABLE PARAMS: best parameters differ in every fold |
| backtest | SOLUSDTM | 1h | 192 | 41.1 | 0.92 | -7.92 | -793 | 16.15 | -0.041 | 1.10 / -0.84 | -0.53 | -0.49 | 79 / -14.1 | 113 / 6.1 | n/a |
| walkforward (OOS only) | SOLUSDTM | 1h | 46 | 50.0 | 1.56 | 11.00 | 1100 | 3.93 | 0.239 | 1.34 / -0.86 | 1.29 | 2.80 | 21 / 4.6 | 25 / 6.4 | none |
| backtest | SOLUSDTM | 4h | 51 | 43.1 | 1.11 | 2.79 | 280 | 9.43 | 0.055 | 1.28 / -0.88 | 0.34 | 0.30 | 16 / 3.4 | 35 / -0.6 | n/a |
| walkforward (OOS only) | SOLUSDTM | 4h | 16 | 31.2 | 0.80 | -1.88 | -188 | 5.40 | -0.117 | 1.50 / -0.85 | -0.39 | -0.35 | 6 / -0.7 | 10 / -1.2 | OVERFIT: in-sample positive but out-of-sample expectancy <= 0; LOW SAMPLE: only 16 OOS trades - not statistically meaningful |
| backtest | XBTUSDTM | 1h | 187 | 43.9 | 0.89 | -10.23 | -1023 | 22.53 | -0.055 | 1.02 / -0.89 | -0.69 | -0.45 | 79 / -16.5 | 108 / 6.3 | n/a |
| walkforward (OOS only) | XBTUSDTM | 1h | 34 | 35.3 | 0.72 | -5.21 | -521 | 9.54 | -0.153 | 1.12 / -0.85 | -0.80 | -0.55 | 14 / -8.7 | 20 / 3.5 | OVERFIT: in-sample positive but out-of-sample expectancy <= 0 |
| backtest | XBTUSDTM | 4h | 53 | 37.7 | 0.87 | -3.65 | -365 | 13.09 | -0.069 | 1.18 / -0.83 | -0.45 | -0.28 | 19 / -5.4 | 34 / 1.8 | n/a |
| walkforward (OOS only) | XBTUSDTM | 4h | 19 | 21.1 | 0.43 | -7.55 | -755 | 7.55 | -0.397 | 1.42 / -0.88 | -1.58 | -1.00 | 7 / -5.9 | 12 / -1.6 | OVERFIT: in-sample positive but out-of-sample expectancy <= 0; LOW SAMPLE: only 19 OOS trades - not statistically meaningful |

## Conclusion
- In 5 of 6 full-period backtests the expectancy is **negative** after costs (only SOLUSDTM 4h is slightly positive, +0.055R/trade on 51 trades — not statistically meaningful).
- Walk-forward OOS is positive on ETHUSDTM 1h and SOLUSDTM 1h, but only with 27 trades (flagged LOW SAMPLE) and 46 trades (not flagged, still far too few to rely on), while the same symbols' full-period backtests are negative. Three of six runs are flagged **OVERFIT** (in-sample positive, OOS ≤ 0).
- Consistent pattern across all symbols on 1h: SHORT trades were net positive, LONG trades net negative in this period. This is a one-year, one-regime observation, not an edge.
- **Verdict: no validated edge. The system must stay research-only.** The dashboard therefore shows "Not validated" as confidence for every setup until ≥ 30 forward/out-of-sample results exist for it.
- No parameters were tuned to make these numbers look better.
