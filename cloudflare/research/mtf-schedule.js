/** Model the live round-robin scheduler: batchSize symbols per cron tick over universeSize symbols. */
export function buildMtfScanSchedule(candles, symbol, {
  stepMs,
  cronIntervalMs = 60000,
  universeSize = 75,
  batchSize = 10
} = {}) {
  if (!Array.isArray(candles) || candles.length === 0) throw new TypeError("candles must be a non-empty array");
  if (!Number.isFinite(stepMs) || stepMs <= 0) throw new TypeError("stepMs must be positive");
  if (!Number.isFinite(cronIntervalMs) || cronIntervalMs <= 0) throw new TypeError("cronIntervalMs must be positive");
  if (!Number.isInteger(universeSize) || universeSize < 1 || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > universeSize) {
    throw new RangeError("universeSize and batchSize must be positive integers with batchSize <= universeSize");
  }
  for (let i = 1; i < candles.length; i++) {
    if (!Number.isFinite(candles[i].ts) || candles[i].ts <= candles[i - 1].ts) throw new TypeError("candles must have strictly increasing timestamps");
  }
  const minMinutes = Math.floor(universeSize / batchSize);
  const maxMinutes = Math.ceil(universeSize / batchSize);
  const meanMinutes = universeSize / batchSize;
  const phaseMinutes = [...String(symbol ?? "")].reduce((n, ch) => n + ch.charCodeAt(0), 0) % maxMinutes;
  const scanDue = new Uint8Array(candles.length);
  const events = [];
  let scanAt = Math.ceil(candles[0].ts / cronIntervalMs) * cronIntervalMs + phaseMinutes * cronIntervalMs;
  let scanInterval = minMinutes;
  let scanPointer = 0;
  while (scanAt <= candles[candles.length - 1].ts + stepMs) {
    while (scanPointer < candles.length && candles[scanPointer].ts + stepMs <= scanAt) scanPointer++;
    const evaluatedIndex = scanPointer - 1;
    if (evaluatedIndex >= 0) {
      scanDue[evaluatedIndex] = 1;
      events.push({ at: scanAt, index: evaluatedIndex, interval_minutes: scanInterval });
    }
    scanAt += scanInterval * cronIntervalMs;
    scanInterval = scanInterval === minMinutes ? maxMinutes : minMinutes;
  }
  return { scanDue, events, scheduledScans: events.length, phaseMinutes, minMinutes, maxMinutes, meanMinutes };
}
