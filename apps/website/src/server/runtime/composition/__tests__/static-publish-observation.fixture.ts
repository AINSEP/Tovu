import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import express from "express";
import { createToolRegistry, type SurfaceEmission } from "@jini-ai/core";
import { createNoopObservabilityPort, type ErrorReport, type OperationTrackingInput, type OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import type { DeployTargetRegistry, LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";
import type { PublishCredentialSource } from "@jini-ai/devops/deploy/site/static-publish/types";
import { createAssistantToolExecutor } from "#src/assistant/tool-recovery-preset";
import { buildStaticPublishRegistrations } from "#src/features/deployments/publish-agent-tools";
import { getPublishJobSnapshot } from "#src/features/deployments/static-publish/publish-run";
import { registerAdminPublishTriggerRoute } from "#src/server/inbound/admin-http/routes/system/publish-site";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createTovuErrorReporter } from "../error-reporter.js";
import { createRouteDeps } from "../app.js";

export type PublishCase = "ready" | "partial" | "credential-refusal" | "export-failure" | "provider-failure";
export const PUBLISH_PATH = "/api/admin/v1/workspaces/:workspaceId/system/publish";
const TOKEN = "private-publish-token-canary";

function recordingProvider(_required = {}, { broken }: { broken?: "start" | "end" } = {}) {
  const scope = new AsyncLocalStorage<string>();
  const operations: Array<{ input: OperationTrackingInput; parent: string | undefined; ends: OperationTrackingOutcome[] }> = [];
  const reports: ErrorReport[] = [];
  const port = { ...createNoopObservabilityPort({}), reportError: (report: ErrorReport) => { reports.push(report); },
    trackOperation(input: OperationTrackingInput) {
      const entry = { input, parent: scope.getStore(), ends: [] as OperationTrackingOutcome[] };
      operations.push(entry);
      if (input.name === "site.publish" && broken === "start") throw new Error("private-telemetry-canary");
      return { run: <T>(work: () => T): T => scope.run(input.name, work), end(outcome: OperationTrackingOutcome) {
        entry.ends.push(outcome);
        if (input.name === "site.publish" && broken === "end") throw new Error("private-telemetry-canary");
      } };
    } };
  return { port, operations, reports, current: () => scope.getStore() };
}

function publishRegistry({ mode, current, calls, checkScope }: { mode: PublishCase; current: () => string | undefined; calls: string[]; checkScope: boolean }, _optional = {}): DeployTargetRegistry {
  const target: LoadedDeployTarget = { pluginId: "fixture", descriptor: { id: "fixture", label: "Fixture", module: "fixture.mjs", configFields: [],
    credential: { vendorId: "fixture", tokenField: "token", fields: [{ name: "token", label: "Token", required: true, secret: true }] } },
    module: { create: () => ({ id: "fixture", publish: async ({ files }) => {
      calls.push("publish");
      if (checkScope) assert.equal(current(), "site.publish");
      assert.deepEqual(files, [{ file: "index.html", data: "private-export-content-canary", contentType: "text/html" }]);
      if (mode === "provider-failure") throw new Error(`Provider refused ${TOKEN}`);
      return { targetId: "fixture", url: "https://publish.example.test", status: mode === "partial" ? "link-delayed" : "ready" };
    }, checkReachability: async () => ({ reachable: true }) }) } };
  return { get: id => id === "fixture" ? target : undefined, list: () => [target], refusals: [] };
}

export function publishFixture({ t, mode }: { t: TestContext; mode: PublishCase }, { broken, disabled = false }: { broken?: "start" | "end"; disabled?: boolean } = {}) {
  const observed = recordingProvider({}, { broken }), calls: string[] = [], logs: unknown[] = [];
  const base = createRouteDeps(), finished = Promise.withResolvers<void>();
  const checkScope = !broken && !disabled;
  const root = mkdtempSync(path.join(tmpdir(), "tovu-publish-observation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const observability = disabled ? createNoopObservabilityPort({}) : observed.port;
  const tracker = createTracker({ observability, productAnalytics: { capture(event) {
    if (event.name === "deploy_finished") finished.resolve();
  } } }, { warn: () => {} });
  const credentialSource: PublishCredentialSource = {
    isConfigured: async () => ({ configured: true, basis: { kind: "env" } }),
    resolve: async () => {
      calls.push("credential");
      if (checkScope) assert.equal(observed.current(), "site.publish");
      return mode === "credential-refusal" ? { ok: false, reason: "Fixture connection unavailable" }
        : { ok: true, basis: { kind: "env" }, token: TOKEN };
    },
  };
  const registry = publishRegistry({ mode, calls, current: observed.current, checkScope });
  assert.ok(base.siteConsent);
  base.siteConsent.deploymentCheck = async () => null;
  const deps = { ...base, observability, tracker, publishOutputRootDir: root,
    authorize: async () => ({ allowed: true, reason: "fixture" }), loadDeployTargets: async () => registry,
    credentialSource,
    exportSiteBound: async ({ outputDir }: { outputDir: string }) => {
      calls.push("export");
      if (checkScope) assert.equal(observed.current(), "site.publish");
      if (mode === "export-failure") throw new Error("Export fixture unavailable");
      return { outputDir, routes: { succeeded: [{ path: "/", kind: "home" as const, outputFile: "index.html", data: "private-export-content-canary", contentType: "text/html" }], failed: [] }, assets: { succeeded: [], failed: [] },
        skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [] };
    } };
  const reporter = createTovuErrorReporter({ tracker, clock: deps.clock, versions: { app: "test", jini: "0.x" },
    logger: { warn: (...args) => { logs.push(args); }, error: (...args) => { logs.push(args); } } });
  return { deps, reporter, calls, logs, observed, finished: finished.promise };
}

export async function publishViaHttp({ h }: { h: ReturnType<typeof publishFixture> }, _optional = {}) {
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminPublishTriggerRoute({ app, context: { deps: { ...createRouteDeps(), ...h.deps }, credentialSource: h.deps.credentialSource },
    errors: { reporter: h.reporter, observability: h.deps.observability } });
  const accepted = await dispatchJsonRequest(app, "POST", PUBLISH_PATH.replace(":workspaceId", h.deps.workspaceId), { target: "fixture", projectName: "private-project-canary" });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const jobId = (accepted.body as { jobId: string }).jobId;
  await h.finished;
  return getPublishJobSnapshot({ workspaceId: h.deps.workspaceId, jobId });
}

export async function publishViaTool({ h }: { h: ReturnType<typeof publishFixture> }, _optional = {}) {
  const surfaceExchanges = createSurfaceExchangeStore({ clock: h.deps.clock, scheduler: createTimeoutScheduler({}), idGenerator: h.deps.idGen, defaultChannel: "mcp-ui" });
  const registry = createToolRegistry({});
  for (const entry of buildStaticPublishRegistrations(h.deps, { surfaceExchanges })) registry.register(entry);
  const executor = createAssistantToolExecutor({ registry, surfaceExchanges, reporter: h.reporter, observability: h.deps.observability });
  const accepted = await executor.execute({ principal: { id: "owner" }, run: { id: "run-publish-fixture" },
    toolId: "deployment_execute_static_publish", input: { target: "fixture", projectName: "private-project-canary" } },
  { emitSurface: async (surface: SurfaceEmission) => {
    const html = (surface.payload.resource as { resource: { text: string } }).resource.text;
    const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
    if (match) assert.equal(surfaceExchanges.deliver({ exchangeId: match[1]!, principalId: "owner", params: { decision: "confirm" } }, { toolId: "deployment_execute_static_publish" }).ok, true);
  } });
  assert.equal(accepted.status, "completed", JSON.stringify(accepted));
  assert.equal((accepted.output as { accepted: boolean }).accepted, true);
  await h.finished;
  const result = await executor.execute({ principal: { id: "owner" }, run: { id: "run-status-fixture" }, toolId: "deployment_get_static_publish_status",
    input: { jobId: (accepted.output as { jobId: string }).jobId } });
  assert.equal(result.status, "completed", JSON.stringify(result));
  return result.output;
}
