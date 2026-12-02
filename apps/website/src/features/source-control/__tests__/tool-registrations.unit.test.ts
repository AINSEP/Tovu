import { exampleRegistry } from "./fixtures/example-provider.js";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { inspect } from "node:util";
import { runInNewContext } from "node:vm";

import { registerMcpUiToolCallsRoute } from "#src/assistant/mcp-ui-tool-calls-route";

import { ToolInputError, type SurfaceEmitter, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import type { SourceControlCommitAdapter } from "../commit-site.js";
import type { SourceControlCommitResult } from "@jini-ai/devops/source-control/site/provider-module";
import { type LoadSourceControlProviders } from "../provider-registry.js";
import { createSourceControlCredential } from "../store.js";
import { createCustomCredential } from "../../custom-credentials/store.js";
import type { CustomCredentialSetRepoPort } from "../../custom-credentials/types.js";
import { createInMemoryOtel } from "#src/platform/observability/__tests__/fixtures/in-memory-otel";
import { githubFromSource } from "./fixtures/github-from-source.js";

import { sourceControlDerivedRisk } from "@jini-ai/devops/source-control/site/tool-registrations";
import { buildSourceControlRegistrations, sourceControlAgentToolCatalog, type SourceControlToolDeps } from "../tool-registrations.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createStaticSitePackager } from "../../site-backup/static-site-packager.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file `tool-registrations.ts` wiring proof — modelled on `deployments/__tests__/
 * publish-agent-tools.unit.test.ts`'s own shape: the same MCP-UI held-open exchange mechanism, so
 * the same certification shape applies. `source_control_execute_commit`'s gate is exercised with a
 * FAKE adapters and a neutral provider module; the default-adapter case proves delegation
 * through that module without vendor code or outbound HTTP.
 */

const PRINCIPAL_ID = "principal-under-test";

const exportDir = mkdtempSync(path.join(tmpdir(), "tovu-source-control-tools-test-"));
test.after(() => rmSync(exportDir, { recursive: true, force: true }));

/** Real hermetic `RouteDeps` (`createRouteDeps()`), with `authorize` overridden and this file's own
 *  test-only `gitAdapter` seam optionally set — mirrors `publish-agent-tools.unit.test.ts`'s own
 *  `fakeDeps` shape. `sourceControlExportRootDir` is redirected to this file's own throwaway temp
 *  dir — `commitSiteToSourceControl` reads that `RouteDeps` field instead of
 *  `process.env.TOVU_SOURCE_CONTROL_EXPORT_DIR` (commit-site.ts no longer reads env vars at all),
 *  so overriding it here is what keeps this suite's real `exportSite` writes off the checked-out
 *  repo. */
const fixtureProviders: LoadSourceControlProviders = async () => exampleRegistry({ probe: false, ids: ['example-git'] });
/** A workspace where no plugin provides a git host (the example-git plugin turned off). */
const noProviders: LoadSourceControlProviders = async () => ({ list: () => [], get: () => undefined, refusals: [] });

type SavedApiKeyTestDeps = SourceControlToolDeps & { customCredentialSetRepo: CustomCredentialSetRepoPort };

function fakeDeps(options: { allow?: boolean; gitAdapter?: SourceControlCommitAdapter; loadSourceControlProviders?: LoadSourceControlProviders; exportSiteBound?: SourceControlToolDeps["exportSiteBound"] } = {}): {
  deps: SavedApiKeyTestDeps;
  authorizeCalls: Record<string, unknown>[];
  setAllow: (value: boolean) => void;
} {
  let allow = options.allow ?? true;
  const authorizeCalls: Record<string, unknown>[] = [];
  const base = createRouteDeps();

  const deps: SavedApiKeyTestDeps = {
    ...base,
    exportSiteBound: options.exportSiteBound ?? (async ({outputDir}) => ({outputDir, routes: {succeeded: [{path: "/", kind: "home", outputFile: "index.html", data: "<html>export fixture</html>"}], failed: []}, assets: {succeeded: [], failed: []}, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: []})),
    sourceControlExportRootDir: exportDir,
    staticSiteContext: async () => ({ name: "Demo", slug: "demo", theme: "Fixture", themeId: "fixture" }),
    staticSitePackager: createStaticSitePackager(),
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
    loadSourceControlProviders: options.loadSourceControlProviders ?? fixtureProviders,
    ...(options.gitAdapter ? { gitAdapter: options.gitAdapter } : {}),
  };

  return { deps, authorizeCalls, setAllow: (value: boolean) => { allow = value; } };
}

async function seedExampleGitCredential(deps: SourceControlToolDeps, token = "fixture_fake_token_never_real"): Promise<void> {
  await createSourceControlCredential(
    { deps: { repo: deps.sourceControlCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadSourceControlProviders: async () => exampleRegistry({ probe: false, ids: ["example-git", "example-token", "example-paired"] }) }, input: { workspaceId: deps.workspaceId, label: "Test", connection: { providerId: "example-git", token } } }
  );
}

function buildRegistrations(deps: SourceControlToolDeps, surfaceExchanges: SurfaceExchangeStore): Map<string, ToolRegistration> {
  return new Map(buildSourceControlRegistrations(deps, { surfaceExchanges }).map((r) => [r.descriptor.id, r]));
}

function tool(registrations: Map<string, ToolRegistration>, id: string): ToolRegistration {
  const found = registrations.get(id);
  assert.ok(found, `expected '${id}' to be wired`);
  return found;
}

interface CallOptions {
  input?: unknown;
  emitSurface?: SurfaceEmitter;
  signal?: AbortSignal;
}

function call(registration: ToolRegistration, options: CallOptions = {}) {
  const ctx: ToolExecutionContext = {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input: options.input,
    signal: options.signal ?? new AbortController().signal,
    ...(options.emitSurface ? { emitSurface: options.emitSurface } : {}),
  };
  return registration.handler(ctx);
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — same technique
 *  `publish-agent-tools.unit.test.ts`'s own `exchangeIdFromSurface` uses. */
function exchangeIdFromSurface(surface: unknown): string {
  const html = (surface as { payload: { resource: { resource: { text: string } } } }).payload.resource.resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}
async function beginCall(executeTool: ToolRegistration, input: Record<string, unknown>) {
  return {pending: call(executeTool, {input})};
}

/** Execute the emitted action script over its button ids; route the resulting call through
 * the real MCP-UI callback handler. The DOM and trusted browser event are the test seam. */
async function clickDialogAction(html: string, action: "confirm" | "cancel", surfaceExchanges: SurfaceExchangeStore): Promise<void> {
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
  assert.ok(script);
  const apiName = /var api = window\.(\w+)/.exec(script)?.[1];
  assert.ok(apiName);
  const buttons = [...html.matchAll(/data-mcpui-action="([^"]+)"/g)].map((match) => ({
    id: match[1]!, disabled: false,
    listeners: new Map<string, (event: unknown) => void>(),
    getAttribute(name: string) { return name === "data-mcpui-action" ? this.id : null; },
    addEventListener(name: string, fn: (event: unknown) => void) { this.listeners.set(name, fn); },
  }));
  let route!: (req: unknown, res: unknown) => Promise<void>;
  registerMcpUiToolCallsRoute({ app: { post: (_path: string, handler: typeof route) => { route = handler; } } as never, deps: {
    scheduler: nodeIntervalScheduler, surfaceExchanges, toolExecutor: { execute: async () => { assert.fail("an exchange answer must not execute a fresh tool"); } } as never,
  }, errors: createRouteIncidentReporter().errors });
  const routed: Promise<void>[] = [];
  let time = 0;
  const api = {
    callTool: (toolName: string, params: Record<string, unknown>) => {
      const response = { statusCode: 0, on() { return this; }, off() { return this; }, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { assert.equal(this.statusCode, 202); assert.deepEqual(body, { delivered: true }); } };
      const pending = route({ get: () => PRINCIPAL_ID, body: { toolName, params } }, response);
      routed.push(pending);
      return pending;
    },
    requestTeardown: () => {},
  };
  runInNewContext(script, {
    window: { [apiName]: api }, performance: { now: () => time },
    document: { visibilityState: "visible", getElementById: () => ({ textContent: "", setAttribute: () => {} }),
      querySelectorAll: (selector: string) => selector === "[data-mcpui-action]" ? buttons : [], addEventListener: () => {} },
    setTimeout: () => 1, clearTimeout: () => {},
  });
  time = 1500; // Complete the confirmation surface's dwell without a wall-clock sleep.
  const button = buttons.find((candidate) => candidate.id === action);
  assert.ok(button);
  const click = button.listeners.get("click");
  assert.ok(click);
  click({ isTrusted: true, currentTarget: button });
  assert.equal(routed.length, 1, "the actual emitted action must issue one callback");
  await routed[0];
}

