import { publishStaticSite as publishWithPorts, type StaticPublishDeps as JiniStaticPublishDeps,
  type StaticPublishInput } from '@jini-ai/devops/deploy/site/static-publish/adapter';
import { issueCredentialSetup } from '#src/contracts/core/tool-failure-diagnostics';
import { rmSync } from 'node:fs';
import { publicPageSecurityHeaders } from '#src/features/theme/public-page-security-headers';
import { createDeployHostKit } from '../deploy-targets/host-kit-binding.js';
import { createNoopTracker } from '@jini-ai/observability';
import { rewriteFormActions } from '@jini-ai/cms/forms/destinations/rewrite-actions';
import { firstExportFailure } from '@jini-ai/devops/static-export/failure-summary';
import { redactSecretShapes } from '@tovu/contracts/secret-redaction';
import { createPublishJobStore } from '@jini-ai/devops/deploy';
import type { StaticPublishOutcome } from '@jini-ai/devops/deploy/site/static-publish/types';

const publishJobs = createPublishJobStore<StaticPublishOutcome>({});

function screenPublishOutcome({ outcome }: { outcome: StaticPublishOutcome }): StaticPublishOutcome {
  if (outcome.ok !== false) return outcome;
  if (outcome.code === 'EXPORT_FAILED' && outcome.message.endsWith(' Call deployment_diagnose_static_export for the full list.')) {
    return { ...outcome, message: 'Some site files could not be exported. Check the site and try again from the Static Site tab.' };
  }
  if (outcome.code !== 'NO_CREDENTIALS_CONFIGURED' || !outcome.message.includes(' If no key is saved for this site, call credential_copy_from_project FIRST')) {
    return outcome;
  }
  return { ...outcome, message: publishKeyMessage({ reason: outcome.message }) };
}

// Use the upstream reason only to select copy. A failed credential read can contain private details.
function publishKeyMessage({ reason }: { reason: string }): string {
  if (reason.startsWith('the selected publish credential') || reason.startsWith('a saved connection was chosen for this publish')) {
    return 'The selected publish key is unavailable. Reload the Static Site tab and choose a key again.';
  }
  if (reason.startsWith('The saved publishing credential could not be read.') || reason.startsWith("the saved '")) {
    return 'The publish key could not be opened. Choose or save it again in the Static Site tab.';
  }
  return 'No publish key is configured. Add or choose a key in the Static Site tab.';
}

export const staticPublishPorts = {
  // One host-owned store keeps publish execution and status reads on the same single-flight guard.
  publishJobs: {
    ...publishJobs,
    // The Deployment screen and assistant result card both read the shared outcome.
    settle({ result, ...job }: Parameters<typeof publishJobs.settle>[0]) {
      publishJobs.settle(result === undefined ? job : { ...job, result: screenPublishOutcome({ outcome: result }) });
    },
  },
  redactSecretShapes, createNoopTracker, createDeployHostKit,
  defaultPublicPageSecurityHeaders: () => publicPageSecurityHeaders({}),
  firstExportFailure: (report: Parameters<JiniStaticPublishDeps["firstExportFailure"]>[0]) => firstExportFailure({ report }),
  // Resolve console.warn per call: a reference captured at import would bypass any later-installed
  // console sink (process log redirection, test spies) for publish warnings.
  rmSync, warn: (...args: Parameters<typeof console.warn>) => console.warn(...args), rewriteFormActions, issueCredentialSetup,
};
export type StaticPublishDeps = Omit<JiniStaticPublishDeps, keyof typeof staticPublishPorts>;

/** Bind every publish entry to the host's credential redaction, render policy and job store. */
export async function publishStaticSite(deps: StaticPublishDeps, input: StaticPublishInput) {
  return screenPublishOutcome({ outcome: await publishWithPorts({ ...deps, ...staticPublishPorts }, input) });
}
