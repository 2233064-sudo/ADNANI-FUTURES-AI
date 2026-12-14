// Port of adnani/engine/context.py - lazily computed, memoized market context.
import * as ind from "./indicators.js";
import { analyze } from "./structure.js";
import { tfMs } from "./kucoin.js";
import { DataFetchError } from "./filters.js";

export class MarketContext {
  constructor({ symbol, timeframe, candles, htfCandles = {}, trades = null, oiSeries = null, fundingRate = null, dataErrors = {}, mode = "live" }) {
    Object.assign(this, { symbol, timeframe, candles, htfCandles, trades, oiSeries, fundingRate, dataErrors, mode });
    this._c = new Map();
  }
  memo(k, fn) { if (!this._c.has(k)) this._c.set(k, fn()); return this._c.get(k); }
  require(src) { if (src in this.dataErrors) throw new DataFetchError(`${src}: ${this.dataErrors[src]}`); }
  get last() { return this.candles[this.candles.length - 1]; }
  get barCloseMs() { return this.last.ts + tfMs(this.timeframe); }
  get closes() { return this.memo("closes", () => this.candles.map((c) => c.close)); }
  get highs() { return this.memo("highs", () => this.candles.map((c) => c.high)); }
  get lows() { return this.memo("lows", () => this.candles.map((c) => c.low)); }
  get volumes() { return this.memo("volumes", () => this.candles.map((c) => c.volume)); }
  atrSeries(p = 14) { return this.memo(`atr${p}`, () => ind.atr(this.highs, this.lows, this.closes, p)); }
  atr(p = 14) { return ind.last(this.atrSeries(p)); }
  ema(p) { return this.memo(`ema${p}`, () => ind.ema(this.closes, p)); }
  structure(l = 3, r = 3) { return this.memo(`s${l}_${r}`, () => analyze(this.candles, l, r)); }
}
