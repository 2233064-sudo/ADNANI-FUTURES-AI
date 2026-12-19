import { parseSymbolInput } from "./symbols.js";
// Port of adnani/settings_store.py GLOBAL_SCHEMA + validation (storage lives in store.js / D1).
import { coerce, REGISTRY } from "./filters.js";
import { TIMEFRAMES } from "./kucoin.js";

export const GLOBAL_SCHEMA = {
  symbols: { type: "list", default: ["XBTUSDTM", "ETHUSDTM", "SOLUSDTM", "XRPUSDTM", "BNBUSDTM", "ZECUSDTM", "HYPEUSDTM", "DOTUSDTM", "LINKUSDTM", "ADAUSDTM", "DOGEUSDTM", "SUIUSDTM", "LTCUSDTM", "AVAXUSDTM", "TRXUSDTM"], help: "KuCoin USDT-M symbols", group: "scanner" },
  timeframes: { type: "list", default: ["1h", "4h"], help: "Scan timeframes", group: "scanner" },
  paused: { type: "bool", default: false, help: "Pause market scanning", group: "scanner" },
  history_bars: { type: "int", default: 400, min: 150, max: 600, help: "Closed candles loaded per evaluation", group: "scanner" },
  min_score: { type: "float", default: 30.0, min: 0, max: 100, help: "Minimum setup score (0-100)", group: "strategy" },
  min_agree: { type: "int", default: 3, min: 1, max: 20, help: "Minimum filters voting with the direction", group: "strategy" },
  max_opposing: { type: "int", default: 3, min: 0, max: 20, help: "Max filters voting against", group: "strategy" },
  min_active_directional: { type: "int", default: 3, min: 1, max: 20, help: "Minimum directional filters with valid data", group: "strategy" },
  rr_tp1: { type: "float", default: 1.5, min: 0.5, max: 10, group: "strategy" },
  rr_tp2: { type: "float", default: 3.0, min: 0.5, max: 20, group: "strategy" },
  min_net_rr: { type: "float", default: 1.5, min: 0.3, max: 10, help: "Minimum blended RR (50% TP1 / 50% TP2) after costs", group: "strategy" },
  sl_lookback: { type: "int", default: 6, min: 2, max: 100, help: "Bars for structural stop", group: "strategy" },
  sl_buffer_atr: { type: "float", default: 0.2, min: 0, max: 3, group: "strategy" },
  sl_min_atr: { type: "float", default: 0.5, min: 0.1, max: 5, group: "strategy" },
  sl_max_atr: { type: "float", default: 4.0, min: 0.5, max: 10, group: "strategy" },
  signal_expiry_bars: { type: "int", default: 24, min: 1, max: 500, help: "Legacy compatibility only; open signals now remain active until TP or SL", group: "strategy" },
  cooldown_bars: { type: "int", default: 3, min: 0, max: 100, help: "Bars to wait after a signal", group: "strategy" },
  account_equity: { type: "float", default: 10000.0, min: 10, max: 1e9, help: "Hypothetical equity (USDT)", group: "risk" },
  risk_pct: { type: "float", default: 1.0, min: 0.01, max: 1.0, help: "Risk per trade %, hard cap 1%", group: "risk" },
  max_daily_loss_r: { type: "float", default: 3.0, min: 0.5, max: 20, help: "Stop issuing signals after -N R today", group: "risk" },
  max_concurrent: { type: "int", default: 3, min: 1, max: 50, group: "risk" },
  max_same_direction: { type: "int", default: 1, min: 0, max: 50, help: "Max concurrent signals in one direction; crypto pairs are highly correlated (0 disables)", group: "risk" },
  max_consecutive_losses: { type: "int", default: 3, min: 0, max: 20, help: "Pause after N consecutive losing signals (0 disables)", group: "risk" },
  loss_streak_cooldown_hours: { type: "float", default: 12.0, min: 0, max: 168, help: "Cooldown after a losing streak (hours)", group: "risk" },
  max_drawdown_r: { type: "float", default: 10.0, min: 1, max: 100, help: "Pause new signals beyond this drawdown (R)", group: "risk" },
  taker_fee: { type: "float", default: 0.0006, min: 0, max: 0.01, help: "Fraction per side (KuCoin taker 0.06%)", group: "risk" },
  slippage_bps: { type: "float", default: 3.0, min: 0, max: 100, help: "Slippage per side in basis points", group: "risk" },
  max_leverage: { type: "float", default: 10.0, min: 1, max: 125, help: "Cap notional at equity*leverage", group: "risk" },
  // Worker-only maintenance settings (not engine inputs, so they do not affect Python/JS parity)
  log_retention_days: { type: "int", default: 30, min: 7, max: 3650, help: "Delete system logs older than N days (cleanup)", group: "maintenance" },
  scan_log_retention_days: { type: "int", default: 60, min: 7, max: 3650, help: "Delete scan decisions older than N days (cleanup; the newest 500 are always kept)", group: "maintenance" },
  auto_cleanup: { type: "bool", default: false, help: "Run the selected cleanup actions automatically once a day at 03:00 UTC", group: "maintenance" },
  auto_cleanup_actions: { type: "list", default: ["archive_expired", "purge_cache"], help: "Actions for automatic cleanup (adding purge_logs is an explicit, audited opt-in to permanent log deletion)", group: "maintenance" },
  max_signal_delay_min: { type: "int", default: 15, min: 5, max: 60, help: "Reject a signal evaluated more than N minutes after its candle closed (stale data guard)", group: "data" },
  shadow_engines: { type: "list", default: ["baseline", "A_math", "B_smc", "C_quant", "D_orderflow", "E_mtf", "center"], help: "Engines evaluated in shadow mode on every closed candle (hypothetical only, never issued)", group: "engines" },
  notify_subscribers: { type: "bool", default: true, help: "Also deliver signals to subscribers whose plan includes 'signals'", group: "telegram" },
};
// Free plan: 4 pairs per cron minute (CPU + 50 subrequests) -> 30 pairs are evaluated within ~8 min of a close.
export const MAX_SYMBOLS = 15, MAX_PAIRS = 30;

