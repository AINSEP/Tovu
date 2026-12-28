/** Score evidence coverage after the reviewer has deduplicated and classified claims. */
export default {
  invoke({ input }, _optional = {}) {
    const { claims, reviewScope } = input;
    const counts = { supported: 0, partial: 0, unverified: 0, missing: 0 };
    for (const status of claims) counts[status] += 1;
    const points = counts.supported + counts.partial / 2;
    // An empty review has no denominator and should not be mistaken for a failing score.
    const score = claims.length === 0 ? null : Math.round(100 * points / claims.length);
    return { reviewScope, score, counts, totalClaims: claims.length };
  },
};
