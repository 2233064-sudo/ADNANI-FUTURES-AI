// Port of adnani/analysis/smc.py
export function fairValueGaps(c, minSizeAtr = 0, atrValue = null, lookback = 60) {
  const zones = [];
  const n = c.length;
  for (let i = Math.max(2, n - lookback); i < n; i++) {
    const a = c[i - 2], k = c[i];
    let z;
    if (k.low > a.high) z = { kind: "FVG", direction: "bull", top: k.low, bottom: a.high, idx: i, mitigated: false };
    else if (k.high < a.low) z = { kind: "FVG", direction: "bear", top: a.low, bottom: k.high, idx: i, mitigated: false };
    else continue;
    if (atrValue && z.top - z.bottom < minSizeAtr * atrValue) continue;
    for (let j = i + 1; j < n; j++) {
      const L = c[j];
      if ((z.direction === "bull" && L.low <= z.bottom) || (z.direction === "bear" && L.high >= z.top)) { z.mitigated = true; break; }
    }
    zones.push(z);
  }
  return zones;
}

export function orderBlocks(c, st, lookbackBars = 10) {
  const zones = [];
  for (const ev of st.events.slice(-8)) {
    const start = Math.max(0, ev.idx - lookbackBars);
    let ob = null;
    for (let j = ev.idx - 1; j > start - 1; j--) {
      const cj = c[j];
      if (ev.direction === "bull" && cj.close < cj.open) { ob = { kind: "OB", direction: "bull", top: cj.high, bottom: cj.low, idx: j, mitigated: false }; break; }
      if (ev.direction === "bear" && cj.close > cj.open) { ob = { kind: "OB", direction: "bear", top: cj.high, bottom: cj.low, idx: j, mitigated: false }; break; }
    }
    if (ob === null) continue;
    for (let j = ev.idx + 1; j < c.length; j++) {
      const L = c[j];
      if ((ob.direction === "bull" && L.close < ob.bottom) || (ob.direction === "bear" && L.close > ob.top)) { ob.mitigated = true; break; }
    }
    zones.push(ob);
  }
  return zones;
}

export const touching = (z, k) => k.low <= z.top && k.high >= z.bottom;

export function premiumDiscount(st, price) {
  const hs = st.swings.filter((s) => s.kind === "H"), ls = st.swings.filter((s) => s.kind === "L");
  if (!hs.length || !ls.length) return null;
  const hi = hs[hs.length - 1].price, lo = ls[ls.length - 1].price;
  if (hi <= lo) return null;
  const pos = (price - lo) / (hi - lo);
  return { range_high: hi, range_low: lo, position: pos, zone: pos > 0.5 ? "premium" : "discount" };
}

export function liquidityPools(swings, tol) {
  const pools = [];
  for (const kind of ["H", "L"]) {
    const pts = swings.filter((s) => s.kind === kind).slice(-12);
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++)
        if (Math.abs(pts[i].price - pts[j].price) <= tol)
          pools.push({ side: kind === "H" ? "buy_side" : "sell_side", level: (pts[i].price + pts[j].price) / 2, idx: pts[j].idx });
  }
  return pools;
}

export function inducement(st) {
  const ev = st.lastEvent;
  if (!ev) return null;
  const want = ev.direction === "bull" ? "L" : "H";
  for (const s of st.swings) if (s.idx > ev.idx && s.kind === want) return { direction: ev.direction, level: s.price, idx: s.idx };
  return null;
}
