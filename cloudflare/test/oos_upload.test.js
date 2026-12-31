import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildOosUpload } from "../../scripts/build_oos_upload.mjs";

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
