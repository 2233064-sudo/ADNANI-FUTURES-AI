import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildOosUpload } from "../../scripts/build_oos_upload.mjs";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";

const report = JSON.parse(readFileSync(new URL("./fixtures/compete_XBTUSDTM_1h_365d.json", import.meta.url)));

test("OOS uploader uses the same server validator and does not promote weak baseline evidence", () => {
  const built = buildOosUpload(report);
  assert.equal(built.rows.length, Object.keys(report.engines).length);
  assert.equal(built.rows.find((r) => r.engine === "baseline").status, "REJECTED");
  assert.match(built.sql, /INSERT INTO af_engine_reports/);
  assert.match(built.sql, /WHERE NOT EXISTS/);
  assert.equal(built.sha.length, 64);
  assert.match(built.summary, /XBTUSDTM/);
});

test("OOS upload SQL executes against D1 schema and is idempotent", { skip: !sqliteAvailable && "node:sqlite unavailable" }, () => {
  const built = buildOosUpload(report);
  const db = makeD1();
  db.raw.exec(built.sql);
  const first = db.raw.prepare("SELECT COUNT(*) AS n FROM af_engine_reports WHERE source_sha=?").get(built.sha).n;
  assert.equal(first, built.rows.length);
  db.raw.exec(built.sql);
  const second = db.raw.prepare("SELECT COUNT(*) AS n FROM af_engine_reports WHERE source_sha=?").get(built.sha).n;
  assert.equal(second, first, "replaying the same report must not create duplicate rows");
});

test("OOS uploader preserves bounded regime, direction and normalized reason attribution", () => {
  const enriched = structuredClone(report);
  enriched.engines.C_quant.by_direction = {
    LONG: { total_trades: 12, win_rate: 0.5, profit_factor: 1.2, expectancy_r: 0.1, net_r: 1.2 },
  };
  enriched.engines.C_quant.by_regime = {
    TRENDING: { total_trades: 15, win_rate: 0.53, profit_factor: 1.3, expectancy_r: 0.12, net_r: 1.8 },
  };
  enriched.engines.C_quant.by_reason_family = {
    momentum_continuation: { total_trades: 15, win_rate: 0.53, profit_factor: 1.3, expectancy_r: 0.12, net_r: 1.8 },
    mean_reversion: { total_trades: 4, win_rate: 0.25, profit_factor: 0.4, expectancy_r: -0.3, net_r: -1.2 },
  };
  enriched.engines.C_quant.oos.max_dd_r = 12.34;
  const row = buildOosUpload(enriched).rows.find((item) => item.engine === "C_quant");
  assert.equal(row.oos.max_dd_r, 12.34);
  assert.equal(row.oos.diagnostics.by_direction.LONG.trades, 12);
  assert.equal(row.oos.diagnostics.by_regime.TRENDING.expectancy_r, 0.12);
  assert.equal(row.oos.diagnostics.by_reason_family.momentum_continuation.trades, 15);
  assert.equal(row.oos.diagnostics.by_reason_family.mean_reversion.expectancy_r, -0.3);
});
