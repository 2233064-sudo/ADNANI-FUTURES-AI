import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseReport } from "../cloudflare/src/api_engines.js";

const sqlString = (value) => "'" + String(value ?? "").replaceAll("'", "''") + "'";

export function buildOosUpload(report) {
  const rows = parseReport(report); // same server-side validation/status derivation as the dashboard API
  const sha = createHash("sha256").update(JSON.stringify(report)).digest("hex");
  const values = rows.map((row) => "(" + [
    sqlString(row.engine), sqlString(row.symbol), sqlString(row.timeframe), String(row.days),
    sqlString(row.status), sqlString(JSON.stringify(row.oos)), sqlString(JSON.stringify(row.verdict)),
    sqlString(sha), sqlString("github-actions-research"),
  ].join(",") + ")");
  const sql = [
    "INSERT INTO af_engine_reports(engine,symbol,timeframe,days,status,oos,verdict,source_sha,uploaded_by)",
    "SELECT column1,column2,column3,column4,column5,column6,column7,column8,column9",
    "FROM (VALUES " + values.join(",") + ")",
    "WHERE NOT EXISTS (SELECT 1 FROM af_engine_reports WHERE source_sha=" + sqlString(sha) + ");",
  ].join("\n");
  const lines = [
    "# ADNANI FUTURES AI | OOS Research",
    "",
    `- Symbol: ${report.symbol}`,
    `- Timeframe: ${report.timeframe}`,
    `- History: ${report.days} days`,
    `- Candles: ${report.candles}`,
    `- Evaluated bars: ${report.bars_evaluated}`,
    `- Source SHA-256: ${sha}`,
    "",
    "| Engine | Status | OOS trades | PF | Expectancy (R) |",
    "|---|---:|---:|---:|---:|",
    ...rows.map((r) => `| ${r.engine} | ${r.status} | ${r.oos.trades ?? "-"} | ${r.oos.pf ?? "-"} | ${r.oos.expectancy_r ?? "-"} |`),
    "",
    "The report is research-only. The Worker independently checks pair-specific live shadow performance, OOS evidence, freshness, risk gates, owner pause, and unanimous model review before any research signal can be issued.",
  ];
  return { sql, sha, rows, summary: lines.join("\n") + "\n" };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [input, output = "artifacts/oos_report.sql"] = process.argv.slice(2);
  if (!input) throw new Error("usage: node scripts/build_oos_upload.mjs report.json [output.sql]");
  const report = JSON.parse(readFileSync(input, "utf8"));
  const built = buildOosUpload(report);
  writeFileSync(output, built.sql);
  writeFileSync(output.replace(/\.sql$/, ".md"), built.summary);
  console.log(JSON.stringify({ symbol: report.symbol, timeframe: report.timeframe, engines: built.rows.length, sha256: built.sha,
    statuses: Object.fromEntries(built.rows.map((r) => [r.engine, r.status])) }, null, 2));
}
