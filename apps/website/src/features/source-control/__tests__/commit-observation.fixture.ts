import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { createToolRegistry } from "@jini-ai/core";
import { createNoopObservabilityPort, type ErrorReport, type ObservabilityPort, type OperationTrackingInput, type OperationTrackingOutcome, type OutboundCallTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSourceControlProviderKit } from "@jini-ai/devops/source-control/site/provider-kit";
import type { ExportReport } from "@tovu/contracts/export-report";
import { createAssistantToolExecutor } from "#src/assistant/tool-recovery-preset";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { createTovuErrorReporter } from "#src/server/runtime/composition/error-reporter";
import { createStaticSitePackager } from "../../site-backup/static-site-packager.js";
import { sourceControlKitHost } from "../provider-kit-host.js";
import { createSourceControlCredential } from "../store.js";
import { buildSourceControlRegistrations, type SourceControlToolDeps } from "../tool-registrations.js";
import { exampleRegistry } from "./fixtures/example-provider.js";

export const COMMIT = "source_control_execute_commit";
export const TOKEN = "fixture_fake_token_never_real";
export type CommitCase = "ready" | "route-failure" | "asset-failure" | "export-throw" | "provider-refusal" | "provider-throw" | "registry-throw";

function recordingProvider(_required = {}, { broken }: { broken?: "start" | "end" } = {}) {
  const scope = new AsyncLocalStorage<string>();
  const operations: Array<{ input: OperationTrackingInput; ends: OperationTrackingOutcome[] }> = [];
  const outbound: Array<{ method: string; host: string; parent: string | undefined; ends: OutboundCallTrackingOutcome[] }> = [];
  const reports: ErrorReport[] = [];
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError: report => { reports.push(report); },
    trackOperation(input) {
      const entry = { input, ends: [] as OperationTrackingOutcome[] };
      operations.push(entry);
      if (broken === "start") throw new Error("private-provider-canary");
      return { run: work => scope.run(input.name, work), end(outcome) {
        entry.ends.push(outcome);
        if (broken === "end") throw new Error("private-provider-canary");
      } };
    },
    trackOutboundCall(input) {
      const entry = { method: input.method, host: new URL(input.url).hostname, parent: scope.getStore(), ends: [] as OutboundCallTrackingOutcome[] };
      outbound.push(entry);
      return { run: work => scope.run("outbound", work), end: outcome => { entry.ends.push(outcome); } };
    } };
  return { port, operations, outbound, reports, current: () => scope.getStore() };
}

function exportReport({ outputDir, mode }: { outputDir: string; mode: CommitCase }, _optional = {}): ExportReport {
  return { outputDir,
    routes: { succeeded: [{ path: "/", kind: "home", outputFile: "index.html", data: "<html>private-content-canary</html>" }],
      failed: mode === "route-failure" ? [{ path: "/private-route-canary", kind: "page", reason: "renderer returned 500" }] : [] },
    assets: { succeeded: [], failed: mode === "asset-failure" ? [{ url: "/private-asset-canary.css", reason: "asset returned 404" }] : [] },
    skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [] };
}

function commitAdapter({ observability, mode, effects, destinations }: {
  observability: ObservabilityPort; mode: CommitCase; effects: string[]; destinations: string[];
}, _optional = {}): NonNullable<SourceControlToolDeps["gitAdapter"]> {
  const kit = createSourceControlProviderKit({ host: sourceControlKitHost({ observability }) }, { fetchFn: async () => {
    effects.push("transport");
    return new Response("{}", { status: mode === "provider-refusal" ? 409 : 200 });
  } });
  return { commit: async ({ token, files }) => {
    effects.push("commit");
    assert.equal(token, TOKEN);
    assert.equal(destinations.length, 1);
    assert.equal(existsSync(destinations[0]!), false, "real export cleanup precedes the provider call");
    assert.ok(files.some(file => Buffer.from(file.data).toString().includes("private-content-canary")));
    await kit.fetch(`https://git.example.test/private-repo-canary?token=${TOKEN}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    if (mode === "provider-throw") throw new Error(`provider rejected ${TOKEN}`);
    if (mode === "provider-refusal") return { ok: false, code: "diverged", message: `branch changed; ${TOKEN}` };
    return { ok: true, branch: "main", branchCreated: false, commitSha: "fixture-sha", commitUrl: "https://git.example.test/commit/fixture-sha", filesChanged: files.length, filesDeleted: 0 };
  } };
}

/** Real orchestration, vault, packaging, cleanup and executor; injected engine/provider transports. */
export async function commitObservationFixture({ t, mode = "ready" }: { t: TestContext; mode?: CommitCase },
  { broken, disabled = false }: { broken?: "start" | "end"; disabled?: boolean } = {}) {
  const base = createRouteDeps(), observed = recordingProvider({}, { broken });
  const effects: string[] = [], destinations: string[] = [], scopes: Array<string | undefined> = [], logs: unknown[] = [];
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  const root = mkdtempSync(path.join(tmpdir(), "tovu-commit-observation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const observability = disabled ? createNoopObservabilityPort({}) : observed.port;
  const tracker = createTracker({ observability }, { warn: () => {} });
  const reporter = createTovuErrorReporter({ tracker, clock: base.clock, versions: { app: "test", jini: "0.x" },
    logger: { warn: (...args) => { logs.push(args); }, error: (...args) => { logs.push(args); } } });
  const deps: SourceControlToolDeps = { ...base, observability, sourceControlExportRootDir: root,
    staticSiteContext: async () => ({ name: "Demo", slug: "demo", theme: "Fixture", themeId: "fixture" }),
    staticSitePackager: createStaticSitePackager(), authorize: async () => ({ allowed: true, reason: "fixture" }),
    loadSourceControlProviders: async () => {
      if (mode === "registry-throw") throw new Error(`private-registry-canary tovu_ak_0123456789ab.${TOKEN}`);
      return exampleRegistry({ probe: false, ids: ["example-git"] });
    },
    exportSiteBound: async ({ outputDir }) => {
      effects.push("export"); scopes.push(observed.current()); destinations.push(outputDir);
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(path.join(outputDir, "index.html"), "private-content-canary");
      if (mode === "export-throw") throw new Error("export fixture unavailable");
      return exportReport({ outputDir, mode });
    }, gitAdapter: commitAdapter({ observability, mode, effects, destinations }) };
  await createSourceControlCredential({ deps: { repo: deps.sourceControlCredentialSetRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen,
    loadSourceControlProviders: async () => exampleRegistry({ probe: false, ids: ["example-git"] }) },
    input: { workspaceId: deps.workspaceId, label: "Fixture", connection: { providerId: "example-git", token: TOKEN } } });
  const surfaceExchanges = createSurfaceExchangeStore({ clock: deps.clock, idGenerator: deps.idGen, scheduler: createTimeoutScheduler({}), defaultChannel: "mcp-ui" });
  const registry = createToolRegistry({});
  for (const entry of buildSourceControlRegistrations(deps, { surfaceExchanges })) registry.register(entry);
  const executor = createAssistantToolExecutor({ registry, surfaceExchanges, reporter, observability });
  const call = (_required = {}, { dryRun = false }: { dryRun?: boolean } = {}) => executor.execute({ principal: { id: "owner" }, run: { id: "commit-fixture" }, toolId: COMMIT,
    input: { provider: "example-git", owner: "octo", repo: "private-repo-canary", commitMessage: "private-message-canary", ...(dryRun ? { dryRun } : {}) } });
  return { call, observed, effects, scopes, logs, warnings, destinations };
}
