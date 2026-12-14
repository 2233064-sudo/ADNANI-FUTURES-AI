// Port of adnani/analysis/price_action.py
export const body = (c) => Math.abs(c.close - c.open);
export const rng = (c) => c.high - c.low;

export function strongCandle(c, atrValue, bodyRatio = 0.6, rangeAtr = 1.2) {
  const r = rng(c);
  if (r <= 0 || atrValue <= 0) return null;
  if (body(c) / r >= bodyRatio && r >= rangeAtr * atrValue) return c.close > c.open ? "bull" : "bear";
  return null;
}

export function reversalPattern(prev, c) {
  const r = rng(c);
  if (r <= 0) return null;
  if (prev.close < prev.open && c.close > c.open && c.close >= prev.open && c.open <= prev.close && body(c) > body(prev)) return ["bull", "bullish_engulfing"];
  if (prev.close > prev.open && c.close < c.open && c.close <= prev.open && c.open >= prev.close && body(c) > body(prev)) return ["bear", "bearish_engulfing"];
  const lower = Math.min(c.open, c.close) - c.low, upper = c.high - Math.max(c.open, c.close);
  if (lower >= 2 * body(c) && lower >= 0.6 * r && upper <= 0.25 * r) return ["bull", "bullish_pin_bar"];
  if (upper >= 2 * body(c) && upper >= 0.6 * r && lower <= 0.25 * r) return ["bear", "bearish_pin_bar"];
  return null;
}

export function srLevels(swings, tol, minTouches = 2) {
  const pts = swings.map((s) => s.price).sort((a, b) => a - b);
  const clusters = [];
  for (const p of pts) {
    const lastC = clusters[clusters.length - 1];
    if (lastC && p - lastC[lastC.length - 1] <= tol) lastC.push(p);
    else clusters.push([p]);
  }
  return clusters.filter((c) => c.length >= minTouches).map((c) => ({ level: c.reduce((a, b) => a + b, 0) / c.length, touches: c.length }));
}

export function levelInteraction(candles, levels, tol) {
  if (candles.length < 2 || !levels.length) return null;
  const prev = candles[candles.length - 2], c = candles[candles.length - 1];
  let best = null;
  for (const lv of levels) {
    const L = lv.level;
    let info = null;
    if (prev.close <= L && L < c.close) info = ["bull", "breakout"];
    else if (prev.close >= L && L > c.close) info = ["bear", "breakdown"];
    else if (c.high > L && c.close < L && prev.close < L) info = ["bear", "false_breakout_up"];
    else if (c.low < L && c.close > L && prev.close > L) info = ["bull", "false_breakdown"];
    else if (Math.abs(c.low - L) <= tol && c.close > c.open && c.close > L) info = ["bull", "support_reaction"];
    else if (Math.abs(c.high - L) <= tol && c.close < c.open && c.close < L) info = ["bear", "resistance_reaction"];
    if (info) {
      const d = Math.abs(c.close - L);
      if (best === null || d < best.distance) best = { direction: info[0], type: info[1], level: L, touches: lv.touches, distance: d };
    }
  }
  return best;
}
