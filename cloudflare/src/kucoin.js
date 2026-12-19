// KuCoin USDT-M Futures PUBLIC market data only (no API keys, no orders).
// Docs: https://www.kucoin.com/docs-new
export const BASE_URL = "https://api-futures.kucoin.com";
export const KLINE_PAGE = 200;
export const TIMEFRAMES = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "2h": 120, "4h": 240, "8h": 480, "12h": 720, "1d": 1440, "1w": 10080 };
export function tfMs(tf) { if (!Object.hasOwn(TIMEFRAMES, tf)) throw new Error(`unsupported timeframe ${tf}`); return TIMEFRAMES[tf] * 60000; }
export class ExchangeError extends Error {}

export function selectTopUsdtmContracts(contracts, limit = 65, earliestStartMs = null) {
  if (!Array.isArray(contracts)) throw new ExchangeError('invalid active contracts response');
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new RangeError('contract universe limit must be 1..200');
  if (earliestStartMs !== null && !Number.isSafeInteger(earliestStartMs)) throw new RangeError('earliestStartMs must be a safe integer');
  const unique = new Map();
  for (const contract of contracts) {
    const symbol = String(contract?.symbol || '').toUpperCase();
    const turnover = Number(contract?.turnoverOf24h);
    const firstOpenDateRaw = contract?.firstOpenDate;
    const firstOpenDate = firstOpenDateRaw == null || firstOpenDateRaw === '' ? NaN : Number(firstOpenDateRaw);
    if (contract?.status !== 'Open' || contract?.quoteCurrency !== 'USDT' || contract?.settleCurrency !== 'USDT' || !symbol.endsWith('USDTM') || !Number.isFinite(turnover) || turnover <= 0) continue;
    // Historical research must not include contracts listed after its first candle.
    // Unknown listing dates are excluded when a historical start is explicitly supplied.
    if (earliestStartMs !== null && (!Number.isSafeInteger(firstOpenDate) || firstOpenDate > earliestStartMs)) continue;
    const previous = unique.get(symbol);
    if (!previous || turnover > previous.turnoverOf24h) unique.set(symbol, {
      symbol, turnoverOf24h: turnover,
      firstOpenDate: Number.isSafeInteger(firstOpenDate) ? firstOpenDate : null,
    });
  }
  return [...unique.values()].sort((a, b) => b.turnoverOf24h - a.turnoverOf24h || a.symbol.localeCompare(b.symbol)).slice(0, limit);
}


export function parseKline(row) {
  if (!Array.isArray(row) || row.length < 6) return null;
  const [ts, o, h, l, c, v] = [Number(row[0]), Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5])];
  if (![ts, o, h, l, c, v].every(Number.isFinite) || !Number.isInteger(ts)) return null;
  if (Math.min(o, h, l, c) <= 0 || h < Math.max(o, c) || l > Math.min(o, c) || v < 0) return null;
  return { ts, open: o, high: h, low: l, close: c, volume: v, turnover: row.length > 6 ? Number(row[6]) || 0 : 0 };
}

/** Validate every public funding-history row; malformed rows must never silently become zero/NaN fees. */
export function normalizeFundingHistory(rows, startMs, endMs) {
  if (!Array.isArray(rows)) throw new ExchangeError("invalid funding history response");
  const out = new Map();
  for (const row of rows) {
    if (!row || row.timepoint === undefined || row.timepoint === null ||
        row.fundingRate === undefined || row.fundingRate === null ||
        (typeof row.timepoint === "string" && !row.timepoint.trim()) ||
        (typeof row.fundingRate === "string" && !row.fundingRate.trim())) {
      throw new ExchangeError("incomplete funding history row");
    }
    const ts = Number(row.timepoint), rate = Number(row.fundingRate);
    if (!Number.isSafeInteger(ts) || ts < startMs || ts > endMs || !Number.isFinite(rate)) {
      throw new ExchangeError("invalid funding history timestamp or rate");
    }
    if (out.has(ts) && out.get(ts) !== rate) throw new ExchangeError(`conflicting funding rates at ${ts}`);
    out.set(ts, rate);
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]);
}

/**
 * Validate public funding rows against the contract's documented cadence schedule.
 * currentFundingRateGranularity applies through the effective cycle boundary;
 * fundingRateGranularity applies after it. The boundary is the final old-cycle
 * settlement and the anchor for the new cadence. No default interval is assumed.
 */
