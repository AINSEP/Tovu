import { buildDeploymentsRegistrations as buildWithPorts, deploymentsDerivedRisk,
  type DeploymentsToolDeps as JiniDeploymentsToolDeps } from '@jini-ai/devops/deploy/site/tool-registrations';
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { requireToolPermission } from '@jini-ai/cms/core';
import { readDockerfileSource, writeDockerfileSourceWithIfMatch } from '@jini-ai/devops/deploy/site/dockerfile';
import { assertExportNotRunning, diagnoseStaticExport, getExportRunSnapshot, startExportRun } from './export-run-binding.js';

export type DeploymentsToolDeps = Omit<JiniDeploymentsToolDeps,
  'requireToolPermission' | 'readDockerfileSource' | 'writeDockerfileSourceWithIfMatch' |
  'assertExportNotRunning' | 'diagnoseStaticExport' | 'getExportRunSnapshot' | 'startExportRun'> & {
    exportErrors?: RouteErrorPorts;
    reporter?: ErrorReporter;
    observability?: Pick<ObservabilityPort, "trackOperation">;
  };

export function buildDeploymentsRegistrations(routeDeps: DeploymentsToolDeps, _optional = {}): ReturnType<typeof buildWithPorts> {
  const { reporter, observability } = routeDeps;
  const errors = routeDeps.exportErrors ?? (reporter && observability ? { reporter, observability } : undefined);
  return buildWithPorts({ ...routeDeps, requireToolPermission, readDockerfileSource, writeDockerfileSourceWithIfMatch,
    assertExportNotRunning, diagnoseStaticExport, getExportRunSnapshot,
    startExportRun: (required, options) => startExportRun(required, { ...options, ...(errors ? { errors } : {}) }) });
}
export function contributeDeploymentsTools() {
  return { domain: 'deployments', build: buildDeploymentsRegistrations, risk: deploymentsDerivedRisk };
}
