import { buildPublishHistoryRegistrations, publishHistoryRisk, type PublishHistoryToolDeps } from './publish-history-read.js';
import { buildDeploymentsRegistrations as buildWithPorts, deploymentsDerivedRisk,
  type DeploymentsToolDeps as JiniDeploymentsToolDeps } from '@jini-ai/devops/deploy/site/tool-registrations';
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { requireToolPermission } from '@jini-ai/cms/core';
import { readDockerfileSource, writeDockerfileSourceWithIfMatch } from '@jini-ai/devops/deploy/site/dockerfile';
import { assertExportNotRunning, diagnoseStaticExport, getExportRunSnapshot, startExportRun } from './export-run-binding.js';
import type { ExportReport } from '@tovu/contracts/export-report';

export type DeploymentsToolDeps = Omit<JiniDeploymentsToolDeps,
  'requireToolPermission' | 'readDockerfileSource' | 'writeDockerfileSourceWithIfMatch' |
  'assertExportNotRunning' | 'diagnoseStaticExport' | 'getExportRunSnapshot' | 'startExportRun'> & {
    exportErrors?: RouteErrorPorts;
    publishHistoryStore?: PublishHistoryToolDeps['publishHistoryStore'];
    reporter?: ErrorReporter;
    observability?: Pick<ObservabilityPort, "trackOperation">;
  };

/** What the site export feature does to a finished folder export, supplied by composition so this
 *  feature does not import that one. */
export interface DeploymentsExportPorts {
  readonly disableServerForms: (required: { report: ExportReport }) => Promise<ExportReport>;
}

export function buildDeploymentsRegistrations(routeDeps: DeploymentsToolDeps, { disableServerForms }: DeploymentsExportPorts): ReturnType<typeof buildWithPorts> {
  const { reporter, observability } = routeDeps;
  const errors = routeDeps.exportErrors ?? (reporter && observability ? { reporter, observability } : undefined);
  return [...buildPublishHistoryRegistrations(routeDeps), ...buildWithPorts({ ...routeDeps, requireToolPermission, readDockerfileSource, writeDockerfileSourceWithIfMatch,
    assertExportNotRunning, diagnoseStaticExport, getExportRunSnapshot,
    // These tools produce or check the folder export, never a publish, so server forms are disabled here too.
    exportSiteBound: async options => 
      // The port is typed to what the run summary reads; the bound engine returns the full report.
      disableServerForms({ report: await routeDeps.exportSiteBound(options) as ExportReport }),
    startExportRun: (required, options) => startExportRun(required, { ...options, ...(errors ? { errors } : {}) }) })];
}
export function contributeDeploymentsTools(ports: DeploymentsExportPorts) {
  return { domain: 'deployments', build: (routeDeps: DeploymentsToolDeps) => buildDeploymentsRegistrations(routeDeps, ports), risk: new Map([...deploymentsDerivedRisk, ...publishHistoryRisk]) };
}

export { contributePublishCredentialVerifyTools } from "./publish-credential-verify-tool.js";