export function assertFundingCoverage(rows, contract, startMs, endMs) {
  if (!Array.isArray(rows) || !Number.isSafeInteger(startMs) ||
      !Number.isSafeInteger(endMs) || endMs < startMs) {
    throw new ExchangeError("invalid expected funding coverage range");
  }
  const oldInterval = Number(contract?.currentFundingRateGranularity);
  const newInterval = Number(contract?.fundingRateGranularity);
  const transition = Number(contract?.effectiveFundingRateCycleStartTime);
  if (!Number.isSafeInteger(oldInterval) || oldInterval <= 0 ||
      !Number.isSafeInteger(newInterval) || newInterval <= 0 ||
      !Number.isSafeInteger(transition) || transition <= 0) {
    throw new ExchangeError("missing or invalid contract funding cadence metadata");
  }

  const expected = new Set();
  // Old cadence ends at the effective boundary (inclusive). Start near the
  // requested window so a future transition does not cause an unbounded loop.
  let oldTs = transition;
  if (oldTs > endMs) oldTs -= Math.ceil((oldTs - endMs) / oldInterval) * oldInterval;
  for (; oldTs > startMs; oldTs -= oldInterval) {
    if (oldTs <= endMs) expected.add(oldTs);
    if (expected.size > 100000) throw new ExchangeError("funding schedule exceeds validation limit");
  }
  // New cadence begins one complete interval after the boundary.
  const firstNewIndex = Math.max(1, Math.floor((startMs - transition) / newInterval) + 1);
  for (let ts = transition + firstNewIndex * newInterval; ts <= endMs; ts += newInterval) {
    if (ts > startMs) expected.add(ts);
    if (expected.size > 100000) throw new ExchangeError("funding schedule exceeds validation limit");
  }

  const actual = new Set();
  let previous = -Infinity;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 2) throw new ExchangeError("invalid normalized funding row");
    const ts = Number(row[0]), rate = Number(row[1]);
    if (!Number.isSafeInteger(ts) || !Number.isFinite(rate) || ts <= previous) {
      throw new ExchangeError("unordered or invalid normalized funding rows");
    }
    previous = ts;
    if (ts <= startMs || ts > endMs) continue;
    if (!expected.has(ts)) throw new ExchangeError(`unexpected funding settlement timestamp ${ts}`);
    actual.add(ts);
  }

  for (const ts of expected) {
    if (!actual.has(ts)) throw new ExchangeError(`missing funding settlement at ${ts}`);
  }
  return {
    funding_rows: actual.size,
    expected_rows: expected.size,
    current_interval_ms: oldInterval,
    configured_interval_ms: newInterval,
    effective_cycle_start_ms: transition,
    first_settlement_ts: expected.size ? Math.min(...expected) : null,
    last_settlement_ts: expected.size ? Math.max(...expected) : null,
  };
}

