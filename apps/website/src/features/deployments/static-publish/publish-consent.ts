import { deploymentRefusal } from '#src/contracts/core/consent-refusal';
import type { StaticPublishToolDeps } from '../publish-tool-deps.js';

/** Consent problems are warnings on the finished export (`consent-export-warnings.ts`); this check
 *  only authorizes, and refuses when no consent service is bound at all. */
export async function checkToolPublishConsent({ deps, principalId }: {
  deps: StaticPublishToolDeps; principalId: string;
}, _options = {}) {
  return deps.siteConsent
    ? await deps.siteConsent.deploymentCheck({ principalId, permission: 'deployments.publish' })
    : deploymentRefusal({ problems: [{ code: 'CONSENT_UNAVAILABLE', message: 'Cookie consent readiness is unavailable. No publish was started.' }] });
}
