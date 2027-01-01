import test from "node:test";
import assert from "node:assert/strict";
import { makeD1, sqliteAvailable } from "./helpers/d1.js";

const skip = !sqliteAvailable && "node:sqlite unavailable";

test("recent Council error-count query uses the composite af_logs index", { skip }, () => {
  const db = makeD1();
  try {
    const indexes = db.raw.prepare("PRAGMA index_list(af_logs)").all();
    assert.ok(indexes.some((row) => row.name === "idx_af_logs_level_created_at"));
    const plan = db.raw.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM af_logs WHERE level=? AND created_at>=?")
      .all("ERROR", "2026-12-31T00:00:00.000Z");
    assert.match(plan.map((row) => row.detail).join(" "), /idx_af_logs_level_created_at/);
  } finally { db.raw.close(); }
});

test("latest MTF scan lookup is constrained by timeframe and symbol index", { skip }, () => {
  const db = makeD1();
  try {
    const indexes = db.raw.prepare("PRAGMA index_list(af_scan_log)").all();
    assert.ok(indexes.some((row) => row.name === "idx_af_scan_log_timeframe_symbol_id"));
    const plan = db.raw.prepare("EXPLAIN QUERY PLAN SELECT symbol,details,created_at FROM af_scan_log WHERE timeframe=? AND id IN (SELECT MAX(id) FROM af_scan_log WHERE timeframe=? AND json_valid(details) AND json_extract(details,'$.source')='mtf' AND json_extract(details,'$.profile')=? GROUP BY symbol)")
      .all("5m", "5m", "scalp5");
    assert.match(plan.map((row) => row.detail).join(" "), /idx_af_scan_log_timeframe_symbol_id/);
  } finally { db.raw.close(); }
});
