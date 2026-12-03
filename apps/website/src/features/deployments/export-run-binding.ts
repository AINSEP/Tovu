import { createExportRunner, type ExportEngine, type ExportRunner, type ExportRunSnapshot } from "@jini-ai/devops/deploy/site/export-run";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Clock } from "@jini-ai/core/primitives";
import { independentIncidentError } from "@tovu/contracts/diagnostics-redaction";

/**
 * @file This process's ONE static-export runner. The admin export route
 * (`server/inbound/admin-http/routes/system/export-site.ts`), the composition root's status read
 * (`server/runtime/composition/app.ts`) and the deployments agent tools (`tool-registrations.ts`)
 * all import these four functions from here, so they share a single slot and "one export at a
 * time" holds in-process. It lives under `features/deployments/` rather than the composition root
 * because a domain's `tool-registrations.ts` must never import from `src/server/**` (the back-edge
 * `development/scripts/check-architecture.ts` measures). The standalone agent daemon is a separate
 * OS process and therefore gets its own instance — the cross-process gap the runner's own header
 * discloses.
 */
const OPERATION = "site.export";
const FAILURE_COPY = "The site export could not finish. Check the export output and try again.";
type Snapshot = ExportRunSnapshot & { errorId?: string };
type RunOptions = NonNullable<Parameters<ExportRunner["startExportRun"]>[1]> & { errors?: RouteErrorPorts };

class ExportFailure {
  readonly errorId: string;

  constructor({ errorId }: { errorId: string }) {
    this.errorId = errorId;
  }
}

let lastFailure: { error: string; errorId: string } | undefined;
const runner = createExportRunner({
  describeError: ({ error }) => {
    // The published runner accepts only text. Keep the reference beside its own committed snapshot.
    lastFailure = error instanceof ExportFailure
      ? { error: `${FAILURE_COPY} Reference ${error.errorId}.`, errorId: error.errorId }
      : undefined;
    return lastFailure?.error ?? FAILURE_COPY;
  },
});

export const { assertExportNotRunning, diagnoseStaticExport } = runner;

export function getExportRunSnapshot(): Snapshot {
  const snapshot = runner.getExportRunSnapshot();
  return lastFailure && snapshot.status === "errored" && snapshot.error === lastFailure.error
    ? { ...snapshot, errorId: lastFailure.errorId }
    : snapshot;
}

export function startExportRun<Deps extends { clock: Clock; exportOutputRootDir: string }>(
  { routeDeps, runExportSite, clean }: { routeDeps: Deps; runExportSite: ExportEngine<Deps>; clean: boolean },
  { errors, onSettled, ...options }: RunOptions = {},
): Snapshot {
  const operation = errors?.observability.trackOperation({ name: OPERATION });
  return runner.startExportRun({
    routeDeps, clean,
    runExportSite: async input => {
      try {
        // Await here so a synchronous engine throw also reaches the accepted run's terminal state.
        return await (operation ? operation.run(() => runExportSite(input)) : runExportSite(input));
      } catch (error) {
        if (!errors) throw error;
        const { errorId } = errors.reporter.record({
          error: independentIncidentError({ error }), operation: OPERATION, step: "Write static site export",
          ...(operation ? { tracker: operation } : {}),
        });
        throw new ExportFailure({ errorId });
      }
    },
  }, {
    ...options,
    onSettled: result => {
      operation?.end({ outcome: result.status === "completed" ? "completed" : "failed", failed: result.status === "errored" });
      onSettled?.(result);
    },
  });
}
