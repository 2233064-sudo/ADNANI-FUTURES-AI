import { readFileSync, writeFileSync } from "node:fs";

const input = process.argv[2] || "artifacts/paired-pattern-ab.json";
const output = process.argv[3] || "artifacts/pattern-diagnostics.json";
const report = JSON.parse(readFileSync(input, "utf8"));

function finite(value) { return value === null || value === undefined || value === "" ? null : (Number.isFinite(Number(value)) ? Number(value) : null); }
function quantile(values, q) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  return xs[Math.min(xs.length - 1, Math.floor((xs.length - 1) * q))];
}
function summarize(rows) {
  const rs = rows.map((t) => finite(t.result_r)).filter((x) => x !== null);
  const wins = rs.filter((x) => x > 0), losses = rs.filter((x) => x < 0);
  const grossWin = wins.reduce((a, b) => a + b, 0);
  const grossLoss = -losses.reduce((a, b) => a + b, 0);
  return {
    trades: rs.length,
    wins: wins.length,
    losses: losses.length,
    win_rate: rs.length ? wins.length / rs.length : null,
    profit_factor: grossLoss ? grossWin / grossLoss : grossWin ? null : 0,
    net_r: rs.reduce((a, b) => a + b, 0),
    expectancy_r: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
    median_r: quantile(rs, 0.5),
  };
}
function group(rows, keyFn) {
  const map = new Map();
  for (const row of rows) {
    const key = String(keyFn(row) ?? "UNKNOWN");
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return Object.fromEntries([...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, values]) => [key, summarize(values)]));
}
function bucket(value, edges) {
  const n = finite(value);
  if (n === null) return "NO_DATA";
  for (const edge of edges) if (n < edge) return `<${edge}`;
  return `>=${edges.at(-1)}`;
}

const symbols = Object.entries(report.by_symbol || {});
const trades = symbols.flatMap(([symbol, modes]) =>
  (modes.robust_quantile?.trades || []).map((trade) => ({ symbol, ...trade }))
);
if (!trades.length) throw new Error("No robust_quantile trades found in report.by_symbol");

const dimensions = {
  direction: group(trades, (t) => t.direction),
  original_direction: group(trades, (t) => t.original_direction),
  setup: group(trades, (t) => t.setup),
  setup_reference: group(trades, (t) => (typeof t.setup_reference === "string" ? t.setup_reference : t.setup_reference?.type)),
  higher_timeframe_regime: group(trades, (t) => t.higher_timeframe_regime?.regime || t.higher_timeframe_regime),
  fold: group(trades, (t) => t.fold),
  exit_status: group(trades, (t) => t.status),
  symbol: group(trades, (t) => t.symbol),
  direction_by_fold: group(trades, (t) => `${t.direction}|fold_${t.fold}`),
  reference_by_direction: group(trades, (t) => `${t.direction}|${typeof t.setup_reference === "string" ? t.setup_reference : (t.setup_reference?.type || "UNKNOWN")}`),
  setup_by_direction: group(trades, (t) => `${t.direction}|setup_${t.setup || "UNKNOWN"}`),
  entry_drift_atr: group(trades, (t) => bucket(t.entry_drift_atr, [0.25, 0.5, 1, 1.5, 2])),
  score: group(trades, (t) => bucket(t.score, [40, 50, 60, 70, 80])),
  net_rr: group(trades, (t) => bucket(t.net_rr, [1, 1.5, 2, 3, 4])),
  similarity: group(trades, (t) => bucket(t.similarity, [0.4, 0.5, 0.6, 0.7, 0.8])),
  dominance: group(trades, (t) => bucket(t.dominance, [0.4, 0.5, 0.6, 0.7, 0.8])),
  momentum3_atr: group(trades, (t) => bucket(t.quality_features?.momentum3Atr, [-1, -0.5, 0, 0.5, 1])),
  extension_atr: group(trades, (t) => bucket(t.quality_features?.extensionAtr, [0.5, 1, 1.5, 2, 3])),
};

const data = {
  title: "ADNANI pattern trade diagnostics",
  generated_at: new Date().toISOString(),
  source_created_at: report.created_at || null,
  source_dataset_coverage: report.verdict?.dataset_coverage || null,
  source_methodology: report.methodology || null,
  warnings: [
    "Descriptive diagnostics only. These groups are not causal evidence and must not be used to tune against the prior holdout.",
    "Small groups are reported but should not be interpreted; require at least 15 trades for exploratory slices and a new untouched time window for confirmation.",
    "The universe is a current active-contract snapshot and may contain survivorship bias.",
  ],
  overall: summarize(trades),
  trade_count: trades.length,
  symbols_with_trades: new Set(trades.map((t) => t.symbol)).size,
  dimensions,
};
writeFileSync(output, JSON.stringify(data, null, 2));
process.stdout.write(JSON.stringify({ output, trade_count: data.trade_count, overall: data.overall, dimensions: Object.keys(dimensions) }, null, 2) + "\n");