export function validateSetting(key, value, current = null) {
  if (!(key in GLOBAL_SCHEMA)) throw new Error(`unknown setting '${key}'`);
  let v = coerce(GLOBAL_SCHEMA[key], value, key);
  if (key === "symbols") {
    v = [...new Set(v.map((x) => parseSymbolInput(x)))];
    for (const x of v) if (!/^[A-Z0-9]{2,26}USDTM$/.test(x)) throw new Error(`invalid USDT-M symbol: ${x}`);
    if (!v.length) throw new Error("at least one symbol is required");
    if (v.length > MAX_SYMBOLS) throw new Error(`at most ${MAX_SYMBOLS} symbols (Cloudflare Free plan limits)`);
  }
  if (key === "timeframes") {
    v = [...new Set(v)];
    for (const x of v) if (!(x in TIMEFRAMES) || ["1m", "1w"].includes(x)) throw new Error(`invalid timeframe ${x}; allowed: 5m, 15m, 30m, 1h, 2h, 4h, 8h, 12h, 1d`);
    if (!v.length) throw new Error("at least one timeframe is required");
  }
  if (key === "auto_cleanup_actions") {
    const allowed = ["archive_expired", "archive_cancelled", "archive_invalidated", "invalidate_duplicates", "invalidate_stale", "archive_closed", "purge_cache", "purge_logs"];
    v = [...new Set(v)];
    for (const x of v) if (!allowed.includes(x)) throw new Error(`invalid cleanup action ${x}; allowed: ${allowed.join(", ")}`);
  }
  if (key === "shadow_engines") {
    const allowed = ["baseline", "A_math", "B_smc", "C_quant", "D_orderflow", "E_mtf", "center"];
    v = [...new Set(v)];
    for (const x of v) if (!allowed.includes(x)) throw new Error(`invalid engine ${x}; allowed: ${allowed.join(", ")}`);
  }
  if (current) {
    const syms = key === "symbols" ? v : current.symbols, tfs = key === "timeframes" ? v : current.timeframes;
    if (syms.length * tfs.length > MAX_PAIRS) throw new Error(`symbols x timeframes must be <= ${MAX_PAIRS}`);
  }
  return v;
}
export const defaultSettings = () => Object.fromEntries(Object.entries(GLOBAL_SCHEMA).map(([k, s]) => [k, structuredClone(s.default)]));
export { REGISTRY };
