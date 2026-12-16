// Reproducible research export shared by the browser worker and Node regression tests.
export const ENGINE_VERSION = "adnani-js-2.0";

export async function sha256(value) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function buildDataset(input) {
  const {
    symbol, timeframe, startMs, endMs, runMode, folds, requestedDays,
    requestedStartMs, requestedEndMs, warmupBars, candles, htf, funding,
    settings, filters, result, gaps = [],
  } = input;
  if (!Array.isArray(candles) || !candles.length) throw new Error("dataset requires candles");
  if (!Number.isInteger(warmupBars) || warmupBars < 0 || warmupBars > candles.length) {
    throw new Error("invalid warmupBars");
  }

  const candleRows = candles.map((c) => [
    c.ts, c.open, c.high, c.low, c.close, c.volume, c.turnover || 0,
  ]);
  const htfRows = Object.fromEntries(Object.entries(htf || {}).map(([key, rows]) => [
    key, rows.map((c) => [c.ts, c.open, c.high, c.low, c.close, c.volume, c.turnover || 0]),
  ]));
  const evaluationRows = candleRows.slice(warmupBars);
  const dataset = {
    format: "adnani-backtest-dataset-v1",
    engine_version: ENGINE_VERSION,
    hash_algorithm: "SHA-256",
    dataset_hash_scope: "SHA-256 of JSON.stringify of every dataset field except dataset_sha256",
    evaluation_candle_count_scope: "post-warm-up candles, including the final candle available for trade exits",
    symbol,
    timeframe,
    start_ms: startMs,
    end_ms: endMs,
    run_mode: runMode,
    folds: runMode === "walkforward" ? folds : null,
    run_result: result,
    requested_days: requestedDays,
    requested_start_ms: requestedStartMs,
    requested_end_ms: requestedEndMs,
    data_start_ms: candles[0].ts,
    data_end_ms: endMs,
    evaluation_start_ms: candles[warmupBars] ? candles[warmupBars].ts : candles[0].ts,
    evaluation_end_ms: endMs,
    warmup_bars: warmupBars,
    warmup_end_index_exclusive: warmupBars,
    data_candle_count: candleRows.length,
    evaluation_candle_count: evaluationRows.length,
    evaluation_entry_bar_count: Number(result?.metrics?.bars_evaluated || 0),
    candles: candleRows,
    htf: htfRows,
    funding: funding || [],
    settings,
    filters,
    data_gaps: gaps,
    candles_sha256: await sha256(candleRows),
    evaluation_candles_sha256: await sha256(evaluationRows),
  };
  dataset.dataset_sha256 = await sha256(dataset);
  return dataset;
}

/** Reject discontinuous OHLCV input before indicators or trade-duration logic can bridge missing bars. */
export function assertNoCandleGaps(gaps) {
  if (!Array.isArray(gaps)) throw new Error("invalid candle gap metadata");
  if (gaps.length) {
    const [before, after] = gaps[0];
    throw new Error(`Backtest aborted: ${gaps.length} candle gap(s) detected; first gap spans ${new Date(before).toISOString()} to ${new Date(after).toISOString()}. Reload complete continuous market data before evaluating performance.`);
  }
}
