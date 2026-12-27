/** Assess a five-minute crawl summary independently of its asserted user agent. */
function assess({ crawler, minimumDistinctPages, minimumDistinctShare }, _optional = {}) {
  const { label, requests, distinctPages, identity } = crawler;
  // Every distinct page requires at least one request. Reject inconsistent aggregates.
  if (distinctPages > requests) throw new Error("Distinct page count cannot exceed the request count.");
  const distinctShare = distinctPages / requests;
  const possibleMassExport = distinctPages >= minimumDistinctPages && distinctShare >= minimumDistinctShare;
  // Citation crawlers can also make unusually broad requests. Keep those cases visible for review.
  if (possibleMassExport) return { label, distinctShare, possibleMassExport, recommendation: "review-for-throttling" };
  const recommendation = identity === "verified-citation" ? "welcome-verified-citation" : "observe";
  return { label, distinctShare, possibleMassExport, recommendation };
}

export default {
  invoke({ input }, _optional = {}) {
    const { crawlers, minimumDistinctPages = 100, minimumDistinctShare = 0.8 } = input;
    const thresholds = { minimumDistinctPages, minimumDistinctShare };
    const evaluations = crawlers.map(crawler => assess({ crawler, ...thresholds }));
    return { windowMinutes: 5, thresholds, evaluations };
  },
};
