import { publishStaticSite as publishWithPorts, type StaticPublishDeps as JiniStaticPublishDeps,
  type StaticPublishInput } from '@jini-ai/devops/deploy/site/static-publish/adapter';
import { issueCredentialSetup } from '#src/contracts/core/tool-failure-diagnostics';
import { rmSync } from 'node:fs';
import { publicPageSecurityHeaders } from '#src/features/theme/public-page-security-headers';
import { createDeployHostKit } from '../deploy-targets/host-kit-binding.js';
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import { rewriteFormActions } from '@jini-ai/cms/forms/destinations/rewrite-actions';
import { firstExportFailure } from '@jini-ai/devops/static-export/failure-summary';
import { redactSecretShapes } from '@tovu/contracts/secret-redaction';
import { createPublishJobStore } from '@jini-ai/devops/deploy';
import type { StaticPublishOutcome } from '@jini-ai/devops/deploy/site/static-publish/types';

export const staticPublishPorts = {
  // One host-owned store keeps publish execution and status reads on the same single-flight guard.
  publishJobs: createPublishJobStore<StaticPublishOutcome>({}),
  redactSecretShapes, createNoopTracker, createDeployHostKit,
  defaultPublicPageSecurityHeaders: () => publicPageSecurityHeaders({}),
  firstExportFailure: (report: Parameters<JiniStaticPublishDeps["firstExportFailure"]>[0]) => firstExportFailure({ report }),
  // Resolve console.warn per call: a reference captured at import would bypass any later-installed
  // console sink (process log redirection, test spies) for publish warnings.
  rmSync, warn: (...args: Parameters<typeof console.warn>) => console.warn(...args), rewriteFormActions, issueCredentialSetup,
};
export type StaticPublishDeps = Omit<JiniStaticPublishDeps, keyof typeof staticPublishPorts>;

/** Bind every publish entry to the host's credential redaction, render policy and job store. */
export function publishStaticSite(deps: StaticPublishDeps, input: StaticPublishInput) {
  return publishWithPorts({ ...deps, ...staticPublishPorts }, input);
}
