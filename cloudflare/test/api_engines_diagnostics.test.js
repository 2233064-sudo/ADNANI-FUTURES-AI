import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";
import { liveStats } from "../src/api_engines.js";

test("live engine statistics separate trade causes from rejected setup causes", { skip: !sqliteAvailable && "node:sqlite unavailable" }, async () => {
  const db = makeD1();
  const insert = db.prepare(`INSERT INTO af_engine_shadow
    (engine,symbol,timeframe,bar_time,decision,score,regime,reason,status,result_r,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  await insert.bind("C_quant","XBTUSDTM","1h",1000,"LONG",70,"TRENDING","momentum er 0.38","SL",-1,"2026-12-30T00:00:00.000Z").run();
  await insert.bind("C_quant","XBTUSDTM","1h",2000,"LONG",70,"TRENDING","momentum er 0.47","TP1_TP2",2,"2026-12-30T01:00:00.000Z").run();
  await insert.bind("C_quant","XBTUSDTM","1h",3000,"NO_TRADE",0,"RANGING","no statistical setup","NONE",null,"2026-12-30T02:00:00.000Z").run();
  const stats = await liveStats(db, 90);
  const c = stats.engines.C_quant;
  assert.equal(c.by_trade_reason_family.momentum_continuation.trades, 2);
  assert.equal(c.by_rejection_reason_family.quant_setup_not_found.evaluations, 1);
  assert.equal(c.by_trade_reason_family.momentum_continuation.expectancy_r, 0.5);
});
