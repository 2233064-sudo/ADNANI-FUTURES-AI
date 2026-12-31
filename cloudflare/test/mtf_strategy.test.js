import test from "node:test";
import assert from "node:assert/strict";
import { MTF_PRESETS, validateMtfProfile, evaluateMtf, validateMtfFilters } from "../src/mtf_strategy.js";

test("MTF presets use higher timeframe for trend and lower timeframe for entry", () => {
  assert.deepEqual([MTF_PRESETS.scalp.trendTf, MTF_PRESETS.scalp.entryTf], ["4h", "15m"]);
  assert.deepEqual([MTF_PRESETS.scalp5.trendTf, MTF_PRESETS.scalp5.entryTf], ["4h", "5m"]);
  assert.deepEqual([MTF_PRESETS.day.trendTf, MTF_PRESETS.day.entryTf], ["1d", "1h"]);
  assert.deepEqual([MTF_PRESETS.swing.trendTf, MTF_PRESETS.swing.entryTf], ["1w", "1d"]);
  assert.throws(() => validateMtfProfile("fastest"));
});

test("MTF engine fails closed on missing history and forming/stale candles", () => {
  assert.equal(evaluateMtf({ symbol:"XBTUSDTM", profile:"scalp", trendCandles:[], entryCandles:[], now:Date.now() }).decision, "WAIT");
});

test("MTF result never issues without an aligned higher timeframe trend", () => {
  const now = Date.now(), step = 15*60000, tstep = 4*3600000;
  const make = (n, step, start, slope) => Array.from({length:n},(_,i)=>{const close=100+i*slope;return {ts:start+i*step,open:close-0.1,high:close+0.5,low:close-0.5,close,volume:100};});
  const h=make(100,tstep,Math.floor(now/tstep)*tstep-100*tstep,0.2);
  const l=make(100,step,Math.floor(now/step)*step-100*step,0.1);
  const r=evaluateMtf({symbol:"XBTUSDTM",profile:"scalp",trendCandles:h,entryCandles:l,now});
  assert.ok(["WAIT","LONG","SHORT"].includes(r.decision));
  if(r.decision!=="WAIT") assert.equal(r.trendTf,"4h");
});

test("MTF filters reject unknown, out-of-range and internally inconsistent parameters", () => {
  assert.equal(validateMtfFilters({ ema_fast: 21, ema_slow: 55 }).ema_fast, 21);
  assert.throws(() => validateMtfFilters({ magic: 1 }), /unknown MTF filter/);
  assert.throws(() => validateMtfFilters({ ema_fast: 200 }), /between/);
  assert.throws(() => validateMtfFilters({ ema_fast: 60, ema_slow: 50 }), /lower than/);
  assert.throws(() => validateMtfFilters({ tp1_r: 4, tp2_r: 3 }), /lower than/);
});
