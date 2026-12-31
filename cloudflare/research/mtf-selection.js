/** Pure in-sample candidate selection. Invalid/under-sampled candidates are never eligible. */
export function mtfCandidateScore(metrics, minTrades = 5) {
  const trades = Number(metrics?.trades);
  const expectancy = Number(metrics?.expectancy_r);
  const pf = Number(metrics?.pf);
  if (!Number.isFinite(trades) || trades < minTrades) return null;
  if (!Number.isFinite(expectancy) || !Number.isFinite(pf) || pf <= 0) return null;
  return expectancy;
}

/** Select the highest eligible IS expectancy; ties keep the earlier deterministic candidate. */
export function selectMtfCandidate(candidates, minTrades = 5) {
  let best = null;
  let bestScore = -Infinity;
  for (const candidate of candidates || []) {
    const score = mtfCandidateScore(candidate?.metrics, minTrades);
    if (score === null || score <= bestScore) continue;
    best = candidate;
    bestScore = score;
  }
  return best;
}
