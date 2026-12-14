// Port of adnani/analysis/structure.py – confirmed swings only (no look-ahead).
export function findSwings(c, left = 3, right = 3) {
  const sw = [];
  const n = c.length;
  for (let i = left; i < n - right; i++) {
    const h = c[i].high, l = c[i].low;
    let mx = -Infinity, mn = Infinity;
    for (let j = i - left; j <= i + right; j++) { if (c[j].high > mx) mx = c[j].high; if (c[j].low < mn) mn = c[j].low; }
    let hOk = h === mx, lOk = l === mn;
    for (let j = i + 1; j <= i + right; j++) { if (!(c[j].high < h)) hOk = false; if (!(c[j].low > l)) lOk = false; }
    if (hOk) sw.push({ idx: i, price: h, kind: "H", label: "" });
    if (lOk) sw.push({ idx: i, price: l, kind: "L", label: "" });
  }
  sw.sort((a, b) => a.idx - b.idx || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  let lastH = null, lastL = null;
  for (const s of sw) {
    if (s.kind === "H") { s.label = lastH === null ? "" : s.price > lastH ? "HH" : "LH"; lastH = s.price; }
    else { s.label = lastL === null ? "" : s.price > lastL ? "HL" : "LL"; lastL = s.price; }
  }
  return sw;
}

export function analyze(c, left = 3, right = 3, sweepLookback = 3) {
  const st = { swings: [], events: [], trend: "range", lastEvent: null, sweep: null };
  if (c.length < left + right + 5) return st;
  st.swings = findSwings(c, left, right);
  let trend = "range";
  const byConfirm = new Map();
  for (const s of st.swings) { const k = s.idx + right; if (!byConfirm.has(k)) byConfirm.set(k, []); byConfirm.get(k).push(s); }
  let refH = null, refL = null;
  for (let i = 0; i < c.length; i++) {
    for (const s of byConfirm.get(i) || []) { if (s.kind === "H") refH = s; else refL = s; }
    if (refH !== null && c[i].close > refH.price) {
      const kind = trend === "bull" ? "BOS" : trend === "bear" ? "CHOCH" : "BOS";
      st.events.push({ idx: i, kind, direction: "bull", level: refH.price });
      trend = "bull"; refH = null;
    } else if (refL !== null && c[i].close < refL.price) {
      const kind = trend === "bear" ? "BOS" : trend === "bull" ? "CHOCH" : "BOS";
      st.events.push({ idx: i, kind, direction: "bear", level: refL.price });
      trend = "bear"; refL = null;
    }
  }
  st.trend = trend;
  st.lastEvent = st.events.length ? st.events[st.events.length - 1] : null;
  st.sweep = detectSweep(c, st.swings, right, sweepLookback);
  return st;
}

export function detectSweep(c, swings, right, lookback = 3) {
  const n = c.length;
  for (let i = n - 1; i > Math.max(n - 1 - lookback, 0) - 1; i--) {
    const k = c[i];
    const prior = swings.filter((s) => s.idx + right < i);
    const highs = prior.filter((s) => s.kind === "H").slice(-5);
    const lows = prior.filter((s) => s.kind === "L").slice(-5);
    for (const s of highs.slice().reverse()) if (k.high > s.price && k.close < s.price) return { idx: i, side: "buy_side", direction: "bear", level: s.price };
    for (const s of lows.slice().reverse()) if (k.low < s.price && k.close > s.price) return { idx: i, side: "sell_side", direction: "bull", level: s.price };
  }
  return null;
}
