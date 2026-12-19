/**
 * A candidate may be promoted only after the entire requested universe and every
 * symbol's required market data passed validation. Incomplete runs always return null.
 */
export function selectPromotionCandidate(qualityFilterTests = {}, tuningCandidates = {}, datasetComplete = false) {
  if (datasetComplete !== true) return null;
  return Object.entries(qualityFilterTests).find(([, value]) => value?.promotion_eligible === true)?.[0] ||
    Object.entries(tuningCandidates).find(([, value]) => value?.promotion_eligible === true)?.[0] || null;
}