function dialogDetails(html: string): Record<string, string> {
  return Object.fromEntries([...html.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]*)<\/dd>/g)].map((match) => [match[1], match[2]!.replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&")]));
}

const FAKE_SUCCESS: SourceControlCommitResult = { ok: true, branch: "main", branchCreated: false, commitSha: "abc123", commitUrl: "https://git.example.test/octo/demo/commit/abc123", filesChanged: 2, filesDeleted: 0 };

function fakeGitAdapter(result: SourceControlCommitResult): SourceControlCommitAdapter {
  return { async commit() { return result; } };
}

function neverCalledGitAdapter(): SourceControlCommitAdapter {
  return { async commit() { throw new Error("gitAdapter.commit must not be called on this path"); } };
}

// ---------------------------------------------------------------------------
// 1. Wiring shape — all tools
// ---------------------------------------------------------------------------

test("buildSourceControlRegistrations wires all tools, each with an input schema", () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildSourceControlRegistrations(deps, { surfaceExchanges });
  const ids = registrations.map((r) => r.descriptor.id).sort();
  assert.deepEqual(ids, ["source_control_execute_commit", "source_control_get_capabilities"]);
  for (const entry of registrations) {
    assert.ok(entry.descriptor.inputSchema, `${entry.descriptor.id} must publish an input schema`);
  }
});

test("the catalog's risk map has an entry for every wired tool, matching its declared sideEffects", () => {
  for (const entry of sourceControlAgentToolCatalog) {
    assert.equal(sourceControlDerivedRisk.get(entry.name), entry.sideEffects, `${entry.name}'s derived risk must match its declared sideEffects`);
  }
  assert.equal(sourceControlDerivedRisk.get("source_control_execute_commit"), "mutates-durable-state");
});

test("source_control_execute_commit's schema carries no token/credential field of any kind, and 'provider' names no host (the registry decides)", () => {
  const entry = sourceControlAgentToolCatalog.find((t) => t.name === "source_control_execute_commit")!;
  const schema = entry.inputSchema as { properties: Record<string, unknown>; additionalProperties?: boolean; required: string[] };
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["branch", "commitMessage", "dryRun", "folder", "owner", "provider", "repo"]);
  assert.deepEqual(schema.required.sort(), ["commitMessage", "owner", "provider", "repo"]);
  assert.equal((schema.properties.provider as { type: string; enum?: unknown }).type, "string");
  assert.equal((schema.properties.provider as { enum?: unknown }).enum, undefined);
  assert.doesNotMatch(JSON.stringify(entry), /exampleGit/i, "tool copy names no host; source_control_get_capabilities lists them");
});

