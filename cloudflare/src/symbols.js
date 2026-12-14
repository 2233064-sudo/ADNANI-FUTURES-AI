// KuCoin USDT-M contract codes <-> human coin names (KuCoin calls Bitcoin "XBT").
const TO_HUMAN = { XBT: "BTC" }, TO_KUCOIN = { BTC: "XBT" };
/** "XBTUSDTM" -> "BTC-USDT" (display only; the KuCoin code stays the internal id). */
export function displaySymbol(sym) {
  const m = /^([A-Z0-9]+?)USDTM$/.exec(String(sym || "").toUpperCase());
  if (!m) return String(sym || "");
  return `${TO_HUMAN[m[1]] || m[1]}-USDT`;
}
export const coinName = (sym) => displaySymbol(sym).replace(/-USDT$/, "");
/** Accepts "BTC", "btc-usdt", "BTC/USDT", "BTCUSDT", "XBTUSDTM" -> "XBTUSDTM". */
export function parseSymbolInput(x) {
  let t = String(x || "").trim().toUpperCase().replace(/[\s/_-]/g, "");
  if (/USDTM$/.test(t)) return t;
  t = t.replace(/USDT$/, "");
  return `${TO_KUCOIN[t] || t}USDTM`;
}
