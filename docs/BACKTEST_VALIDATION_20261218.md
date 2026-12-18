# Independent backtest re-validation (2026-12-18)

Purpose: re-check previously reported results against real KuCoin data. Research only, no orders.

## Method
- Real public KuCoin USDT-M candles (BTC / XBTUSDTM, 1h + 4h HTF), about 5000 1h bars (to 2026-12-18).
- Main engine `walkForward` (4 folds, in-sample optimise / out-of-sample test), default snapshot, default fee and slippage.
- Funding history was NOT included in this run (passed empty), so results are slightly optimistic or pessimistic depending on side.
- Pattern strategy (`patternWalkForward`, 7000 1h bars, 4 folds) was also run.

## Results (out-of-sample)
| Run | Trades | Win rate | PF | Net R | Max DD (R) | Status |
|---|---|---|---|---|---|---|
| Main engine, BTC 1h | 26 | 26.9% | 0.49 | -8.41 | 6.66 | INSUFFICIENT_TRADES (<30) |
| Pattern strategy, defaults | 0 | - | - | 0 | 0 | INSUFFICIENT_TRADES |
| Pattern strategy, min similarity 0.6 | 1 | - | - | +3.6 | 0 | INSUFFICIENT_TRADES |

Per fold (main engine): PF 0.46, 0.35, 0.01, 1.39 (7, 3, 8, 8 trades).

## Conclusion
- Earlier reported figures (e.g. 114 trades, PF 2.69) were NOT reproduced on current code and fresh data.
- No evidence of a profitable edge. Sample sizes are below the 30-trade minimum, so nothing here is statistically conclusive.
- The system must be treated as research signals only. No profit is implied or guaranteed.