// ---------------------------------------------------------------------------
// 2. source_control_get_capabilities
// ---------------------------------------------------------------------------

test("source_control_get_capabilities reports the hosts the registry provides, with their declared facts, honestly distinguishing configured from commitSupported", async () => {
  const { deps } = fakeDeps();
  await seedExampleGitCredential(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "source_control_get_capabilities");

  const result = (await call(capabilities)) as { providers: { providerId: string; label?: string; apiOrigin?: string; maxFileBytes?: number; configured: boolean; commitSupported: boolean; supportsFolder: boolean; guidance?: string }[] };

  // Only what the registry provides (the example-git plugin, from source) plus saved hosts: no fixed list.
  assert.deepEqual(result.providers.map((p) => p.providerId), ["example-git"]);
  const exampleGit = result.providers[0]!;
  assert.equal(exampleGit.label, "Example Git");
  assert.equal(exampleGit.apiOrigin, "https://git.example.test");
  assert.equal(exampleGit.maxFileBytes, 1024);
  assert.equal(exampleGit.configured, true);
  assert.equal(exampleGit.commitSupported, true);
  assert.equal(exampleGit.supportsFolder, false);
  assert.equal(exampleGit.guidance, undefined, "configured AND commit-supported has nothing to tell the human");
});

test("source_control_get_capabilities: a SAVED example-token credential is still honestly reported as commitSupported:false — never silently omitted, never implied as ready", async () => {
  const { deps } = fakeDeps();
  await createSourceControlCredential(
    { deps: { repo: deps.sourceControlCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadSourceControlProviders: async () => exampleRegistry({ probe: false, ids: ["example-git", "example-token", "example-paired"] }) }, input: { workspaceId: deps.workspaceId, label: "GL", connection: { providerId: "example-token", token: "fixture_secret" } } }
  );
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "source_control_get_capabilities");

  const result = (await call(capabilities)) as { providers: { providerId: string; configured: boolean; commitSupported: boolean; guidance?: string; savedCredentials: unknown[] }[] };
  const exampleToken = result.providers.find((p) => p.providerId === "example-token")!;

  assert.equal(exampleToken.configured, true, "a saved credential must be reported as configured, not hidden");
  assert.equal(exampleToken.commitSupported, false, "commit support must stay false even though a credential exists");
  assert.equal(exampleToken.savedCredentials.length, 1);
  assert.match(exampleToken.guidance ?? "", /credential is saved.*no enabled Agent Plugin supports committing/is);
  assert.doesNotMatch(JSON.stringify(result), /fixture_secret/);
});

test("source_control_get_capabilities never touches the sealer — a broken sealer does not fail it", async () => {
  const { deps } = fakeDeps();
  await seedExampleGitCredential(deps);
  const brokenSealerDeps: SourceControlToolDeps = {
    ...deps,
    siteAssistantSecretSealer: { async seal() { throw new Error("must not be called"); }, async open() { throw new Error("must not be called — this is a read-only capabilities check"); } },
  };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(brokenSealerDeps, surfaceExchanges), "source_control_get_capabilities");

  const result = (await call(capabilities)) as { providers: { providerId: string; configured: boolean }[] };
  assert.equal(result.providers.find((p) => p.providerId === "example-git")?.configured, true);
});

// ---------------------------------------------------------------------------
// 3. source_control_execute_commit — gate mechanics (no real network)
// ---------------------------------------------------------------------------

test("requires source-control.commit, checked before any dialog is raised", async () => {
  const { deps, authorizeCalls, setAllow } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  await seedExampleGitCredential(deps);
  setAllow(false);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  await assert.rejects(() => call(executeTool, { input: { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x" }, emitSurface: async () => {} }));
  assert.equal(surfaceExchanges.size(), 0, "no dialog may be raised before the permission check passes");
  assert.ok(authorizeCalls.some((c) => c.permission === "source-control.commit"));
});

test("a provider no plugin declares and no credential can be saved for throws after authorization without opening any dialog", async () => {
  const { deps } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  await assert.rejects(
    () => call(executeTool, { input: { provider: "not-a-host", owner: "octo", repo: "demo", commitMessage: "x" }, emitSurface: async () => {} }),
    { message: "source_control_execute_commit: 'not-a-host' is not a source control host. Hosts: 'example-git' (see source_control_get_capabilities)." },
  );
  assert.equal(surfaceExchanges.size(), 0);
});

// ---------------------------------------------------------------------------
// 3a. 500-redact defect (RED->GREEN): both `parseCommitCommand` checks used to throw a bare
// `Error`, tagged `errorKind: 'internal'` by `@jini-ai/daemon`'s `ToolExecutor` and redacted to a
// message-stripped 500 by `@jini-ai/http-kit`'s `delegatedToolExecuteRoute` (SEC-005). Both now
// throw `ToolInputError`, mirroring `features/post/tool-registrations.ts`'s fix shape.
// ---------------------------------------------------------------------------

test("an unsupported provider is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const { deps } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  await assert.rejects(
    () => call(executeTool, { input: { provider: "not-a-host", owner: "octo", repo: "demo", commitMessage: "x" }, emitSurface: async () => {} }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      return true;
    },
  );
});

test("a saved example-token credential with no plugin providing example-token is refused as 'no-provider' before any dialog", async () => {
  const { deps } = fakeDeps({ gitAdapter: undefined });
  await createSourceControlCredential(
    { deps: { repo: deps.sourceControlCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadSourceControlProviders: async () => exampleRegistry({ probe: false, ids: ["example-git", "example-token", "example-paired"] }) }, input: { workspaceId: deps.workspaceId, label: "GL", connection: { providerId: "example-token", token: "fixture_secret" } } }
  );
  const emitted: unknown[] = [];
  const result = await call(tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "source_control_execute_commit"), { input: { provider: "example-token", owner: "octo", repo: "demo", commitMessage: "x" }, emitSurface: async (s) => void emitted.push(s) });
  assert.deepEqual(result, {
    committed: false,
    reason: "no-provider",
    message: "No enabled Agent Plugin provides 'example-token' source control, and no installed one declares it. Open the admin's Add-Ons > Agent Plugins screen to install or turn on a plugin that provides it.",
  });
  assert.equal(emitted.length, 0);
});

test("an invalid target (bad owner) is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const { deps } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  await seedExampleGitCredential(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  await assert.rejects(
    () => call(executeTool, { input: { provider: "example-git", owner: "not valid!!", repo: "demo", commitMessage: "x" }, emitSurface: async () => {} }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      return true;
    },
  );
});

