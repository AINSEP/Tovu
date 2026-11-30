import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import express from "express";
import { createToolRegistry } from "@jini-ai/core";
import { createNoopObservabilityPort, type ErrorReport, type ObservabilityPort, type OperationTrackingInput, type OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import type { ExportRunReportLike } from "@jini-ai/devops/deploy/site/export-run";
import { createAssistantToolExecutor } from "#src/assistant/tool-recovery-preset";
import { buildDeploymentsRegistrations } from "#src/features/deployments/tool-registrations";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createRouteDeps } from "../app.js";
import { createTovuErrorReporter } from "../error-reporter.js";
import { registerAdminExportSiteRoutes } from "../modules/system-deploy.js";

export const EXPORT_PATTERN = "/api/admin/v1/workspaces/:workspaceId/system/export";
export type ExportCase = "ready" | "route-failure" | "asset-failure" | "throw";

function recordingProvider(_required = {}, { broken }: { broken?: "start" | "end" } = {}) {
  const scope = new AsyncLocalStorage<string>();
  const operations: Array<{ input: OperationTrackingInput; ends: OperationTrackingOutcome[] }> = [];
  const reports: ErrorReport[] = [];
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError: report => { reports.push(report); }, trackOperation(input) {
    const entry = { input, ends: [] as OperationTrackingOutcome[] };
    operations.push(entry);
    if (broken === "start") throw new Error("private-telemetry-canary");
    return { run: work => scope.run(input.name, work), end(outcome) {
      entry.ends.push(outcome);
      if (broken === "end") throw new Error("private-telemetry-canary");
    } };
  } };
  return { port, reports, operations, current: () => scope.getStore() };
}

function report({ mode }: { mode: ExportCase }, _optional = {}): ExportRunReportLike {
  return { routes: { succeeded: ["/"], failed: mode === "route-failure" ? [{ path: "/private-route-canary", kind: "page", reason: "renderer returned 500" }] : [] },
    assets: { succeeded: [], failed: mode === "asset-failure" ? [{ url: "/private-asset-canary.css", reason: "asset returned 404" }] : [] },
    skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [] };
}

/** Uses the one process runner bound by production, shared between the route and tools. */
export function exportObservationFixture({ t, mode = "ready" }: { t: TestContext; mode?: ExportCase },
  { broken, disabled = false, held = false }: { broken?: "start" | "end"; disabled?: boolean; held?: boolean } = {}) {
  const base = createRouteDeps(), observed = recordingProvider({}, { broken }), logs: unknown[] = [];
  const settled = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  if (!held) release.resolve();
  const root = mkdtempSync(path.join(tmpdir(), "tovu-export-boundary-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls: Array<{ outputDir: string; clean?: boolean; basePath?: string | undefined; scope: string | undefined }> = [];
  const observability = disabled ? createNoopObservabilityPort({}) : observed.port;
  const tracker = createTracker({ observability, productAnalytics: { capture(event) {
    if (event.name === "site_exported") settled.resolve();
  } } }, { warn: () => {} });
  const engine = async ({ outputDir, clean, basePath }: { outputDir: string; clean?: boolean; basePath?: string | undefined }) => {
    calls.push({ outputDir, clean, basePath, scope: observed.current() });
    entered.resolve(); await release.promise;
    if (mode === "throw") throw new Error("Export fixture unavailable");
    return report({ mode });
  };
  const deps = { ...base, observability, tracker, exportOutputRootDir: root,
    authorize: async () => ({ allowed: true, reason: "fixture" }), runExportSite: engine, exportSiteBound: engine };
  const reporter = createTovuErrorReporter({ tracker, clock: deps.clock, versions: { app: "test", jini: "0.x" },
    logger: { warn: (...args) => { logs.push(args); }, error: (...args) => { logs.push(args); } } });
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminExportSiteRoutes({ app, deps, errors: { reporter, observability } });
  const surfaceExchanges = createSurfaceExchangeStore({ clock: deps.clock, scheduler: createTimeoutScheduler({}), idGenerator: deps.idGen, defaultChannel: "mcp-ui" });
  const registry = createToolRegistry({});
  for (const entry of buildDeploymentsRegistrations(deps)) registry.register(entry);
  const executor = createAssistantToolExecutor({ registry, surfaceExchanges, reporter, observability });
  const http = ({ method = "POST", body }: { method?: "POST" | "GET"; body?: unknown } = {}) =>
    dispatchJsonRequest(app, method, EXPORT_PATTERN.replace(":workspaceId", deps.workspaceId), body);
  const tool = ({ toolId = "deployment_trigger_export", input = {} }: { toolId?: string; input?: unknown } = {}) =>
    executor.execute({ principal: { id: "owner" }, run: { id: "export-fixture" }, toolId, input });
  return { http, tool, calls, logs, observed, root, settled: settled.promise, entered: entered.promise, release: () => release.resolve() };
}