export class KuCoin {
  constructor(fetchImpl = null, base = BASE_URL) {
    this.fetch = fetchImpl || ((u, o) => fetch(u, o));
    this.base = base;
    this.calls = 0;
    this.lastError = null;
    this.requestTail = Promise.resolve();
    this.lastRequestAt = 0;
    // Futures Kline requests have a public-pool weight of 3. Serialize requests
    // with a conservative 300ms minimum start interval, including concurrent callers.
    this.requestIntervalMs = 300;
  }
  async request(url) {
    const previous = this.requestTail;
    let release;
    this.requestTail = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      const wait = Math.max(0, this.lastRequestAt + this.requestIntervalMs - Date.now());
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastRequestAt = Date.now();
      return await this.fetch(url, { signal: AbortSignal.timeout(12000) });
    } finally {
      release();
    }
  }
  /** GET with retry. 429/5xx honour KuCoin's gw-ratelimit-reset / Retry-After hints (Cloudflare egress IPs are shared). */
  async get(path, params = {}, retries = 3) {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    const url = this.base + path + (qs ? "?" + qs : "");
    const delays = [1000, 2000, 4000, 6000];
    let err;
    for (let a = 0; a <= retries; a++) {
      this.calls++;
      let wait = delays[Math.min(a, delays.length - 1)];
      try {
        const r = await this.request(url);
        if (r.status === 429 || r.status >= 500) {
          const reset = Number(r.headers.get("gw-ratelimit-reset")), ra = Number(r.headers.get("retry-after"));
          const hint = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Number.isFinite(reset) && reset > 0 ? reset + 250 : 0;
          wait = Math.min(15000, Math.max(wait, hint));
          this.rateLimited = (this.rateLimited || 0) + (r.status === 429 ? 1 : 0);
          throw new ExchangeError(`HTTP ${r.status}`);
        }
        if (r.status !== 200) throw new ExchangeError(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
        const body = await r.json();
        if (String(body.code) !== "200000") { const e = new ExchangeError(`KuCoin error ${body.code}: ${body.msg}`); e.fatal = true; throw e; }
        this.lastError = null;
        return body.data;
      } catch (e) {
        err = e;
        if (e.fatal || a >= retries) break;
        await new Promise((res) => setTimeout(res, wait));
      }
    }
    this.lastError = String(err && err.message || err);
    throw new ExchangeError(`GET ${path} failed: ${this.lastError}`);
  }
  serverTime() { return this.get("/api/v1/timestamp"); }
  activeContracts() { return this.get("/api/v1/contracts/active"); }
  contract(symbol) { return this.get(`/api/v1/contracts/${encodeURIComponent(symbol)}`); }
  fundingCurrent(symbol) { return this.get(`/api/v1/funding-rate/${encodeURIComponent(symbol)}/current`); }
  async fundingHistory(symbol, startMs, endMs) {
    const out = new Map();
    const step = 30 * 86400000;
    for (let t = startMs; t < endMs; t += step) {
      const to = Math.min(t + step, endMs);
      const rows = await this.get("/api/v1/contract/funding-rates", { symbol, from: t, to });
      for (const [ts, rate] of normalizeFundingHistory(rows, t, to)) {
        if (out.has(ts) && out.get(ts) !== rate) throw new ExchangeError(`conflicting funding rates at ${ts}`);
        out.set(ts, rate);
      }
    }
    return [...out.entries()].sort((a, b) => a[0] - b[0]);
  }
  ticker(symbol) { return this.get("/api/v1/ticker", { symbol }, 2); }
  markPrice(symbol) { return this.get(`/api/v1/mark-price/${encodeURIComponent(symbol)}/current`, {}, 1); }
  async recentTrades(symbol) { return (await this.get("/api/v1/trade/history", { symbol })) || []; }
  /** Bounded, resumable Kline download. Returns the exact next cursor so sparse pages never restart. */
  async klinesChunk(symbol, tf, startMs, endMs, { closedOnly = true, nowMs = Date.now(), maxPages = 10 } = {}) {
    const gran = TIMEFRAMES[tf], step = tfMs(tf);
    if (!Number.isInteger(maxPages) || maxPages < 1) throw new Error("maxPages must be a positive integer");
    const out = new Map();
    let t = startMs, guard = 0;
    while (t <= endMs && guard < maxPages) {
      guard++;
      const e = Math.min(t + step * KLINE_PAGE, endMs);
      const rows = (await this.get("/api/v1/kline/query", { symbol, granularity: gran, from: t, to: e })) || [];
      let last = null;
      for (const row of rows) {
        const c = parseKline(row);
        if (c && c.ts >= startMs && c.ts <= endMs) out.set(c.ts, c);
        const ts = Number(row[0]);
        if (Number.isFinite(ts) && (last === null || ts > last)) last = ts;
      }
      t = last !== null && last >= t ? last + step : e + step;
    }
    let candles = [...out.keys()].sort((a, b) => a - b).map((k) => out.get(k));
    if (closedOnly) candles = candles.filter((c) => c.ts + step <= nowMs);
    return { candles, nextStart: t, pages: guard, done: t > endMs };
  }
  async klines(symbol, tf, startMs, endMs, { closedOnly = true, nowMs = Date.now(), maxPages = 50 } = {}) {
    const gran = TIMEFRAMES[tf], step = tfMs(tf);
    const out = new Map();
    let t = startMs, guard = 0;
    while (t <= endMs && guard < maxPages) {
      guard++;
      const e = Math.min(t + step * KLINE_PAGE, endMs);
      const rows = (await this.get("/api/v1/kline/query", { symbol, granularity: gran, from: t, to: e })) || [];
      let last = null;
      for (const row of rows) {
        const c = parseKline(row);
        if (c && c.ts >= startMs && c.ts <= endMs) out.set(c.ts, c);
        const ts = Number(row[0]);
        if (Number.isFinite(ts) && (last === null || ts > last)) last = ts;
      }
      t = last !== null && last >= t ? last + step : e + step;
    }
    let cs = [...out.keys()].sort((a, b) => a - b).map((k) => out.get(k));
    if (closedOnly) cs = cs.filter((c) => c.ts + step <= nowMs);
    return cs;
  }
}

/**
 * Assert that every expected candle timestamp exists in an inclusive, aligned range.
 * Extra candles outside the requested range are ignored; missing, duplicate, or unordered
 * timestamps inside the range fail closed.
 */
export function assertCandleCoverage(candles, timeframe, expectedStart, expectedEnd) {
  const step = tfMs(timeframe);
  if (!Array.isArray(candles) || !Number.isSafeInteger(expectedStart) ||
      !Number.isSafeInteger(expectedEnd) || expectedStart % step !== 0 ||
      expectedEnd % step !== 0 || expectedEnd < expectedStart) {
    throw new ExchangeError("invalid expected candle coverage range");
  }
  const expectedCount = Math.floor((expectedEnd - expectedStart) / step) + 1;
  const relevant = candles.filter((c) => Number.isSafeInteger(c?.ts) &&
    c.ts >= expectedStart && c.ts <= expectedEnd);
  if (relevant.length !== expectedCount) {
    throw new ExchangeError(`incomplete ${timeframe} candle coverage: ${relevant.length}/${expectedCount}`);
  }
  for (let i = 0; i < expectedCount; i++) {
    const expectedTs = expectedStart + i * step;
    if (relevant[i].ts !== expectedTs) {
      throw new ExchangeError(`missing, duplicate, or unordered ${timeframe} candle at ${expectedTs}`);
    }
  }
  return { candles: expectedCount, first_ts: expectedStart, last_ts: expectedEnd };
}

/** Gaps between consecutive candles (missing bars) - reported, never filled with fake data. */
export function findGaps(cs, tf) {
  const step = tfMs(tf), gaps = [];
  for (let i = 1; i < cs.length; i++) if (cs[i].ts - cs[i - 1].ts !== step) gaps.push([cs[i - 1].ts, cs[i].ts]);
  return gaps;
}