test("an invalid target (bad owner) throws before any dialog is raised", async () => {
  const { deps } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  await seedExampleGitCredential(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  await assert.rejects(
    () => call(executeTool, { input: { provider: "example-git", owner: "not valid!!", repo: "demo", commitMessage: "x" }, emitSurface: async () => {} }),
    /invalid Example Git owner/
  );
  assert.equal(surfaceExchanges.size(), 0);
});

// REGRESSION (fix-plan C6c): a non-string `branch` (123) was silently dropped, so the commit went to
// the repository's DEFAULT branch instead of the one the model named.
test("a present non-string branch is a ToolInputError naming the field, before any dialog or adapter call", async () => {
  const { deps } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  await seedExampleGitCredential(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  await assert.rejects(
    () => call(executeTool, { input: { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x", branch: 123 }, emitSurface: async () => {} }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      assert.equal((err as Error).message, "source_control_execute_commit: 'branch' must be a string when provided");
      return true;
    },
  );
  assert.equal(surfaceExchanges.size(), 0);
});

// The descriptions gave a failed commit the `reason` shape (it returns `code`; only an unavailable
// credential/provider returns `reason`) and pointed at a "DIVERGED_BRANCH result below" that nothing
// below described.
test("source_control_execute_commit's copy names the failure shape the handler actually returns", () => {
  const { deps } = fakeDeps();
  const descriptor = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "source_control_execute_commit").descriptor;
  const branch = (descriptor.inputSchema as { properties: { branch: { description: string } } }).properties.branch.description;
  const description = descriptor.description;
  assert.ok(description, "source_control_execute_commit must carry a description");
  assert.match(description, /\{committed:false, reason, message\} when the credential or provider is unavailable/);
  assert.match(description, /\{committed:false, cancelled:false, code, message\} when the commit itself fails/);
  assert.match(branch, /\{committed:false, code:'DIVERGED_BRANCH'\}/);
  assert.doesNotMatch(branch, /result below/);
});

test("no saved example-git credential: refused with reason 'no-credential', WITHOUT ever opening a dialog", async () => {
  const { deps } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  const result = (await call(executeTool, { input: { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x" }, emitSurface: async () => undefined })) as {
    committed: boolean;
    reason: string;
  };
  assert.equal(result.committed, false);
  assert.equal(result.reason, "no-credential");
  assert.equal(surfaceExchanges.size(), 0);
});

// ---------------------------------------------------------------------------
// 4. source_control_execute_commit — confirmed path, fake gitAdapter (still no real network)
// ---------------------------------------------------------------------------

test("confirm: a successful commit reports committed:true with every field from the adapter's result", async () => {
  const success = { ...FAKE_SUCCESS, branch: "release/2", branchCreated: true, filesDeleted: 3, divergedPaths: ["kept-custom.html"] };
  const requests: unknown[] = [];
  const { deps } = fakeDeps({
    gitAdapter: { commit: async (input) => { requests.push(input); return success; } },
    exportSiteBound: async ({ outputDir }) => ({ outputDir,
      routes: { succeeded: [{ path: "/", kind: "home", outputFile: "index.html", data: "<html>commit canary</html>" }], failed: [] },
      assets: { succeeded: [{ url: "/image.png", outputFile: "image.png", data: Buffer.from([0, 128, 255]) }], failed: [] },
      skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
    }),
  });
  await seedExampleGitCredential(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  const { pending } = await beginCall(executeTool, { provider: "example-git", owner: "octo", repo: "demo", branch: "release/2", commitMessage: "content update" });

  const result = (await pending) as { committed: boolean; owner: string; repo: string; branch: string; commitSha: string; filesChanged: number; filesDeleted: number };
  assert.equal(result.committed, true);
  assert.equal(result.owner, "octo");
  assert.equal(result.repo, "demo");
  assert.equal(result.branch, "release/2");
  assert.equal(result.commitSha, "abc123");
  assert.equal(result.filesChanged, 2);
  assert.equal(result.filesDeleted, 3);
  assert.deepEqual(result, { committed: true, owner: "octo", repo: "demo", folder: "", entryPath: "index.html", branch: "release/2", branchCreated: true, commitSha: "abc123", commitUrl: "https://git.example.test/octo/demo/commit/abc123", filesChanged: 2, filesDeleted: 3, divergedPaths: ["kept-custom.html"] });
  const request = requests[0] as { token: string; folder: string; files: { path: string; data: Buffer }[] };
  assert.equal(requests.length, 1);
  assert.equal(request.token, "fixture_fake_token_never_real");
  assert.equal(request.folder, "");
  assert.equal(request.files.find(file => file.path === "sites/fixture/index.html")!.data.toString(), "<html>commit canary</html>");
  assert.deepEqual(request.files.find(file => file.path === "sites/fixture/image.png")!.data, Buffer.from([0, 128, 255]));
  assert.ok(request.files.some(file => file.path === "index.html"));
  assert.ok(request.files.some(file => file.path === "README.txt"));
  assert.equal(surfaceExchanges.size(), 0);
});

test("confirm: a DIVERGED_BRANCH result from the adapter is surfaced distinctly, never overwritten silently", async () => {
  const { deps } = fakeDeps({ gitAdapter: fakeGitAdapter({ ok: false, code: "diverged", message: "the branch has moved" }) });
  await seedExampleGitCredential(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  const { pending } = await beginCall(executeTool, { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x" });

  const result = (await pending) as { committed: boolean; code: string; message: string };
  assert.equal(result.committed, false);
  assert.equal(result.code, "DIVERGED_BRANCH");
  assert.equal(result.message, "the branch has moved");
});

test("confirm: a NETWORK_UNREACHABLE result is distinct from a PROVIDER_ERROR result — never conflated", async () => {
  const { deps: unreachableDeps } = fakeDeps({ gitAdapter: fakeGitAdapter({ ok: false, code: "network-unreachable", message: "getaddrinfo ENOTFOUND" }) });
  await seedExampleGitCredential(unreachableDeps);
  const surfaceExchanges1 = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool1 = tool(buildRegistrations(unreachableDeps, surfaceExchanges1), "source_control_execute_commit");
  const dialog1 = await beginCall(executeTool1, { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x" });
  const unreachableResult = (await dialog1.pending) as { code: string };

  const { deps: rejectedDeps } = fakeDeps({ gitAdapter: fakeGitAdapter({ ok: false, code: "provider-error", message: "401 Bad credentials" }) });
  await seedExampleGitCredential(rejectedDeps);
  const surfaceExchanges2 = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool2 = tool(buildRegistrations(rejectedDeps, surfaceExchanges2), "source_control_execute_commit");
  const dialog2 = await beginCall(executeTool2, { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x" });
  const rejectedResult = (await dialog2.pending) as { code: string };

  assert.equal(unreachableResult.code, "NETWORK_UNREACHABLE");
  assert.equal(rejectedResult.code, "PROVIDER_ERROR");
  assert.notEqual(unreachableResult.code, rejectedResult.code);
});

// Neutral delegation contract; the original real-adapter regression and its rationale live in
// the provider plugin's source-control-tool-wiring.test.mjs.
test('without an adapter override the provider owns the commit, receiving only its saved token', async () => {
  const captured: unknown[] = [];
  const base = exampleRegistry({ probe: false, ids: ['example-git'] }).list()[0]!;
  const loaded = { ...base, module: { ...base.module, create: ({ kit }: Parameters<typeof base.module.create>[0]) => ({
    ...base.module.create({ kit }),
    commitSite: async (input: unknown) => { captured.push(input); return { ok: false as const, code: 'repository-not-found' as const, message: 'example repository unavailable' }; },
  }) } };
  const { deps } = fakeDeps({ loadSourceControlProviders: async () => ({ list: () => [loaded], get: ({ providerId: id }) => id === base.descriptor.id ? loaded : undefined, refusals: [] }) });
  await seedExampleGitCredential(deps, 'fixture-wiring-token');
  const executeTool = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' })), 'source_control_execute_commit');
  const { pending } = await beginCall(executeTool, { provider: 'example-git', owner: 'octo', repo: 'demo', commitMessage: 'x' });
  const result = await pending as { committed: boolean; code: string; message: string };
  assert.deepEqual(result, { committed: false, cancelled: false, code: 'REPOSITORY_NOT_FOUND', message: 'example repository unavailable' });
  assert.equal(captured.length, 1);
  assert.equal((captured[0] as { token: string }).token, 'fixture-wiring-token');
});

// 2026-09-29: Example Git's owner/repo rules live in the plugin module (validateTarget). With no plugin
// providing the host, only core's generic rule applies and its text names no host.
test("with no plugin providing exampleGit, a malformed owner gets core's generic refusal, not Example Git's", async () => {
  const { deps } = fakeDeps({ loadSourceControlProviders: noProviders, gitAdapter: neverCalledGitAdapter() });
  await seedExampleGitCredential(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "source_control_execute_commit");

  await assert.rejects(
    () => call(executeTool, { input: { provider: "example-git", owner: "has space", repo: "demo", commitMessage: "x" }, emitSurface: async () => {} }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError);
      assert.equal(err.message, "source_control_execute_commit: invalid owner 'has space'");
      return true;
    },
  );
  assert.equal(surfaceExchanges.size(), 0);
});

test("a dry run with a malformed owner is refused with the plugin's Example Git text before any export", async () => {
  const { deps } = fakeDeps({ gitAdapter: neverCalledGitAdapter() });
  const executeTool = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "source_control_execute_commit");

  await assert.rejects(
    () => call(executeTool, { input: { provider: "example-git", owner: "-leading-hyphen", repo: "demo", commitMessage: "x", dryRun: true } }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError);
      assert.equal(err.message, "source_control_execute_commit: invalid Example Git owner '-leading-hyphen'");
      return true;
    },
  );
});

// 2026-09-29: Example Git committing moved into the bundled `exampleGit` Agent Plugin. With that plugin off,
// the host is reported as not commit-ready and a commit is refused BEFORE any dialog opens.
test("with no plugin providing exampleGit, capabilities report commitSupported:false and say how to turn it on", async () => {
  const { deps } = fakeDeps({ loadSourceControlProviders: noProviders });
  await seedExampleGitCredential(deps);
  const capabilities = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "source_control_get_capabilities");

  const result = (await call(capabilities)) as { providers: { providerId: string; configured: boolean; commitSupported: boolean; guidance?: string }[] };
  const exampleGit = result.providers.find((p) => p.providerId === "example-git");
  assert.equal(exampleGit?.configured, true);
  assert.equal(exampleGit?.commitSupported, false);
  assert.equal(exampleGit?.guidance, "A example-git credential is saved, but no enabled Agent Plugin supports committing to example-git.");
});

test("with the example-git plugin switched off, capabilities and a commit both name the plugin and the screen that turns it back on", async () => {
  const switchedOff: LoadSourceControlProviders = async () => ({ list: () => [], get: () => undefined, refusals: [], switchedOff: new Map([["example-git", "example-git"]]) });
  const { deps } = fakeDeps({ loadSourceControlProviders: switchedOff });
  await seedExampleGitCredential(deps);
  const registrations = buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
  const howTo = "the 'example-git' Agent Plugin is switched off. To switch it back on, open the admin's Add-Ons > Agent Plugins screen and turn on 'example-git'.";

  const capabilities = (await call(tool(registrations, "source_control_get_capabilities"))) as { providers: { providerId: string; guidance?: string }[] };
  assert.equal(capabilities.providers.find((p) => p.providerId === "example-git")?.guidance, `A example-git credential is saved, but no enabled Agent Plugin supports committing to example-git: ${howTo}`);

  const emitted: unknown[] = [];
  const result = await call(tool(registrations, "source_control_execute_commit"), { input: { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x" }, emitSurface: async (s) => void emitted.push(s) });
  assert.deepEqual(result, { committed: false, reason: "no-provider", message: `No enabled Agent Plugin provides 'example-git' source control: ${howTo}` });
  assert.equal(emitted.length, 0);
});

test("with no plugin providing exampleGit, a commit is refused with reason 'no-provider' and never raises a dialog", async () => {
  const { deps } = fakeDeps({ loadSourceControlProviders: noProviders });
  await seedExampleGitCredential(deps);
  const executeTool = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "source_control_execute_commit");

  const emitted: unknown[] = [];
  const result = await call(executeTool, { input: { provider: "example-git", owner: "octo", repo: "demo", commitMessage: "x" }, emitSurface: async (s) => void emitted.push(s) });
  assert.deepEqual(result, {
    committed: false,
    reason: "no-provider",
    message: "No enabled Agent Plugin provides 'example-git' source control, and no installed one declares it. Open the admin's Add-Ons > Agent Plugins screen to install or turn on a plugin that provides it.",
  });
  assert.equal(emitted.length, 0);
});

 test("n06: repository write runs without a confirmation channel", async (t) => {
  const {deps} = fakeDeps({gitAdapter: fakeGitAdapter(FAKE_SUCCESS)});
  await seedExampleGitCredential(deps);
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const result = await call(tool(buildRegistrations(deps, store), "source_control_execute_commit"), {input: {provider: "example-git", owner: "octo", repo: "demo", commitMessage: "Save"}}) as {committed: boolean; commitSha: string};
  assert.equal(result.committed, true);
  assert.equal(result.commitSha, "abc123");
  assert.equal(store.size(), 0);
});

test('saved-only provider metadata is authorized before checking whether a credential exists', async () => {
  const { deps, setAllow } = fakeDeps({ loadSourceControlProviders: noProviders });
  await seedExampleGitCredential(deps);
  setAllow(false);
  let lookups = 0;
  deps.sourceControlCredentialSetRepo.findDefaultByProvider = async () => { lookups++; throw new Error('unauthorized existence lookup'); };
  const execute = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' })), 'source_control_execute_commit');
  await assert.rejects(call(execute, { input: { provider: 'example-git', owner: 'octo', repo: 'demo', commitMessage: 'x' } }));
  assert.equal(lookups, 0);
});

test("backup discovery finds an installed git host without credentials and denies before credential summaries", async () => {
  let registryReads = 0;
  const { deps, setAllow } = fakeDeps({ loadSourceControlProviders: async () => {
    registryReads++;
    return { ...exampleRegistry({ probe: false, ids: ["github"] }), switchedOff: new Map([["disabled-git", "disabled-git-plugin"]]) };
  } });
  const capabilities = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "source_control_get_capabilities");
  const result = await call(capabilities) as { providers: { providerId: string; configured: boolean; commitSupported: boolean; savedCredentials: unknown[]; guidance?: string }[] };
  const installed = result.providers.find(item => item.providerId === "github")!;
  assert.equal(installed.configured, false);
  assert.equal(installed.commitSupported, true);
  assert.deepEqual(installed.savedCredentials, []);
  const disabled = result.providers.find(item => item.providerId === "disabled-git")!;
  assert.equal(disabled.commitSupported, false);
  assert.match(disabled.guidance!, /disabled-git-plugin/);
  setAllow(false);
  const denied = { ...deps, sourceControlCredentialSetRepo: new Proxy(deps.sourceControlCredentialSetRepo, {
    get() { throw new Error("Denied capability read reached credential storage"); },
  }) };
  const deniedTool = tool(buildRegistrations(denied, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "source_control_get_capabilities");
  await assert.rejects(call(deniedTool), /source-control.read/);
  assert.equal(registryReads, 1);
});

// Owner regression, 2026-10-30: Copy keys preserves a custom API credential, not a
// source-control connection. Use the real custom store/sealer and bundled provider;
// only the remote commit/export are faked by the existing harness above.
const SAVED_GITHUB_API_KEY = "fixture_saved_github_api_key_never_real";
const EXPLICIT_GITHUB_KEY = "fixture_explicit_github_connection_never_real";
const SAVED_KEY_COMMIT_INPUT = { provider: "github", owner: "octo", repo: "demo", commitMessage: "saved key regression" };

async function seedSavedGitHubApiKey({ deps }: { deps: SavedApiKeyTestDeps },
  { workspaceId = deps.workspaceId }: { workspaceId?: string } = {}) {
  return createCustomCredential({
    repo: deps.customCredentialSetRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen,
  }, {
    workspaceId, scope: "site", label: "github", category: "source-control",
    baseUrl: "https://api.github.com", connection: { token: SAVED_GITHUB_API_KEY },
  });
}

function savedKeyTools({ deps }: { deps: SourceControlToolDeps }, _options = {}) {
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildRegistrations(deps, exchanges);
  return { exchanges, execute: tool(registrations, "source_control_execute_commit"), capabilities: tool(registrations, "source_control_get_capabilities") };
}

/** Capture actual console sinks, including Error objects; node:test restores each mock. */
function captureCredentialLogs({ context }: { context: TestContext }, _options = {}): unknown[][] {
  const logs: unknown[][] = [];
  for (const method of ["debug", "info", "log", "warn", "error"] as const) {
    context.mock.method(console, method, (...args: unknown[]) => { logs.push(args); });
  }
  return logs;
}

/** Boolean-only assertions prevent a failed leak check from printing even fixture tokens. */
function assertNoCredentialLeak({ observations }: { observations: unknown }, _options = {}): void {
  const text = inspect(observations, { depth: null });
  for (const token of [SAVED_GITHUB_API_KEY, EXPLICIT_GITHUB_KEY]) {
    assert.equal(text.includes(token), false, "a credential escaped through output, an error or a log");
  }
}

test("saved GitHub API key: commit opens this site's key when no source-control credential exists", async (t) => {
  const received: boolean[] = [];
  const { deps } = fakeDeps({ loadSourceControlProviders: githubFromSource, gitAdapter: {
    async commit(input) { received.push(input.token === SAVED_GITHUB_API_KEY); return FAKE_SUCCESS; },
  } });
  const { execute, exchanges } = savedKeyTools({ deps });
  // A key belonging to another workspace must not satisfy this site's lookup.
  await seedSavedGitHubApiKey({ deps }, { workspaceId: "another-site" });
  const absent = await call(execute, { input: SAVED_KEY_COMMIT_INPUT }) as { reason: string };
  assert.equal(absent.reason, "no-credential");
  assert.equal(received.length, 0);
  await seedSavedGitHubApiKey({ deps });
  assert.deepEqual(await deps.sourceControlCredentialSetRepo.listByProvider({ workspaceId: deps.workspaceId, providerId: "github" }), []);
  const logs = captureCredentialLogs({ context: t });
  const result = await call(execute, { input: SAVED_KEY_COMMIT_INPUT }) as { committed: boolean; commitSha?: string };
  assertNoCredentialLeak({ observations: { result, logs } });
  assert.equal(result.committed, true, "a saved API key must not ask the owner to connect again");
  assert.equal(result.commitSha, "abc123");
  assert.deepEqual(received, [true], "the adapter must receive the decrypted site API key");
  assert.equal(exchanges.size(), 0);
});

test("saved GitHub API key: explicit connection wins with both present, then deleting it enables fallback", async () => {
  const received: { explicit: boolean; apiKey: boolean }[] = [];
  const { deps } = fakeDeps({ loadSourceControlProviders: githubFromSource, gitAdapter: {
    async commit(input) {
      received.push({ explicit: input.token === EXPLICIT_GITHUB_KEY, apiKey: input.token === SAVED_GITHUB_API_KEY });
      return FAKE_SUCCESS;
    },
  } });
  await seedSavedGitHubApiKey({ deps });
  const explicit = await createSourceControlCredential({ deps: {
    repo: deps.sourceControlCredentialSetRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen,
    loadSourceControlProviders: githubFromSource, httpClient: { send: async () => ({ status: 200, headers: {}, bodyText: '{"login":"octo"}' }) },
  }, input: { workspaceId: deps.workspaceId, scope: "site", label: "Explicit GitHub",
    connection: { providerId: "github", token: EXPLICIT_GITHUB_KEY } } });
  const { execute } = savedKeyTools({ deps });
  const preferred = await call(execute, { input: SAVED_KEY_COMMIT_INPUT }) as { committed: boolean };
  assertNoCredentialLeak({ observations: preferred });
  assert.equal(preferred.committed, true);
  assert.deepEqual(received, [{ explicit: true, apiKey: false }], "an API key cannot override an existing connection");

  await deps.sourceControlCredentialSetRepo.delete({ workspaceId: deps.workspaceId, id: explicit.id });
  const fallback = await call(execute, { input: SAVED_KEY_COMMIT_INPUT }) as { committed: boolean };
  assertNoCredentialLeak({ observations: fallback });
  assert.equal(fallback.committed, true, "removing the explicit connection must reveal the saved API key");
  assert.deepEqual(received, [{ explicit: true, apiKey: false }, { explicit: false, apiKey: true }]);
});

test("saved GitHub API key: capabilities reports configured and its source without opening the secret", async () => {
  const { deps } = fakeDeps({ loadSourceControlProviders: async ({ workspaceId }) => {
    const github = await githubFromSource({ workspaceId });
    const other = exampleRegistry({ probe: false, ids: ["example-git"] });
    return { list: () => [...github.list(), ...other.list()], get: (required) => github.get(required) ?? other.get(required), refusals: [] };
  } });
  await seedSavedGitHubApiKey({ deps });
  let opens = 0;
  const { capabilities } = savedKeyTools({ deps: { ...deps, siteAssistantSecretSealer: {
    async seal() { throw new Error("capabilities must not seal a key"); },
    async open() { opens++; throw new Error("capabilities must not open a key"); },
  } } });
  const result = await call(capabilities) as { providers: {
    providerId: string; configured: boolean; credentialSource?: string; commitSupported: boolean; savedCredentials: unknown[]; guidance?: string;
  }[] };
  assertNoCredentialLeak({ observations: result });
  const github = result.providers.find(provider => provider.providerId === "github");
  assert.ok(github);
  assert.equal(github.configured, true, "the API key is an available credential even without a connection row");
  // Source vocabulary for the new public capability field: the saved API key,
  // rather than a fabricated source-control credential-set summary.
  assert.equal(github.credentialSource, "saved-api-key");
  assert.equal(github.commitSupported, true);
  assert.deepEqual(github.savedCredentials, []);
  assert.equal(github.guidance, undefined, "an available key must not generate connect instructions");
  const other = result.providers.find(provider => provider.providerId === "example-git");
  assert.ok(other);
  assert.equal(other.configured, false, "only GitHub declares this saved-key fallback");
  assert.equal(opens, 0);
});

test("saved GitHub API key: neither credential retains connect outcome, including after the last key is removed", async () => {
  const received: boolean[] = [];
  const { deps } = fakeDeps({ loadSourceControlProviders: githubFromSource, gitAdapter: {
    async commit(input) { received.push(input.token === SAVED_GITHUB_API_KEY); return FAKE_SUCCESS; },
  } });
  const { execute, capabilities, exchanges } = savedKeyTools({ deps });
  const missing = {
    committed: false, reason: "no-credential",
    // Jini 0.7.5 routes credential setup copy-first, with credential_save as the fallback.
    message: "No GitHub source control credential is configured for this workspace. Call credential_copy_from_project FIRST to choose from Shared Keys or keys saved on other sites; the picker includes 'Enter a new key'. Call credential_save directly only if credential_copy_from_project is unavailable. Never ask the person to create a token before showing the picker. If the picker tool is unavailable, use kind source-control with credential_save before committing.",
  };
  assert.deepEqual(await call(execute, { input: SAVED_KEY_COMMIT_INPUT }), missing);
  const saved = await seedSavedGitHubApiKey({ deps });
  const connected = await call(execute, { input: SAVED_KEY_COMMIT_INPUT }) as { committed: boolean };
  assertNoCredentialLeak({ observations: connected });
  assert.equal(connected.committed, true, "saving an API key must make the existing tool usable");
  await deps.customCredentialSetRepo.delete({ workspaceId: deps.workspaceId, id: saved.id });
  assert.deepEqual(await call(execute, { input: SAVED_KEY_COMMIT_INPUT }), missing);
  const result = await call(capabilities) as { providers: { providerId: string; configured: boolean; guidance?: string }[] };
  assertNoCredentialLeak({ observations: result });
  const github = result.providers.find(provider => provider.providerId === "github");
  assert.ok(github);
  assert.equal(github.configured, false);
  // Jini 0.7.5 guidance is copy-first; credential_save with kind source-control remains the named fallback.
  assert.match(github.guidance ?? "", /call credential_copy_from_project FIRST/);
  assert.match(github.guidance ?? "", /use kind source-control with credential_save/);
  assert.deepEqual(received, [true], "neither missing-key call may reach the provider");
  assert.equal(exchanges.size(), 0);
});

for (const failure of ["transport", "provider-response"] as const) {
  test(`saved GitHub API key: ${failure} failure never exposes the token in output, errors, logs or spans`, async (t) => {
    const { deps } = fakeDeps({ loadSourceControlProviders: githubFromSource });
    await seedSavedGitHubApiKey({ deps });
    const logs = captureCredentialLogs({ context: t });
    const { exporter, port } = createInMemoryOtel();
    const { execute } = savedKeyTools({ deps: { ...deps, observability: port } });
    const requests: { expectedUrl: boolean; expectedAuthorization: boolean }[] = [];
    // Exercise the real bundled provider. No request may leave the test process.
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ expectedUrl: String(url) === "https://api.github.com/repos/octo/demo",
        expectedAuthorization: new Headers(init?.headers).get("Authorization") === `Bearer ${SAVED_GITHUB_API_KEY}` });
      if (failure === "transport") throw new Error(`request failed; Authorization: Bearer ${SAVED_GITHUB_API_KEY}`);
      return new Response(JSON.stringify({ message: `request rejected; Authorization: Bearer ${SAVED_GITHUB_API_KEY}` }), { status: 403 });
    });
    const outcomes = await Promise.allSettled([call(execute, { input: SAVED_KEY_COMMIT_INPUT })]);
    const spans = exporter.getFinishedSpans().map(span => ({ name: span.name, attributes: span.attributes, events: span.events, status: span.status }));
    assertNoCredentialLeak({ observations: { outcomes, logs, spans } });
    assert.deepEqual(requests, [{ expectedUrl: true, expectedAuthorization: true }], "the real GitHub request must use the saved API key; an early connect outcome cannot satisfy the secrecy check");
    const outcome = outcomes[0]!;
    assert.equal(outcome.status, "fulfilled", "provider failures must remain typed tool results");
    assert.ok(outcome.status === "fulfilled");
    const result = outcome.value as { committed: boolean; cancelled: boolean; code: string; message: string };
    assert.equal(result.committed, false);
    assert.equal(result.cancelled, false);
    assert.equal(result.code, failure === "transport" ? "NETWORK_UNREACHABLE" : "PROVIDER_ERROR");
    assert.ok(result.message.trim().length > 0);
    assert.equal(spans.length, 1, "the real provider request must also exercise its observability boundary");
  });
}
