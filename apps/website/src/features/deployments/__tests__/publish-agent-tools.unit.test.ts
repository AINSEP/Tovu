import { deferred } from "../../../contracts/core/deferred.js";
import { resolvePublishHistoryListLimit } from '@tovu/contracts/publish-history-list-limit';
import { delegatedToolErrorDisclosure } from "../../../assistant/tool-recovery-preset.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { credentialSaveFixtureInput, credentialSaveFixtureRegistrations } from "../../../__tests__/support/credential-save.js";
import { deploymentRefusal } from "#src/contracts/core/consent-refusal";
import { buildCredentialSaveRegistrations, credentialSaveCatalog } from "../../custom-credentials/credential-save-tool.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { publishJobRecoveryMessage, type DeployFile, type DeployPublishInput, type DeployPublishResult, type DeployTarget } from "@jini-ai/devops/deploy";
import { ToolInputError, type SurfaceEmitter, type SurfaceEmission, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { SURFACE_DISMISSED_PARAM, SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import type { VendorCredentialSetRecord, VendorCredentialSetRepoPort } from "@jini-ai/core/contracts/site/vendor-credentials";
import { InMemoryPublishCredentialVerificationCache } from "@jini-ai/devops/deploy/site/static-publish/verify";
import { InMemoryPublishHistoryStore } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { type PublishCredentialSource } from "@jini-ai/devops/deploy/site/static-publish/types";
// Seeds vendor rows the way another feature (the vendor store) writes them.
import { createPublishCredential, resolveForPublish } from "../publish-credentials/store.js";
import { InMemoryVendorCredentialSetRepo } from "#src/features/vendor-credentials/repo.memory";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { VendorCredentialSetVaultRepo } from "#src/features/vendor-credentials/vault-adapter";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { createCustomCredential } from "#src/features/custom-credentials/store";
import { CustomCredentialVaultRepo } from "#src/features/custom-credentials/vault-repo";
import { attachedOnlyVault } from "@jini-ai/user-management/project-keys/attached-vault";
import { projectKeyCreateVault } from "@jini-ai/user-management/project-keys/create-vault";
import { createProjectKeys } from "#src/features/project-keys/host-bindings";
import { fakeAttachments } from "#src/features/project-keys/__tests__/helpers";

import type { DeployTargetInspection, DeployTargetRegistry, LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";
import { loadBundledDeployTargets } from "../deploy-targets/__tests__/bundled-deploy-targets.fixture.js";
import { buildPublishHostCredentialHandler, buildStaticPublishRegistrations, staticPublishAgentToolCatalog } from "../publish-agent-tools.js";
import { staticPublishDerivedRisk } from "@jini-ai/devops/deploy/site/publish-agent-tools";
import { type StaticPublishToolDeps } from "#src/features/deployments/publish-tool-deps";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { attachedVaultPolicy, createVaultPolicy } from "#src/features/project-keys/vault-policy";


/**
 * @file `publish-agent-tools.ts` wiring proof, rewritten for the 2026-08-15 change that wired
 * `deployment_execute_static_publish` and added `deployment_get_static_publish_capabilities` (both
 * were previously either unwired or nonexistent — see this file's previous revision in git history for
 * what it certified before).
 *
 * Publishing runs immediately after permission, readiness and config checks. The publish adapter
 * reports the provider outcome through the same call; credential forms still use held exchanges.
 * Handler tests inject only the export and provider seams. The separate real-export test binds
 * loopback and runs only when TOVU_G3_REAL_EXPORT=1, retaining its body/base-path assertions.
 */

const WORKSPACE_ID_FALLBACK = "ws-static-publish-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-08-15T00:00:00.000Z";

const publishOutputDir = mkdtempSync(path.join(tmpdir(), "tovu-publish-agent-tools-test-"));
test.after(() => rmSync(publishOutputDir, { recursive: true, force: true }));

/** Real hermetic `RouteDeps` (`createRouteDeps()`, the same fixture `adapter.unit.test.ts` and the
 *  sibling `deployments` integration test use — real, in-process, no external network), with
 *  `authorize` overridden and this file's own test-only `credentialSource`/`buildTarget` seams
 *  optionally set. Mirrors `agent-tools.delete-confirmation.test.ts`'s `fakeRouteDeps` shape.
 *  `publishOutputRootDir` is redirected to this file's own throwaway temp dir — `publishStaticSite`
 *  reads that `RouteDeps` field instead of `process.env.TOVU_PUBLISH_DIR` (adapter.ts no longer
 *  reads env vars at all), so overriding it keeps exporter artifacts off the checked-out repo.
 *  Normal handler tests use an injected export; the explicitly enabled port test uses the real one. */
/** This file's own deps object, which its tests re-point field by field before building registrations
 *  (the interface's `readonly` only binds the handlers that read it). `loadDeployTargets` is always set. */
type FakeStaticPublishToolDeps = { -readonly [K in keyof StaticPublishToolDeps]: StaticPublishToolDeps[K] } & Required<Pick<StaticPublishToolDeps, "loadDeployTargets">>;

function fakeDeps(
  options: {
    allow?: boolean;
    credentialSource?: PublishCredentialSource;
    buildTarget?: StaticPublishToolDeps["buildTarget"];
  } = {}
): { deps: FakeStaticPublishToolDeps; authorizeCalls: Record<string, unknown>[]; setAllow: (value: boolean) => void } {
  let allow = options.allow ?? true;
  const authorizeCalls: Record<string, unknown>[] = [];
  const base = createRouteDeps();

  const deps: FakeStaticPublishToolDeps = {
    ...base,
    // Consent has its own SQL/service tests; this fixture controls the deployment preflight port.
    siteConsent: { deploymentCheck: async () => null },
    exportSiteBound: async ({outputDir}) => ({outputDir, routes: {succeeded: [{path: "/", kind: "home", outputFile: "index.html", data: "<html>export fixture</html>"}], failed: []}, assets: {succeeded: [], failed: []}, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: []}),
    publishOutputRootDir: publishOutputDir,
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
    loadDeployTargets: loadBundledDeployTargets,
    // Saving now automatically verifies; the real provider modules still use this fake HTTP port.
    fetchFn: async () => new Response('{"message":"fixture auth rejection"}', { status: 401 }),
    ...(options.credentialSource ? { credentialSource: options.credentialSource } : {}),
    ...(options.buildTarget ? { buildTarget: options.buildTarget } : {}),
  };

  return { deps, authorizeCalls, setAllow: (value: boolean) => { allow = value; } };
}

const fixtureStatusTools = new WeakMap<ToolRegistration, ToolRegistration>();
const fixturePublishExchanges = new WeakMap<ToolRegistration, SurfaceExchangeStore>();

function buildRegistrations(deps: StaticPublishToolDeps, surfaceExchanges: SurfaceExchangeStore): Map<string, ToolRegistration> {
  const registrations = new Map(credentialSaveFixtureRegistrations({ registrations: buildStaticPublishRegistrations(deps, { surfaceExchanges }), adapters: { publishHost: buildPublishHostCredentialHandler({ deps, surfaces: { surfaceExchanges } }) } }).map((r) => [r.descriptor.id, r]));
  const execute = registrations.get("deployment_execute_static_publish");
  const status = registrations.get("deployment_get_static_publish_status");
  if (execute && status) { fixtureStatusTools.set(execute, status); fixturePublishExchanges.set(execute, surfaceExchanges); }
  return registrations;
}

function tool(registrations: Map<string, ToolRegistration>, id: string): ToolRegistration {
  const found = registrations.get(id);
  assert.ok(found, `expected '${id}' to be wired`);
  return found;
}

for (const allConfigured of [false, true])

test("capabilities recognize custom Vercel tokens without opening them or claiming verification", async () => {
  const { deps } = fakeDeps();
  deps.publishExecutionMode = "hosted-api-only";
  assert.ok(deps.vendorCredentialSetRepo.vault);
  const saved = await createCustomCredential({ repo: new CustomCredentialVaultRepo({ vault: deps.vendorCredentialSetRepo.vault }),
    sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen },
  { workspaceId: deps.workspaceId, label: "Production access", worksFor: ["vercel"], category: "general", baseUrl: "https://api.vercel.com", connection: { token: "synthetic-vercel-token" } });
  deps.siteAssistantSecretSealer = { seal: async () => { assert.fail("capabilities must not seal"); }, open: async () => { assert.fail("capabilities must not open"); } };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const result = await call(tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities")) as {
    providers: { providerId: string; credentialConfigured: boolean; credentialOrigin: string | null; ready: boolean; verified: string | null; savedCredentials: { id: string }[] }[];
  };
  const vercel = result.providers.find(provider => provider.providerId === "vercel")!;
  assert.equal(vercel.credentialConfigured, true);
  assert.equal(vercel.credentialOrigin, "saved");
  assert.equal(vercel.ready, false);
  assert.equal(vercel.verified, null);
  assert.deepEqual(vercel.savedCredentials.map(row => row.id), [saved.id]);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-vercel-token|sealed|ciphertext/);
});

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
    input: registration.descriptor.id === "credential_save" ? credentialSaveFixtureInput({ input: options.input, kind: "publish-host" }) : options.input,
    signal: options.signal ?? new AbortController().signal,
    ...(options.emitSurface ? { emitSurface: options.emitSurface } : {}),
  };
  return invokeFixtureHandler(registration, ctx);
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — the way the rendered iframe would
 *  (same technique `agent-tools.delete-confirmation.test.ts`'s `exchangeIdFromSurface` uses). */
function exchangeIdFromSurface(surface: unknown): string {
  const html = (surface as { payload: { resource: { resource: { text: string } } } }).payload.resource.resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

/** Bounded wait for a publish call to reach its park point: planning loads the deploy registry
 *  (async module imports) before the dialog is raised, so one `setImmediate` tick is not enough. */
async function untilParked(parked: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400 && !parked(); attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
}
async function beginCall(executeTool: ToolRegistration, input: Record<string, unknown>) {
  const emitted: unknown[] = [];
  return {pending: call(executeTool, {input, emitSurface: async s => void emitted.push(s)}), emitted};
}

/** Pulls a surface emission's rendered HTML text and its `ui://` URI — the shape both the
 *  confirmation and outcome resources share (`buildConfirmationSurface`/`buildOutcomeSurface`'s
 *  common `EmbeddedResource` wrapper). */
function surfaceHtmlAndUri(surface: unknown): { html: string; uri: string } {
  const resource = (surface as { payload: { resource: { resource: { text: string; uri: string } } } }).payload.resource.resource;
  return { html: resource.text, uri: resource.uri };
}

/** The outcome surface's own status region's `data-state` — NOT a plain substring search, because
 *  `document.ts`'s base stylesheet always emits `.mcpui-status[data-state="…"]` CSS rules for every
 *  known state regardless of which one this particular document is actually in, so a naive
 *  `html.includes('data-state="done"')` would pass on a document whose real status is "failed" just
 *  because the (irrelevant, unused) "done" CSS rule happens to be present in the shared stylesheet. */
function outcomeStatusState(html: string): string | null {
  const match = html.match(/id="mcpui-status"[^>]*\bdata-state="([^"]+)"/);
  return match ? match[1]! : null;
}

/** Records every `publish()` call's file set and returns a canned success result — never touches
 *  `fetch` (mirrors `static-publish/__tests__/adapter.unit.test.ts`'s identical helper). */
function fakeDeployTarget(captured: { value: DeployFile[] | null }, providerMetadata?: Record<string, unknown>): DeployTarget {
  return {
    id: "fake",
    async publish(input: DeployPublishInput): Promise<DeployPublishResult> {
      captured.value = input.files;
      return { targetId: "fake", url: "https://example.test/published", status: "ready", ...(providerMetadata !== undefined ? { providerMetadata } : {}) };
    },
    async checkReachability() {
      return { reachable: true, status: "ready" as const };
    },
  };
}

/** A `DeployTarget` whose `publish()` always rejects — proves a provider-side failure is surfaced as
 *  an actionable message, never a raw response body or a credential. */
function failingDeployTarget(message: string): DeployTarget {
  return {
    id: "failing",
    async publish() {
      throw new Error(message);
    },
    async checkReachability() {
      return { reachable: true, status: "ready" as const };
    },
  };
}

/** A saved `vendor_credential_sets` row for the capabilities tests; its unreadable seal proves
 * metadata remains readable when server-side hint unsealing fails. */
function vendorRow(fields: Pick<VendorCredentialSetRecord, "workspaceId" | "id" | "vendorId" | "label" | "isDefault"> & Partial<VendorCredentialSetRecord>): VendorCredentialSetRecord {
  return { sealed: { keyId: "fixture", ciphertext: "unreadable", nonce: "unreadable", alg: "aes-256-gcm" },
    tokenTail: "", accountLabel: null, createdAt: NOW, updatedAt: NOW, ...fields };
}

/** Seed through the existing adapter; only vault.list and the historical listByWorkspace read
 *  model are exposed. Every other method throws, so capabilities still prove they never reach
 *  beyond the read model (`describeCredential`/`listPublishCredentials`'s own contract). */
async function fakeCredentialRepo(records: readonly VendorCredentialSetRecord[]): Promise<VendorCredentialSetRepoPort & Pick<InMemoryVendorCredentialSetRepo, "credentialVault">> {
  const repo = new InMemoryVendorCredentialSetRepo({});
  for (const record of records) await repo.insert(record);
  return {
    // f82b172d6 (A04): every composed credential repo carries Tovu's vault binding; the stores open through it.
    credentialVault: repo.credentialVault,
    vault: new Proxy(repo.vault, { get(target, prop) {
      if (prop === "list") return target.list.bind(target);
      return () => { throw new Error("not used by this read-only test"); };
    } }),
    async insert() { throw new Error("not used by this test"); },
    async update() { throw new Error("not used by this test"); },
    async findById() { throw new Error("not used by this test"); },
    async findDefaultByVendor() { throw new Error("not used by this test"); },
    async listByVendor() { throw new Error("not used by this test"); },
    async listByWorkspace(input) { return records.filter((r) => r.workspaceId === input.workspaceId); },
    async delete() { throw new Error("not used by this test"); },
    async updateAccountLabel() { throw new Error("not used by this test"); },
    async updateAccountLabelIfRevision() { throw new Error("not used by this test"); },
  };
}

// ---------------------------------------------------------------------------
// 1. Wiring shape — four publish tools; credential_save is owned by the shared contributor.
// ---------------------------------------------------------------------------

test("buildStaticPublishRegistrations wires all five publish tools, each with an input schema", () => {
  const { deps } = fakeDeps({ credentialSource: { async resolve() { return { ok: false, reason: "n/a" }; }, async isConfigured() { return { configured: false, reason: "n/a" }; } } });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildStaticPublishRegistrations(deps, { surfaceExchanges });
  const ids = registrations.map((r) => r.descriptor.id).sort();
  assert.deepEqual(ids, [
    "deployment_execute_static_publish",
    "deployment_generate_bucket_hosting_setup",
    "deployment_get_static_publish_capabilities",
    "deployment_get_static_publish_status",
    "deployment_preview_static_publish",
  ]);
  for (const entry of registrations) {
    assert.ok(entry.descriptor.inputSchema, `${entry.descriptor.id} must publish an input schema`);
  }
});

test("the catalog's risk map has an entry for every wired tool, matching its declared sideEffects", () => {
  for (const entry of staticPublishAgentToolCatalog) {
    assert.equal(staticPublishDerivedRisk.get(entry.name), entry.sideEffects, `${entry.name}'s derived risk must match its declared sideEffects`);
  }
  assert.equal(staticPublishDerivedRisk.get("deployment_execute_static_publish"), "mutates-durable-state");
});

test("deployment_execute_static_publish's schema carries no token/credential field of any kind", () => {
  const entry = staticPublishAgentToolCatalog.find((t) => t.name === "deployment_execute_static_publish")!;
  const schema = entry.inputSchema as { properties: Record<string, unknown>; additionalProperties?: unknown; required: string[] };
  assert.deepEqual(schema.additionalProperties, { type: "string" }, "a host's config fields are top-level strings; the handler refuses any key its host does not declare");
  assert.deepEqual(Object.keys(schema.properties).sort(), ["credentialId", "projectName", "target"]);
  assert.deepEqual(schema.required.sort(), ["projectName", "target"]);
});

test("preview/execute schemas name no host: target is any id the capabilities tool lists, not a fixed enum", () => {
  for (const name of ["deployment_preview_static_publish", "deployment_execute_static_publish"]) {
    const entry = staticPublishAgentToolCatalog.find((t) => t.name === name)!;
    const target = (entry.inputSchema as { properties: { target: { enum?: unknown; description: string } } }).properties.target;
    assert.equal(target.enum, undefined, `${name}: no enum of host ids`);
    assert.match(target.description, /deployment_get_static_publish_capabilities/);
    assert.doesNotMatch(entry.description + target.description, /github|vercel|netlify|cloudflare/i, `${name}: host names live in the hosting plugins, not in core tool text`);
  }
});

test('preview/execute schemas provide concise approval field titles without dropping agent guidance', () => {
  for (const name of ['deployment_preview_static_publish', 'deployment_execute_static_publish']) {
    const entry = staticPublishAgentToolCatalog.find(tool => tool.name === name)!;
    const schema = entry.inputSchema as { properties: Record<string, { title?: string; description: string }> };
    assert.equal(schema.properties.projectName!.title, 'Project name');
    assert.equal(schema.properties.target!.title, 'Hosting provider');
    assert.equal(schema.properties.credentialId!.title, 'Saved connection');
    assert.match(schema.properties.projectName!.description, /preview|Human-facing/);
    assert.match(schema.properties.target!.description, /deployment_get_static_publish_capabilities/);
  }
});

test("deployment_preview_static_publish refuses a field its host does not declare (a credential can never ride in as config)", async () => {
  const { deps } = fakeDeps({ credentialSource: { async resolve() { throw new Error("must not be called"); }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } } });
  const preview = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "deployment_preview_static_publish");
  await assert.rejects(
    () => call(preview, { input: { target: "github-pages", owner: "octo", repo: "site", token: "ghp_secret" } }),
    (err: unknown) => err instanceof ToolInputError && err.message === "'token' is not a field of github-pages. It takes: owner, repo, branch."
  );
});

test("deployment_execute_static_publish refuses a field its host does not declare, before any dialog is raised", async () => {
  const { deps } = fakeDeps({ credentialSource: { async resolve() { throw new Error("must not be called"); }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } } });
  const execute = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "deployment_execute_static_publish");
  await assert.rejects(
    () => call(execute, { input: { target: "vercel", projectName: "p", owner: "octo" } }),
    (err: unknown) => err instanceof ToolInputError && err.message === "'owner' is not a field of vercel. It takes: teamId."
  );
});

// ---------------------------------------------------------------------------
// 2. deployment_preview_static_publish — unchanged behavior, adapted to the new deps/signature
// ---------------------------------------------------------------------------

test("deployment_preview_static_publish reports validity, computed base path, and credential presence — via isConfigured(), NEVER resolve()", async () => {
  let resolveCallCount = 0;
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() {
        resolveCallCount += 1;
        return { ok: true, basis: { kind: "env" as const }, token: "should-never-appear-in-output" };
      },
      async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
    },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");

  const result = (await call(preview, { input: { target: "github-pages", owner: "octo", repo: "my-site" } })) as Record<string, unknown>;

  assert.equal(result.valid, true);
  assert.equal(result.basePath, "/my-site");
  assert.equal(result.credentialsConfigured, true);
  assert.equal("willInjectNojekyll" in result, false, "the .nojekyll marker is the github-pages module's business");
  assert.doesNotMatch(JSON.stringify(result), /should-never-appear-in-output/);
  assert.equal(resolveCallCount, 0, "deployment_preview_static_publish must never call PublishCredentialSource.resolve()");
});

test("preview and execute use the chosen credential when two compatible keys have no default", async () => {
  const captured: { value: DeployFile[] | null } = { value: null };
  const usedTokens: string[] = [];
  const { deps } = fakeDeps({ buildTarget: (_config, credential) => {
    usedTokens.push(credential.token);
    return fakeDeployTarget(captured);
  } });
  deps.publishExecutionMode = "hosted-api-only";
  const writeDeps = { repo: deps.vendorCredentialSetRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadDeployTargets: deps.loadDeployTargets };
  const chosen = await createPublishCredential(writeDeps, { workspaceId: deps.workspaceId, label: "Chosen",
    connection: { providerId: "github-pages", token: "chosen-publish-token" }, isDefault: false });
  await createPublishCredential(writeDeps, { workspaceId: deps.workspaceId, label: "Other",
    connection: { providerId: "github-pages", token: "other-publish-token" }, isDefault: false });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildRegistrations(deps, surfaceExchanges);
  const input = { target: "github-pages", owner: "octo", repo: "demo", projectName: "demo" };
  const preview = tool(registrations, "deployment_preview_static_publish");
  assert.equal((await call(preview, { input }) as { credentialsConfigured: boolean }).credentialsConfigured, false);
  const selected = { ...input, credentialId: chosen.id };
  const ready = await call(preview, { input: selected }) as { credentialsConfigured: boolean };
  assert.equal(ready.credentialsConfigured, true);
  const result = await call(tool(registrations, "deployment_execute_static_publish"), { input: selected, emitSurface: async () => undefined }) as { published: boolean };
  assert.equal(result.published, true);
  assert.deepEqual(usedTokens, ["chosen-publish-token"]);
  assert.ok(captured.value?.length);
  assert.doesNotMatch(JSON.stringify({ ready, result }), /chosen-publish-token|other-publish-token/);
});

test("deployment_preview_static_publish reports invalid config and false credentials without throwing", async () => {
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { return { ok: false, reason: "GITHUB_TOKEN is not set" }; },
      async isConfigured() { return { configured: false, reason: "GITHUB_TOKEN is not set" }; },
    },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");

  const result = (await call(preview, { input: { target: "github-pages", owner: "not valid!!", repo: "demo" } })) as Record<string, unknown>;

  assert.equal(result.valid, false);
  assert.match(result.validationError as string, /invalid GitHub owner/);
  assert.equal(result.basePath, null);
  assert.equal(result.credentialsConfigured, false);
});

// ---------------------------------------------------------------------------
// 3. deployment_get_static_publish_capabilities — NEW
// ---------------------------------------------------------------------------

test("deployment_get_static_publish_capabilities's description forbids ever asking the user to paste a token into chat", () => {
  const entry = staticPublishAgentToolCatalog.find((t) => t.name === "deployment_get_static_publish_capabilities")!;
  assert.match(entry.description, /do not ask the user to paste/i);
  assert.ok(entry.description.includes("Do NOT ask the user to paste an API token, access key, or any other secret into this chat, ever, for any reason:"));
  assert.match(entry.description, /Static Site tab/);
  assert.equal(entry.description.includes("call credential_save with kind publish-host in this turn to open its secure card, then retry once after a successful save."), true);
  assert.equal(entry.description.includes("is an alternative for manual setup."), true);
});

test("deployment_get_static_publish_capabilities lists exactly the registry's hosts, each with its label, config fields and vendor group from the descriptor", async () => {
  // No credentialSource override: the real DB-backed source must find the vendor-group row below.
  const { deps } = fakeDeps();
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  const acme: LoadedDeployTarget = {
    pluginId: "deploy",
    module: { create: () => assert.fail("capabilities never builds a target") },
    descriptor: {
      id: "acme-host",
      label: "Acme Hosting",
      module: "targets/acme.mjs",
      configFields: [{ name: "site", label: "Site", required: true, help: "Your Acme site name." }],
      // Shares the s3-compatible vendor group, so the vendor-table row below must count for it.
      credential: { vendorId: "s3-compatible", tokenField: "token", fields: [{ name: "token", label: "Token", required: true, secret: true }] },
    },
  };
  deps.loadDeployTargets = async () => ({ get: (id) => (id === "acme-host" ? acme : undefined), list: () => [acme], refusals: [] });
  await createPublishCredential(
    { repo: deps.vendorCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadDeployTargets: deps.loadDeployTargets },
    { workspaceId: deps.workspaceId, label: "bucket", connection: { providerId: "acme-host", token: "tok" } }
  );

  const capabilities = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; label: string; configFields: unknown[]; credentialConfigured: boolean }[] };

  assert.deepEqual(
    result.providers.map(({ providerId, label, configFields, credentialConfigured }) => ({ providerId, label, configFields, credentialConfigured })),
    [{ providerId: "acme-host", label: "Acme Hosting", configFields: [{ name: "site", label: "Site", required: true, help: "Your Acme site name." }], credentialConfigured: true }]
  );
});

test("deployment_get_static_publish_capabilities reports per-provider readiness and saved credentials by id/label only, scoped to this workspace, and NEVER calls resolve()", async () => {
  let resolveCallCount = 0;
  const records: VendorCredentialSetRecord[] = [
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-1", vendorId: "github", label: "work", isDefault: true }),
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-2", vendorId: "github", label: "personal", isDefault: false }),
    vendorRow({ workspaceId: "some-other-workspace", id: "cred-x", vendorId: "vercel", label: "not-mine", isDefault: true }),
  ];
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() {
        resolveCallCount += 1;
        return { ok: true, basis: { kind: "env" as const }, token: "should-never-appear" };
      },
      async isConfigured(input) {
        return input.target === "github-pages"
          ? { configured: true, basis: { kind: "env" as const } }
          : { configured: false, reason: `no default '${input.target}' credential is saved for this workspace yet — add one in the Static Site tab` };
      },
    },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.vendorCredentialSetRepo = await fakeCredentialRepo(records);
  // 2026-08-16: `ready` now additionally requires a CACHED `verified: "valid"` — a saved-but-never-
  // verified credential is no longer `ready` (that is exactly this defect's fix; see the dedicated
  // tests below for the unverified/invalid/unreachable cases). Seeding this here keeps this test's
  // github-pages assertions about the "fully ready" case meaningful.
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache();
  deps.publishCredentialVerificationCache.set({ workspaceId: WORKSPACE_ID_FALLBACK, target: "github-pages", basis: { kind: "env" } }, { status: "valid", message: "GitHub accepted this credential.", checkedAt: NOW });

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");

  const result = (await call(capabilities)) as {
    executionMode: string;
    providers: {
      providerId: string;
      ready: boolean;
      credentialConfigured: boolean;
      verified: "valid" | "invalid" | "unreachable" | null;
      verifiedAt: string | null;
      savedCredentials: { id: string; label: string; isDefault: boolean }[];
      guidance?: string;
    }[];
  };

  assert.equal(result.executionMode, deps.publishExecutionMode);
  // 5 providers as of the s3-compatible ("Custom" tab) addition — spec
  // `custom-publish-provider-contract.md` §10.7 — not 4.
  assert.equal(result.providers.length, 6);

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.credentialConfigured, true);
  assert.equal(github.verified, "valid");
  assert.equal(github.verifiedAt, NOW);
  assert.equal(github.ready, true);
  assert.equal(github.guidance, undefined);
  assert.deepEqual(github.savedCredentials.map((c) => c.label).sort(), ["personal", "work"]);
  assert.ok(github.savedCredentials.every((c) => !("token" in c) && !("sealed" in c)), "must never surface a token or ciphertext");

  const vercel = result.providers.find((p) => p.providerId === "vercel")!;
  assert.equal(vercel.credentialConfigured, false);
  assert.equal(vercel.verified, null);
  assert.equal(vercel.ready, false);
  assert.deepEqual(vercel.savedCredentials, [], "a credential saved for a DIFFERENT workspace must never leak into this one's readiness");
  assert.match(vercel.guidance!, /Static Site tab/);

  assert.equal(resolveCallCount, 0, "deployment_get_static_publish_capabilities must never call PublishCredentialSource.resolve()");
  assert.doesNotMatch(JSON.stringify(result), /should-never-appear/);
});

test("deployment_get_static_publish_capabilities: a saved credential surfaces its server-derived hint and nothing more of the secret", async () => {
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { throw new Error("must not be called by this handler"); },
      async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
    },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  // Real `createPublishCredential`, not a hand-built record, so this exercises the exact seal/tokenTail
  // derivation production uses.
  await createPublishCredential(
    { repo: deps.vendorCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadDeployTargets: deps.loadDeployTargets },
    { workspaceId: deps.workspaceId, label: "work", connection: { providerId: "github-pages", token: "ghp_aVeryRealLookingToken1234" } }
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as {
    providers: { providerId: string; credentialConfigured: boolean; savedCredentials: { label: string; tokenTail: string | null; tokenHint: { length: number; last4: string | null } | null }[] }[];
  };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.savedCredentials.length, 1);
  assert.equal(github.savedCredentials[0]!.tokenTail, "1234", "the entry must carry the server-derived last-4 tail");
  assert.deepEqual(github.savedCredentials[0]!.tokenHint, { length: 29, last4: "1234" });
  assert.doesNotMatch(JSON.stringify(result), /ghp_aVeryRealLookingToken/, "must NEVER surface anything beyond the last 4 characters");
  // Short credentials must never be exposed in full by treating their entire value as a tail.
  await createPublishCredential(
    { repo: deps.vendorCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadDeployTargets: deps.loadDeployTargets },
    { workspaceId: deps.workspaceId, label: "short", connection: { providerId: "github-pages", token: "tiny" } }
  );
  const shortResult = await call(capabilities) as typeof result;
  const short = shortResult.providers.find(p => p.providerId === "github-pages")!.savedCredentials.find(c => c.label === "short")!;
  assert.equal(short.tokenTail, "");
  assert.deepEqual(short.tokenHint, { length: 4, last4: null });
  assert.equal(JSON.stringify(shortResult).includes("tiny"), false);
});

test("deployment_get_static_publish_capabilities: a freshly saved s3-compatible credential reads as configured but not yet verified, through the real DB-backed credential source", async () => {
  // No credentialSource override: the production DB-backed source (`hasDefaultForPublish`, never
  // decrypts) reads the same vendor_credential_sets row the save below writes.
  const { deps } = fakeDeps();
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  await createPublishCredential(
    { repo: deps.vendorCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadDeployTargets: deps.loadDeployTargets },
    { workspaceId: deps.workspaceId, label: "custom bucket", connection: { providerId: "s3-compatible", region: "us-east-1", bucket: "b", accessKeyId: "AKIA", secretAccessKey: "topsecret", publicUrl: "https://example.test" } }
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; credentialConfigured: boolean; savedCredentials: unknown[]; guidance?: string }[] };

  const s3 = result.providers.find((p) => p.providerId === "s3-compatible")!;
  assert.equal(s3.credentialConfigured, true, "a fresh save must be reported as configured");
  assert.equal(s3.savedCredentials.length, 1);
  assert.match(s3.guidance!, /has not been verified/);
  assert.doesNotMatch(s3.guidance!, /no credential|nothing is saved|is not configured/i);
  assert.doesNotMatch(JSON.stringify(result), /topsecret/);
});

// 2026-08-16 — Defect fix: the assistant had no way to learn which GitHub account its own verified
// token belongs to, so it guessed one from the human's email address and published to a repo the
// human did not control (`leonaburime/tovu-demo1`, a 404 — the human's real account was
// `leonaburime-ucla`). `accountLabel` closes the gap: it is the verified credential's own public
// login/username, cached on `verify.ts`'s result and surfaced here, never re-derived or guessed.

test("deployment_get_static_publish_capabilities: a verified credential's accountLabel is surfaced so the model can default 'owner' instead of guessing", async () => {
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { throw new Error("must not be called by this handler"); },
      async isConfigured(input) { return input.target === "github-pages" ? { configured: true, basis: { kind: "env" as const } } : { configured: false, reason: "not configured" }; },
    },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache();
  deps.publishCredentialVerificationCache.set(
    { workspaceId: WORKSPACE_ID_FALLBACK, target: "github-pages", basis: { kind: "env" } },
    { status: "valid", message: "GitHub accepted this credential.", checkedAt: NOW, accountLabel: "leonaburime-ucla" }
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; accountLabel: string | null }[] };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.accountLabel, "leonaburime-ucla");

  // Every OTHER provider has no cached verification at all in this test — `accountLabel` must degrade
  // to `null`, never `undefined` (an agent-facing JSON result should not drop the key) and never throw.
  for (const provider of result.providers.filter((p) => p.providerId !== "github-pages")) {
    assert.equal(provider.accountLabel, null);
  }
});

// Migration 0044 (2026-08-16, Defect B fix): the cache alone is `InMemoryPublishCredentialVerification
// Cache` — process memory, wiped by every server restart. Live reproduction: a real verify call
// returned `accountLabel: "leonaburime-ucla"`, then the very next capabilities check (after an
// unrelated `tsx watch` restart) reported "never verified" and the same `accountLabel` was gone —
// the assistant fell straight back to suggesting `leonaburime`, the ORIGINAL wrong guess this whole
// feature exists to prevent. The fix persists the label on the credential row itself, which a restart
// does not touch.

test("deployment_get_static_publish_capabilities: accountLabel is read from the default credential's DB column even when the in-memory verification cache is completely empty (Defect B — the cache is wiped by every process restart, the DB column is not)", async () => {
  const records: VendorCredentialSetRecord[] = [
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-1", vendorId: "github", label: "work", isDefault: true, accountLabel: "leonaburime-ucla" }),
  ];
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { throw new Error("must not be called by this handler"); },
      async isConfigured(input) { return input.target === "github-pages" ? { configured: true, basis: { kind: "env" as const } } : { configured: false, reason: "not configured" }; },
    },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.vendorCredentialSetRepo = await fakeCredentialRepo(records);
  // Deliberately empty — simulates the process having restarted since the credential was last
  // verified (this is exactly the "InMemoryPublishCredentialVerificationCache wiped, DB row intact"
  // scenario the fix is for).
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache();

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; accountLabel: string | null }[] };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.accountLabel, "leonaburime-ucla", "the DB column must survive an empty verification cache — this is the whole point of migration 0044");
});

test("deployment_get_static_publish_capabilities: accountLabel falls back to the cached verification result when the DEFAULT credential's DB column is null (an older row that has not healed yet)", async () => {
  const records: VendorCredentialSetRecord[] = [
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-1", vendorId: "github", label: "work", isDefault: true }),
  ];
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { throw new Error("must not be called by this handler"); },
      async isConfigured(input) { return input.target === "github-pages" ? { configured: true, basis: { kind: "env" as const } } : { configured: false, reason: "not configured" }; },
    },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.vendorCredentialSetRepo = await fakeCredentialRepo(records);
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache();
  deps.publishCredentialVerificationCache.set(
    { workspaceId: WORKSPACE_ID_FALLBACK, target: "github-pages", basis: { kind: "env" } },
    { status: "valid", message: "GitHub accepted this credential.", checkedAt: NOW, accountLabel: "leonaburime-ucla" }
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; accountLabel: string | null }[] };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.accountLabel, "leonaburime-ucla", "a null column must still fall back to the cache, never surface null while the cache has a real answer");
});

test("deployment_get_static_publish_capabilities: the DB column wins over a stale/different cached value — the column is the healed, durable answer", async () => {
  const records: VendorCredentialSetRecord[] = [
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-1", vendorId: "github", label: "work", isDefault: true, accountLabel: "leonaburime-ucla" }),
  ];
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { throw new Error("must not be called by this handler"); },
      async isConfigured(input) { return input.target === "github-pages" ? { configured: true, basis: { kind: "env" as const } } : { configured: false, reason: "not configured" }; },
    },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.vendorCredentialSetRepo = await fakeCredentialRepo(records);
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache();
  // A deliberately different, stale cached value — the column must win.
  deps.publishCredentialVerificationCache.set(
    { workspaceId: WORKSPACE_ID_FALLBACK, target: "github-pages", basis: { kind: "env" } },
    { status: "valid", message: "GitHub accepted this credential.", checkedAt: NOW, accountLabel: "some-stale-value" }
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; accountLabel: string | null }[] };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.accountLabel, "leonaburime-ucla");
});

test("deployment_get_static_publish_capabilities's description explains credentialConfigured as distinct from accountLabel — 'a credential exists but is unverified' must never read as 'nothing is saved'", () => {
  const entry = staticPublishAgentToolCatalog.find((t) => t.name === "deployment_get_static_publish_capabilities")!;
  assert.match(entry.description, /credentialConfigured/);
  assert.match(entry.description, /credentialConfigured:true with accountLabel:null/i);
  assert.ok(entry.description.includes("credentialConfigured:true with accountLabel:null means a credential EXISTS but its account identity is not yet known"));
});

test("deployment_get_static_publish_capabilities's description makes unverified environment credentials publishable without opening credential_save", () => {
  const entry = staticPublishAgentToolCatalog.find((t) => t.name === "deployment_get_static_publish_capabilities")!;
  assert.ok(entry.description.includes("credentialOrigin 'environment' means a working server key exists; publish with it; never open credential_save for that host unless a publish with it failed."));
  assert.ok(entry.description.includes("credentialOrigin 'environment' with verified null is publishable even when ready is false"));
});

test("deployment_get_static_publish_capabilities's description forbids ever offering an example/placeholder account name when accountLabel is unknown", () => {
  const entry = staticPublishAgentToolCatalog.find((t) => t.name === "deployment_get_static_publish_capabilities")!;
  assert.match(entry.description, /never offer an example, placeholder/i);
  assert.ok(entry.description.includes("NEVER offer an example, placeholder, or 'e.g. <name>' value to illustrate the answer, even a made-up-looking one"));

  const preview = staticPublishAgentToolCatalog.find((t) => t.name === "deployment_preview_static_publish")!;
  assert.match(preview.description, /never soften that question with an illustrative example/i);
  assert.ok(preview.description.includes("Never soften that question with an illustrative example, placeholder, or 'e.g. <name>' value of any kind:"));
});

test("deployment_get_static_publish_capabilities: a recorded lastPublish is surfaced per provider, and defaults to null when nothing has been published there yet", async () => {
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { throw new Error("must not be called by this handler"); },
      async isConfigured(input) { return input.target === "github-pages" ? { configured: true, basis: { kind: "env" as const } } : { configured: false, reason: "not configured" }; },
    },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  const history = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
  await history.recordSuccess({
    workspaceId: WORKSPACE_ID_FALLBACK,
    entry: { target: "github-pages", url: "https://leonaburime-ucla.github.io/tovu-demo/", reachable: true, status: "ready", projectName: "tovu-demo", publishedAt: NOW, owner: "leonaburime-ucla", repo: "tovu-demo", basePath: "/tovu-demo", triggeredBy: "agent_tool" },
  });
  deps.historyStore = history;

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; lastPublish: { url: string; owner?: string; repo?: string } | null }[] };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.lastPublish?.url, "https://leonaburime-ucla.github.io/tovu-demo/");
  assert.equal(github.lastPublish?.owner, "leonaburime-ucla");
  assert.equal(github.lastPublish?.repo, "tovu-demo");

  const vercel = result.providers.find((p) => p.providerId === "vercel")!;
  assert.equal(vercel.lastPublish, null);
});

test("confirm: a real publish records history in the injected historyStore, readable back through deployment_get_static_publish_capabilities", async () => {
  const captured: { value: DeployFile[] | null } = { value: null };
  const history = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    // History's owner/repo are the host's own facts (`providerMetadata`), as the github-pages module reports them.
    buildTarget: () => fakeDeployTarget(captured, { owner: "octo", repo: "my-site", branch: "gh-pages" }),
  });
  deps.historyStore = history;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildRegistrations(deps, surfaceExchanges);
  const executeTool = tool(registrations, "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "github-pages", owner: "octo", repo: "my-site", projectName: "my-site-release" });
  const outcome = (await pending) as { published: boolean };
  assert.equal(outcome.published, true);

  const capabilities = tool(registrations, "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as { providers: { providerId: string; lastPublish: { url: string; owner?: string; repo?: string; projectName: string } | null }[] };
  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.lastPublish?.url, "https://example.test/published");
  assert.equal(github.lastPublish?.owner, "octo");
  assert.equal(github.lastPublish?.repo, "my-site");
  assert.equal(github.lastPublish?.projectName, "my-site-release");
});

test("publishing descriptions use known accountLabel and ask only for missing or ambiguous accounts", () => {
  const capabilities = staticPublishAgentToolCatalog.find(t => t.name === "deployment_get_static_publish_capabilities")!;
  const preview = staticPublishAgentToolCatalog.find(t => t.name === "deployment_preview_static_publish")!;
  assert.ok(capabilities.description.includes("Use it as the default for a config field that names the account to publish under, instead of guessing one from the human's name or email address, using the requested account when supplied."));
  assert.ok(capabilities.description.includes("Ask only when the account is missing or ambiguous"));
  assert.ok(preview.description.includes("Use the requested account, or default to accountLabel when present."));
  assert.ok(preview.description.includes("Ask only when the target account is missing or ambiguous."));
  assert.ok(preview.description.includes("If accountLabel is null and no account was supplied the account is UNKNOWN"));
  for (const entry of [capabilities, preview]) assert.doesNotMatch(entry.description, /still confirm|confirm the target account|confirm that target account/i);
});

// 2026-08-16 — Defect fix: "ready" used to mean only "a credential row/env-var exists"
// (`isConfigured()`), never whether the provider actually accepts it. These three tests are the
// regression: a saved-but-unverified credential, a saved-but-INVALID one, and a saved credential
// whose last check could not reach the provider must all read as NOT ready, but distinctly from
// each other and from "nothing saved at all" — collapsing "unreachable" into "invalid" would risk
// sending a human to regenerate a perfectly good token over a transient network blip (code review's
// explicit constraint on this fix).

test("deployment_get_static_publish_capabilities: a saved credential that has NEVER been verified is reported as configured but NOT ready", async () => {
  const records: VendorCredentialSetRecord[] = [
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-1", vendorId: "github", label: "work", isDefault: true }),
  ];
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { throw new Error("must never be called from this read tool"); }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.vendorCredentialSetRepo = await fakeCredentialRepo(records);
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache(); // nothing cached — never verified

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as {
    providers: { providerId: string; ready: boolean; credentialConfigured: boolean; verified: "valid" | "invalid" | "unreachable" | null; guidance?: string }[];
  };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.credentialConfigured, true, "a row IS saved");
  assert.equal(github.verified, null, "never checked against the real provider");
  assert.equal(github.ready, false, "unverified must not render as ready");
  assert.match(github.guidance!, /has not been verified/);
});

test("deployment_get_static_publish_capabilities: a saved credential the provider REJECTED is reported as configured but NOT ready, with the rejection reason", async () => {
  const records: VendorCredentialSetRecord[] = [
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-1", vendorId: "github", label: "work", isDefault: true }),
  ];
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { throw new Error("must never be called from this read tool"); }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.vendorCredentialSetRepo = await fakeCredentialRepo(records);
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache();
  deps.publishCredentialVerificationCache.set(
    { workspaceId: WORKSPACE_ID_FALLBACK, target: "github-pages", basis: { kind: "env" } },
    { status: "invalid", message: "GitHub rejected this credential (HTTP 401) — it is invalid, expired, or missing the required permissions.", checkedAt: NOW }
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as {
    providers: { providerId: string; ready: boolean; credentialConfigured: boolean; verified: "valid" | "invalid" | "unreachable" | null; guidance?: string }[];
  };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.credentialConfigured, true);
  assert.equal(github.verified, "invalid");
  assert.equal(github.ready, false, "this is the exact live-reported bug: a 401-rejected credential must never read as ready");
  assert.match(github.guidance!, /rejected by github-pages/);
  assert.match(github.guidance!, /401/);
  assert.doesNotMatch(github.guidance!, /does not mean the credential is bad/, "an INVALID credential must not get the unreachable-flavored reassurance");
});

test("deployment_get_static_publish_capabilities: a saved credential whose last check could not reach the provider is NOT ready, but the guidance must NOT read as 'your credential is bad'", async () => {
  const records: VendorCredentialSetRecord[] = [
    vendorRow({ workspaceId: WORKSPACE_ID_FALLBACK, id: "cred-1", vendorId: "github", label: "work", isDefault: true }),
  ];
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { throw new Error("must never be called from this read tool"); }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
  });
  deps.workspaceId = WORKSPACE_ID_FALLBACK;
  deps.vendorCredentialSetRepo = await fakeCredentialRepo(records);
  deps.publishCredentialVerificationCache = new InMemoryPublishCredentialVerificationCache();
  deps.publishCredentialVerificationCache.set(
    { workspaceId: WORKSPACE_ID_FALLBACK, target: "github-pages", basis: { kind: "env" } },
    { status: "unreachable", message: "Could not reach GitHub to verify this credential — this does not necessarily mean the credential is bad.", checkedAt: NOW }
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");
  const result = (await call(capabilities)) as {
    providers: { providerId: string; ready: boolean; credentialConfigured: boolean; verified: "valid" | "invalid" | "unreachable" | null; guidance?: string }[];
  };

  const github = result.providers.find((p) => p.providerId === "github-pages")!;
  assert.equal(github.credentialConfigured, true);
  assert.equal(github.verified, "unreachable");
  assert.equal(github.ready, false, "unreachable is still not a confirmed 'this works' — but for a different reason than invalid");
  assert.match(github.guidance!, /could not reach/i);
  assert.match(github.guidance!, /does not mean the credential is bad/);
  assert.doesNotMatch(github.guidance!, /was rejected by/, "an UNREACHABLE result must never be worded as a provider rejection");
});

test("deployment_get_static_publish_capabilities requires deployments.read and rejects extra input", async () => {
  const { deps, authorizeCalls, setAllow } = fakeDeps({ allow: false, credentialSource: { async resolve() { throw new Error("must not be called"); }, async isConfigured() { return { configured: false, reason: "n/a" }; } } });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const capabilities = tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities");

  await assert.rejects(() => call(capabilities), /is not authorized for 'deployments\.read'/);
  assert.equal(authorizeCalls[0]?.permission, "deployments.read");
  setAllow(true);
  await assert.rejects(
    () => call(capabilities, { input: { unexpected: "value" } }),
    (err: unknown) => err instanceof ToolInputError && /this tool accepts no input/.test(err.message)
  );
});

test("no credential configured for the requested provider: an actionable result naming the provider and the Static Site tab, WITHOUT ever raising a dialog", async () => {
  let resolveCallCount = 0;
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() {
        resolveCallCount += 1;
        return { ok: false, reason: "should not be reached" };
      },
      async isConfigured() { return { configured: false, reason: "no default 'vercel' credential is saved for this workspace yet — add one in the Static Site tab" }; },
    },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const result = (await call(executeTool, { input: { target: "vercel", projectName: "demo" }, emitSurface: async () => undefined })) as {
    credentialSetup: unknown;
    published: boolean;
    reason: string;
    message: string;
  };

  assert.equal(result.published, false);
  assert.equal(result.reason, "no-credential");
  assert.deepEqual(result.credentialSetup, {
    setupToolId: "credential_save", remedyToolId: "credential_save", prefill: { kind: "publish-host", target: "vercel" },
    hint: "A missing or rejected credential may be fixed by saving it through the secure card.",
  });
  assert.match(result.message, /vercel/);
  assert.match(result.message, /Static Site tab/);
  assert.equal(surfaceExchanges.size(), 0, "a guaranteed-fail call must never raise a dialog");
  assert.equal(resolveCallCount, 0, "an unconfigured provider must be caught by isConfigured(), never by attempting resolve()");
});

test("Cloudflare Pages configured with a token but no account id: the REAL composed env-fallback credential source names the missing field, before any dialog", async (t) => {
  const previousToken = process.env.CLOUDFLARE_TOKEN;
  const previousAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  process.env.CLOUDFLARE_TOKEN = "fake-cloudflare-token-never-real";
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  t.after(() => {
    if (previousToken === undefined) delete process.env.CLOUDFLARE_TOKEN;
    else process.env.CLOUDFLARE_TOKEN = previousToken;
    if (previousAccountId !== undefined) process.env.CLOUDFLARE_ACCOUNT_ID = previousAccountId;
  });

  // No `credentialSource` override — this exercises the REAL `composePublishCredentialSource` this
  // file's own production wiring builds from `RouteDeps` (DB miss, self-hosted-cli env fallback).
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const result = (await call(executeTool, { input: { target: "cloudflare-pages", projectName: "demo" }, emitSurface: async () => undefined })) as {
    published: boolean;
    reason: string;
    message: string;
  };

  assert.equal(result.published, false);
  assert.equal(result.reason, "no-credential");
  assert.match(result.message, /CLOUDFLARE_ACCOUNT_ID/, "the missing field must be named, not a generic 'not configured'");
  assert.doesNotMatch(result.message, /fake-cloudflare-token-never-real/, "the configured token must never be echoed");
  assert.equal(surfaceExchanges.size(), 0);
});

test("requires deployments.publish, checked before any dialog is raised", async () => {
  const { deps, authorizeCalls } = fakeDeps({
    allow: false,
    credentialSource: { async resolve() { throw new Error("must not be called"); }, async isConfigured() { throw new Error("must not be called before authorization"); } },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  await assert.rejects(() => call(executeTool, { input: { target: "vercel", projectName: "demo" } }), /is not authorized for 'deployments\.publish'/);
  assert.equal(authorizeCalls[0]?.permission, "deployments.publish");
  assert.equal(surfaceExchanges.size(), 0);
});

test("execute: exported bytes reach publishStaticSite and the same call reports the provider outcome", { skip: process.env.TOVU_G3_REAL_EXPORT !== "1" ? "port test: real site export binds loopback" : false }, async () => {
  let resolveCallCount = 0;
  const resolveInputs: unknown[] = [];
  const targetInputs: unknown[] = [];
  const credential = { ok: true as const, token: "fake-token-never-real", basis: { kind: "env" as const } };
  const captured: { value: DeployFile[] | null } = { value: null };
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve(input) { resolveCallCount += 1; resolveInputs.push(input); return credential; },
      async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
    },
    buildTarget: (config, resolved) => { targetInputs.push({ config, credential: resolved }); return fakeDeployTarget(captured); },
  });
  deps.workspaceId = "ws-confirm-export";
  const exportSite: import("#src/server/routes/types").RouteDeps["exportSiteBound"] = createRouteDeps().exportSiteBound;
  const exportInputs: unknown[] = [];
  deps.exportSiteBound = async (input) => { exportInputs.push(input); return { ...await exportSite(input), outputDir: input.outputDir }; };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "github-pages", owner: "octo", repo: "demo-repo", branch: "release", projectName: "demo-site" });


  const result = (await pending) as { published: boolean; target: string; url: string; status: string };
  assert.equal(result.published, true);
  assert.equal(result.target, "github-pages");
  assert.equal(result.url, "https://example.test/published");
  assert.equal(result.status, "ready");
  assert.equal(resolveCallCount, 1, "the credential is resolved exactly once");
  assert.ok(captured.value && captured.value.length > 0, "the export adapter bytes must reach the provider");
  assert.deepEqual(resolveInputs, [{ workspaceId: deps.workspaceId, target: "github-pages" }]);
  assert.deepEqual(targetInputs, [{ config: { target: "github-pages", owner: "octo", repo: "demo-repo", branch: "release" }, credential: { token: credential.token } }]);
  assert.equal(exportInputs.length, 1);
  assert.equal((exportInputs[0] as { basePath?: string }).basePath, "/demo-repo");
  const index = captured.value.find((file) => file.file === "index.html");
  assert.ok(index, "the site's home route must reach the provider");
  const html = typeof index.data === "string" ? index.data : Buffer.from(index.data).toString("utf8");
  assert.match(html, /<html\b/i);
  assert.match(html, /<body\b/i);
  assert.match(html, /(?:href|src)="\/demo-repo\//, "exported links must use the host's base path");
  assert.ok(captured.value.every((file) => !file.file.startsWith("/") && !file.file.includes(publishOutputDir)));
});

test("a publish result names links that will not work on the static host, and leaves form warnings to the forms check", async () => {
  const captured: { value: DeployFile[] | null } = { value: null };
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; },
      async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
    },
    buildTarget: () => fakeDeployTarget(captured),
  });
  deps.exportSiteBound = async ({ outputDir }) => ({ outputDir, routes: { succeeded: [{ path: "/", kind: "home", outputFile: "index.html", data: "<html>export fixture</html>" }], failed: [] },
    assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [
      { page: "/", url: "/signin", attribute: "href", reason: "not-exported" },
      { page: "/contact", url: "/forms/contact", attribute: "action", reason: "needs-server" },
    ] });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "vercel", projectName: "demo-site" });
  const result = (await pending) as { published: boolean; consentWarning?: string };

  assert.equal(result.published, true);
  assert.equal(result.consentWarning, "These links will not work on the published static site: /signin (on /).");
});

test("provider rejection: an actionable message is returned, never a raw response body or the credential", async () => {
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; },
      async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
    },
    buildTarget: () => failingDeployTarget("Vercel API responded 403: insufficient scope for this token"),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "vercel", projectName: "demo-site" });

  const result = (await pending) as { published: boolean; code: string; message: string };
  assert.equal(result.published, false);
  assert.equal(result.code, "PROVIDER_ERROR");
  // Jini 0.7.43 answers with one fixed sentence and keeps the provider's own text (status, body) in the
  // incident record, so the model is told what to do next without being handed the provider's response.
  assert.match(result.message, /^The hosting provider could not publish the site\. Check its dashboard before publishing again\./);
  assert.doesNotMatch(result.message, /403|insufficient scope/, "the provider's response text stays out of the model's message");
  assert.doesNotMatch(result.message, /fake-token-never-real/, "the credential must never appear in a provider-error message");
});

test("confirm: a target that reports a non-'ready' terminal status returns a genuine partial outcome — published:true but reachable:false, never a plain success", async () => {
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() {
        return { ok: true, basis: { kind: "env" as const }, token: "s3cr3t", accessKeyId: "AKIA", bucket: "b", region: "us-east-1", publicUrl: "https://example.test/site" };
      },
      async isConfigured() {
        return { configured: true, basis: { kind: "env" as const } };
      },
    },
    buildTarget: () => ({
      id: "fake",
      async publish() {
        return { targetId: "fake", url: "https://example.test/site", status: "link-delayed" as const, statusMessage: "not reachable yet" };
      },
      async checkReachability() {
        return { reachable: false };
      },
    }),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "s3-compatible", projectName: "demo-site" });

  const result = (await pending) as { published: boolean; reachable: boolean; target: string; url: string; status: string; message: string };
  assert.equal(result.published, true, "the upload itself DID succeed — this must not read as a hard failure");
  assert.equal(result.reachable, false, "the site is NOT confirmed reachable — this must not read as a plain success either");
  assert.equal(result.status, "link-delayed");
  assert.match(result.message, /not reachable yet/);
});

test("confirm: a full 'ready' success explicitly reports reachable:true, not merely the absence of reachable:false", async () => {
  const captured: { value: DeployFile[] | null } = { value: null };
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    buildTarget: () => fakeDeployTarget(captured),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "vercel", projectName: "demo-site" });

  const result = (await pending) as { published: boolean; reachable: boolean };
  assert.equal(result.published, true);
  assert.equal(result.reachable, true);
});

/**
 * The outcome-surface regression suite (2026-08-16): before `askThenReport`, this tool's confirmation
 * dialog only ever showed "Done." the instant the confirming `tools/call` resolved — for a held-open
 * MCP-UI exchange, that is the instant the click is DELIVERED (`mcp-ui-tool-calls-route.ts`'s
 * `202 {delivered:true}`), not when the publish this handler goes on to run actually finishes. A 404,
 * a rejected credential, and a genuine success all rendered the identical "Done.". These four tests
 * assert the SECOND emission — the real outcome — reaches `emitSurface` on the SAME `ui://` URI the
 * confirmation used (what makes `McpUiSurfaceCard` replace the dialog in place rather than opening a
 * second card), with the correct `data-state`, for every branch that can actually settle a publish
 * attempt. Written against `raiseDialog`'s live `emitted` array before any of this existed — with only
 * `askOnce`, there was structurally no second emission to assert on, so these tests fail to compile/
 * pass against that prior shape (`emitted.length` never reaches 2).
 */

test("confirm: a full success ALSO emits a succeeded outcome surface, same uri as the confirmation, with the live URL as an open-link action", async () => {
  const captured: { value: DeployFile[] | null } = { value: null };
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    buildTarget: () => fakeDeployTarget(captured),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending, emitted } = await beginCall(executeTool, { target: "vercel", projectName: "demo-site" });

  const result = (await pending) as { published: boolean; url: string };
  assert.equal(result.published, true);

  assert.equal(emitted.length, 1, "only the publish outcome is emitted");
  const outcome = surfaceHtmlAndUri(emitted[0]);
  assert.match(outcome.uri, /static-publish/);
  assert.equal(outcomeStatusState(outcome.html), "done", "success maps onto the outcome surface's 'done' status state");
  assert.ok(outcome.html.includes(result.url), "the real published URL must appear in the outcome, not just the model result");
  const action = outcome.html.match(/<button[^>]*data-mcpui-action="open-link"[^>]*>([^<]*)<\/button>/);
  assert.ok(action, "the outcome must offer an open-link button");
  assert.equal(action[1], "Open site");
  const destination = outcome.html.match(/var OPEN_URL = ("[^"\n]*");/);
  assert.ok(destination, "the action must be wired to a destination");
  assert.equal(JSON.parse(destination[1]!), result.url);
  assert.match(outcome.html, /api\.openLink\(OPEN_URL\)/);
});

test("confirm: a partial (uploaded, not yet reachable) outcome ALSO emits its OWN partial-state surface — never rendered as success or failure", async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "s3cr3t", accessKeyId: "AKIA", bucket: "b", region: "us-east-1", publicUrl: "https://example.test/site" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    buildTarget: () => ({
      id: "fake",
      async publish() { return { targetId: "fake", url: "https://example.test/site", status: "link-delayed" as const, statusMessage: "not reachable yet" }; },
      async checkReachability() { return { reachable: false }; },
    }),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending, emitted } = await beginCall(executeTool, { target: "s3-compatible", projectName: "demo-site" });
  await pending;

  assert.equal(emitted.length, 1, "the call emits its outcome without an approval card");
  const outcome = surfaceHtmlAndUri(emitted[0]);
  assert.equal(outcomeStatusState(outcome.html), "partial", "never collapsed into either 'done' or 'failed'");
});

test("provider rejection ALSO emits a failed-state outcome surface carrying the SAME actionable message the model got, never the credential", async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    buildTarget: () => failingDeployTarget("Vercel API responded 403: insufficient scope for this token"),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending, emitted } = await beginCall(executeTool, { target: "vercel", projectName: "demo-site" });
  const result = (await pending) as { published: boolean; message: string };
  assert.equal(result.published, false);

  assert.equal(emitted.length, 1, "the call emits its outcome without an approval card");
  const outcome = surfaceHtmlAndUri(emitted[0]);
  assert.equal(outcomeStatusState(outcome.html), "failed");
  assert.match(outcome.html, /could not publish the site\. Check its dashboard before publishing again/);
  assert.doesNotMatch(outcome.html, /insufficient scope/, "the provider's response text stays in the incident record");
  assert.doesNotMatch(outcome.html, /fake-token-never-real/, "the credential must never reach the human-visible outcome surface either");
});

// ---------------------------------------------------------------------------
// 5. deployment_propose_custom_provider_credential — MCP-UI form-gated write (spec §6)
// ---------------------------------------------------------------------------

/** Raises the propose-credential FORM and returns everything a test needs to answer it — same shape
 *  as `raiseDialog`, distinct name because it's a form, not a confirmation. */
async function raiseCredentialForm(proposeTool: ToolRegistration, input: Record<string, unknown> = { target: "s3-compatible" }) {
  const emitted: unknown[] = [];
  const ready = deferred<void>();
  const pending = call(proposeTool, { input, emitSurface: async (s) => { emitted.push(s); ready.resolve(); } });
  await Promise.race([ready.promise, pending]);
  assert.equal(emitted.length, 1, "the form must be emitted before the call parks");
  const html = (emitted[0] as { payload: { resource: { resource: { text: string } } } }).payload.resource.resource.text;
  const exchangeId = exchangeIdFromSurface(emitted[0]);
  return { pending, html, exchangeId, emitted };
}

const VALID_FORM_SUBMISSION = {
  region: "us-east-1",
  bucket: "my-bucket",
  accessKeyId: "AKIAEXAMPLE",
  secretAccessKey: "s3cr3t",
  publicUrl: "https://my-bucket.s3.us-east-1.amazonaws.com",
};

test("publish card saves attach to their site and reopening updates the sole attached non-default", async () => {
  const vault = new InMemoryVaultRepo({}), attachments = fakeAttachments();
  const keyring = new InMemoryKeyring(), sealer = new AesGcmSecretSealer({ keyring });
  const host: LoadedDeployTarget = { pluginId: "pin-host", descriptor: { id: "pin-host", label: "Pin Host", module: "host.mjs", configFields: [],
    credential: { vendorId: "pin-host", tokenField: "token", fields: [{ name: "token", label: "Token", required: true, secret: true }] } },
    module: { create: () => assert.fail("must not publish") } };
  function site(siteId: string) {
    const { deps: base } = fakeDeps();
    const view = attachedOnlyVault({ vault, attachments, siteId, policy: attachedVaultPolicy });
    const repo = new VendorCredentialSetVaultRepo({ vault: new InMemoryVaultRepo({}), kind: "vendor", vendor: true }, { project: {
      workspaceId: "project", keyring, sealer,
      repo: new VendorCredentialSetVaultRepo({ vault: view, kind: "vendor", vendor: true }),
      createRepo: new VendorCredentialSetVaultRepo({ vault: projectKeyCreateVault({ owner: vault, view, ...createVaultPolicy }), kind: "vendor", vendor: true }),
      replaceRepo: new VendorCredentialSetVaultRepo({ vault: projectKeyCreateVault({ owner: vault, view, ...createVaultPolicy }, { allowReplacement: true }), kind: "vendor", vendor: true }),
    } });
    const deps = { ...base, workspaceId: siteId, vendorCredentialSetRepo: repo,
      loadDeployTargets: async () => ({ get: (id: string) => id === "pin-host" ? host : undefined, list: () => [host], refusals: [] }) };
    const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const keys = createProjectKeys({ vault, attachments, siteId, siteName: siteId, transaction: async ({ run }) => run(),
      providerUsage: async () => ({ store: "project", usedByThisSite: false, usedBy: [] }), reapply: async () => "now" });
    const unused = async () => assert.fail("unexpected credential kind");
    const handler = buildCredentialSaveRegistrations({ adapters: {
      apiCreate: unused, apiRotate: unused, sourceControl: unused, mediaProvider: unused, agentPluginToken: unused, pluginProvider: unused,
      publishHost: buildPublishHostCredentialHandler({ deps, surfaces: { surfaceExchanges: exchanges } }),
    }, savedResult: input => keys.savedResult(input) })[0]!;
    return { save: async (token: string) => {
      const form = await raiseCredentialForm(handler, { target: "pin-host" });
      exchanges.deliver({ exchangeId: form.exchangeId, principalId: PRINCIPAL_ID, params: { token } }, { toolId: "credential_save" });
      return await form.pending as { saved: boolean; credentialId: string; usedByThisSite: boolean; ask?: string };
    } };
  }
  const a = site("site-a"), b = site("site-b");
  const first = await a.save(["first", "fixture", "value"].join("-"));
  const reopened = await a.save(["reopened", "fixture", "value"].join("-"));
  const other = await b.save(["other", "fixture", "value"].join("-"));
  assert.deepEqual([first.saved, reopened.saved, other.saved], [true, true, true]);
  assert.equal(first.usedByThisSite, true);
  assert.equal(first.ask, undefined);
  assert.equal(reopened.credentialId, first.credentialId);
  assert.notEqual(other.credentialId, first.credentialId);
  const rows = await vault.list({ workspaceId: "project", kind: "vendor", ownerKey: "tovu", principalId: null });
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map(row => row.label)).size, 2);
  assert.equal(rows.every(row => !row.isDefault), true);
  assert.equal(await attachments.isAttached({ siteId: "site-a", keyId: first.credentialId }), true);
  assert.equal(await attachments.isAttached({ siteId: "site-b", keyId: first.credentialId }), false);
  const updated = await a.save(["rotated", "fixture", "value"].join("-"));
  assert.equal(updated.saved, true);
  assert.equal(updated.credentialId, first.credentialId);
  assert.equal((await vault.find({ workspaceId: "project", id: first.credentialId }))?.revision, 3);
  assert.equal((await vault.find({ workspaceId: "project", id: other.credentialId }))?.revision, 1);
});

test("propose-credential replaces its form with the saved hint and not-tested outcome when the host has no verifier", async () => {
  const { deps } = fakeDeps();
  const host: LoadedDeployTarget = {
    pluginId: "deploy",
    module: { create: () => assert.fail("credential setup must not publish") },
    descriptor: {
      id: "unverified-host", label: "Unverified Host", module: "targets/unverified.mjs", configFields: [],
      credential: { vendorId: "unverified-host", tokenField: "token", fields: [{ name: "token", label: "Token", required: true, secret: true }] },
    },
  };
  deps.loadDeployTargets = async () => ({ get: id => id === host.descriptor.id ? host : undefined, list: () => [host], refusals: [] });
  let probes = 0;
  deps.fetchFn = async () => { probes++; throw new Error("a host without a verifier must not be tested"); };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");
  const { pending, exchangeId, emitted } = await raiseCredentialForm(proposeTool, { target: "unverified-host" });
  const submitted = "fixture_token_1234";
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: submitted } }, { toolId: "credential_save" });
  const result = await pending;
  assert.equal(emitted.length, 2, "askThenReport must replace the form after the write completes");
  const form = (emitted[0] as { payload: { resource: { resource: { uri: string } } } }).payload.resource;
  const outcome = (emitted[1] as { channel: string; payload: { resource: { resource: { uri: string; text: string } } } });
  assert.equal(outcome.channel, "mcp-ui");
  assert.equal(outcome.payload.resource.resource.uri, form.resource.uri, "the result must replace this form in place");
  assert.equal(outcome.payload.resource.resource.text.includes("Saved."), true);
  assert.equal(outcome.payload.resource.resource.text.includes("…1234, 18 chars. Saved, not tested."), true);
  assert.equal(JSON.stringify(emitted).includes(submitted), false);
  assert.equal(JSON.stringify(result).includes(submitted), false);
  assert.deepEqual(result, {
    saved: true, credentialId: (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId }))[0]!.id, providerId: "unverified-host", connected: false, connection: "saved",
    tokenHint: { length: 18, last4: "1234" }, message: "…1234, 18 chars. Saved, not tested.",
  });
  assert.equal(probes, 0);
  assert.equal(surfaceExchanges.size(), 0);
});

test("propose-credential replaces an invalid submission with its real failure outcome", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");
  const { pending, exchangeId, emitted } = await raiseCredentialForm(proposeTool, { target: "netlify" });
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "   " } }, { toolId: "credential_save" });
  const result = await pending;
  assert.deepEqual(result, { saved: false, cancelled: false, reason: "invalid", message: "Enter a token. Spaces alone are not a token." });
  assert.equal(emitted.length, 2);
  const resource = (emitted[1] as { payload: { resource: { resource: { uri: string; text: string } } } }).payload.resource.resource;
  assert.equal(resource.uri, `ui://tovu/secret-card/credential_save/${exchangeId}`);
  assert.equal(resource.text.includes("Enter a token. Spaces alone are not a token."), true);
  assert.equal(surfaceExchanges.size(), 0);
});

test("deployment_propose_custom_provider_credential's schema carries no credential field: only target, plus string pre-fill hints the handler checks against the host", () => {
  const entry = credentialSaveCatalog.find((t) => t.name === "credential_save")!;
  const schema = entry.inputSchema as { properties: Record<string, unknown>; additionalProperties?: unknown; required: string[] };
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["baseUrl", "category", "kind", "label", "prefill", "reason", "target", "worksFor"]);
  assert.deepEqual(schema.required, ["kind"]);
});

test("propose-credential: a secret field is refused as a pre-fill hint, so a secret can never come from the chat", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");
  await assert.rejects(
    () => call(proposeTool, { input: { target: "s3-compatible", secretAccessKey: "leaked" }, emitSurface: async () => {} }),
    (err: unknown) => err instanceof ToolInputError && err.message === "'secretAccessKey' is secret: the person types it into the form, never into the chat."
  );
  await assert.rejects(
    () => call(proposeTool, { input: { target: "s3-compatible", owner: "octo" }, emitSurface: async () => {} }),
    // The field list tracks the shipped s3-compatible plugin, which gained mediaBucket/mediaKeyPrefix in 4a675744.
    (err: unknown) => err instanceof ToolInputError && err.message === "'owner' is not a credential field of s3-compatible. It takes: endpoint, region, bucket, accessKeyId, secretAccessKey, publicUrl, mediaBucket, mediaKeyPrefix."
  );
  assert.equal(surfaceExchanges.size(), 0, "nothing is raised for a refused call");
});

test("propose-credential works for any host with a credential spec: a netlify form masks the token and saves a netlify row", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const { html, exchangeId, pending } = await raiseCredentialForm(proposeTool, { target: "netlify" });
  assert.match(html, /Netlify/);
  const tokenInput = html.match(/<input[^>]*id="mcpui-field-token"[^>]*>/);
  assert.ok(tokenInput, "the token <input> must be present");
  assert.match(tokenInput![0], /type="password"/);
  assert.doesNotMatch(html, /id="mcpui-field-siteId"/, "the netlify module never reads a site id, so the form does not ask for one");

  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "nfp_realtoken9876" } }, { toolId: "credential_save" });
  assert.deepEqual(await pending, { saved: true, credentialId: (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId }))[0]!.id, providerId: "netlify", connected: false, connection: "auth", tokenHint: { length: 17, last4: "9876" }, message: "…9876, 17 chars. The server rejected this token." });
  const rows = (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId })).filter((r) => r.vendorId === "netlify");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.tokenTail, "9876");
});

test("propose-credential with a project store: cards have no site-only checkbox; forged opt-out values do not change the save target", async () => {
  const { deps } = fakeDeps();
  const projectKeyring = new InMemoryKeyring();
  const project = { workspaceId: "project", repo: new InMemoryVendorCredentialSetRepo({}), sealer: new AesGcmSecretSealer({ keyring: projectKeyring }), keyring: projectKeyring };
  const repo = new VendorCredentialSetVaultRepo({ vault: new InMemoryVaultRepo({}), kind: "vendor", vendor: true }, { project });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations({ ...deps, vendorCredentialSetRepo: repo }, surfaceExchanges), "credential_save");
  const token = `nfp_${"s".repeat(12)}9876`;

  const shared = await raiseCredentialForm(proposeTool, { target: "netlify" });
  assert.doesNotMatch(shared.html, /onlyThisSite/);
  surfaceExchanges.deliver({ exchangeId: shared.exchangeId, principalId: PRINCIPAL_ID, params: { token } }, { toolId: "credential_save" });
  assert.equal((await shared.pending as { saved: boolean }).saved, true);
  assert.equal((await project.repo.listByWorkspace({ workspaceId: "project" })).length, 1);
  assert.equal((await repo.listByWorkspace({ workspaceId: deps.workspaceId })).length, 0);

  const own = await raiseCredentialForm(proposeTool, { target: "vercel" });
  surfaceExchanges.deliver({ exchangeId: own.exchangeId, principalId: PRINCIPAL_ID, params: { token, onlyThisSite: true } }, { toolId: "credential_save" });
  assert.equal((await own.pending as { saved: boolean }).saved, true);
  assert.deepEqual((await repo.listByWorkspace({ workspaceId: deps.workspaceId })).map(row => row.vendorId), []);
  assert.deepEqual((await project.repo.listByWorkspace({ workspaceId: "project" })).map(row => row.vendorId).sort(), ["netlify", "vercel"]);

  // An update changes the saved row where it lives: no box.
  const update = await raiseCredentialForm(proposeTool, { target: "netlify" });
  assert.doesNotMatch(update.html, /onlyThisSite/);
  surfaceExchanges.deliver({ exchangeId: update.exchangeId, principalId: PRINCIPAL_ID, params: { token: "" } }, { toolId: "credential_save" });
  await update.pending;
});

test("propose-credential: an optional secret the person leaves blank (Vercel's Blob token) is not provided, so the save still succeeds", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const { html, exchangeId, pending } = await raiseCredentialForm(proposeTool, { target: "vercel" });
  assert.match(html.match(/<input[^>]*id="mcpui-field-blobToken"[^>]*>/)?.[0] ?? "", /type="password"/);
  const token = `vercel_${"t".repeat(12)}4321`;
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token, blobToken: "" } }, { toolId: "credential_save" });
  assert.equal((await pending as { saved?: boolean }).saved, true);
  assert.equal((await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId })).filter((r) => r.vendorId === "vercel").length, 1);
});

test("the secure card keeps a blank Blob token until Remove is explicitly selected, preserving the publishing token", async () => {
  const { deps } = fakeDeps();
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaces), "credential_save");
  const token = ["publishing", "fixture"].join("-");
  const blobToken = ["vercel_blob_rw_", "Store123", "_", "x".repeat(20)].join("");
  const first = await raiseCredentialForm(proposeTool, { target: "vercel" });
  assert.doesNotMatch(first.html, /mcpui-field-clear-blobToken/);
  surfaces.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: { token, blobToken } }, { toolId: "credential_save" });
  assert.equal((await first.pending as { saved: boolean }).saved, true);
  const [row] = (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId })).filter(row => row.vendorId === "vercel");
  for (const clear of [false, true]) {
    const edit = await raiseCredentialForm(proposeTool, { target: "vercel" });
    assert.match(edit.html, /Remove Blob read-write token/);
    assert.match(edit.html.match(/<input[^>]*id="mcpui-field-clear-blobToken"[^>]*>/)?.[0] ?? "", /type="checkbox"/);
    assert.doesNotMatch(edit.html, /mcpui-field-clear-token["\s]/);
    surfaces.deliver({ exchangeId: edit.exchangeId, principalId: PRINCIPAL_ID,
      params: { token: "", blobToken: clear ? blobToken : "", "clear-blobToken": clear } }, { toolId: "credential_save" });
    assert.equal((await edit.pending as { saved: boolean }).saved, true);
    const resolved = await resolveForPublish({ repo: deps.vendorCredentialSetRepo, loadDeployTargets: deps.loadDeployTargets!, sealer: deps.siteAssistantSecretSealer },
      { workspaceId: deps.workspaceId, id: row!.id });
    assert.deepEqual(resolved?.connection, { providerId: "vercel", token, ...(clear ? {} : { blobToken }) });
  }
});

test("with no emitSurface, the credential form is refused outright — no exchange is ever opened, nothing saved", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");
  await assert.rejects(() => call(proposeTool, { input: { target: "s3-compatible" } }));
  assert.equal(surfaceExchanges.size(), 0);
});

test("requires deployments.credentials.write, checked before any form is raised", async () => {
  const { deps, authorizeCalls, setAllow } = fakeDeps();
  setAllow(false);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  await assert.rejects(() => call(proposeTool, { input: { target: "s3-compatible" }, emitSurface: async () => {} }));
  assert.equal(surfaceExchanges.size(), 0, "no form may be raised before the permission check passes");
  assert.ok(authorizeCalls.some((c) => c.permission === "deployments.credentials.write"));
});

test("the rendered form pre-fills non-secret hints and marks ONLY secretAccessKey as masked", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const { html, exchangeId, pending } = await raiseCredentialForm(proposeTool, { target: "s3-compatible", bucket: "hinted-bucket", region: "us-east-1" });
  assert.match(html, /value="hinted-bucket"/, "a model-supplied bucket hint must pre-fill the form");

  // Each field renders as `<input class="mcpui-input" type="..." id="mcpui-field-<name>" name="<name>" ...>`
  // (real output captured while diagnosing this test — field order within the tag is fixed by
  // `text-input.ts`'s own template, so a simple id-anchored regex reads the real `type` attribute).
  const secretInput = html.match(/<input[^>]*id="mcpui-field-secretAccessKey"[^>]*>/);
  assert.ok(secretInput, "secretAccessKey's <input> must be present");
  assert.match(secretInput![0], /type="password"/, "secretAccessKey must render masked");

  const accessKeyInput = html.match(/<input[^>]*id="mcpui-field-accessKeyId"[^>]*>/);
  assert.ok(accessKeyInput, "accessKeyId's <input> must be present");
  assert.match(accessKeyInput![0], /type="text"/, "accessKeyId must NOT render masked — it is explicitly non-secret");

  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: "credential_save" });
  await pending;
});

test("submit: a first-time save creates exactly one s3-compatible row, auto-defaulted, and NEVER echoes any field value back", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const { exchangeId, pending } = await raiseCredentialForm(proposeTool);
  const delivered = surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: VALID_FORM_SUBMISSION }, { toolId: "credential_save" });
  assert.deepEqual(delivered, { ok: true });

  const result = await pending;
  assert.deepEqual(result, { saved: true, credentialId: (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId }))[0]!.id, providerId: "s3-compatible", connected: false, connection: "auth", tokenHint: { length: 6, last4: null }, message: "6 chars. The server rejected this token." });
  assert.doesNotMatch(JSON.stringify(result), /s3cr3t|AKIAEXAMPLE/, "the secret/access key must never appear in the tool's own return value");

  const rows = await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId });
  const s3Rows = rows.filter((r) => r.vendorId === "s3-compatible");
  assert.equal(s3Rows.length, 1);
  assert.equal(s3Rows[0]!.isDefault, true, "a vendor's first-ever saved connection auto-defaults");
  assert.match(s3Rows[0]!.label, /^default-/);
  // `VALID_FORM_SUBMISSION.secretAccessKey` is "s3cr3t" — s3-compatible's primary secret is
  // `secretAccessKey`, not `accessKeyId` (`vendor-credentials/store.ts`'s `deriveTokenTail`).
  // Owner 2026-10-07: the secret access key is shorter than 12, so it exposes no characters.
  assert.equal(s3Rows[0]!.tokenTail, "", "short secrets expose only their length");
});

test("submit: a SECOND save updates the existing row rather than creating a duplicate — one row per provider, matching the admin's own flat-row UX", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

  const first = await raiseCredentialForm(tool(buildRegistrations(deps, surfaceExchanges), "credential_save"));
  surfaceExchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: VALID_FORM_SUBMISSION }, { toolId: "credential_save" });
  await first.pending;
  const originalRows = (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId })).filter((r) => r.vendorId === "s3-compatible");
  assert.equal(originalRows.length, 1);
  const originalId = originalRows[0]!.id;
  // A replacement now must be accepted before overwriting the original row.
  deps.fetchFn = async () => new Response('', { status: 200 });

  const second = await raiseCredentialForm(tool(buildRegistrations(deps, surfaceExchanges), "credential_save"));
  surfaceExchanges.deliver({ exchangeId: second.exchangeId, principalId: PRINCIPAL_ID, params: { ...VALID_FORM_SUBMISSION, bucket: "renamed-bucket", secretAccessKey: "rotated-secret" } }, { toolId: "credential_save" });
  const result = await second.pending;
  assert.deepEqual(result, { saved: true, credentialId: (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId }))[0]!.id, providerId: "s3-compatible", connected: true, connection: "connected", tokenHint: { length: 14, last4: "cret" }, message: "…cret, 14 chars. Connected." });

  const rows = (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId })).filter((r) => r.vendorId === "s3-compatible");
  assert.equal(rows.length, 1, "a second save must UPDATE the existing row, never create a second one");
  assert.equal(rows[0]!.id, originalId, "an update must preserve the row identifier");
  const resolved = await resolveForPublish({
    repo: deps.vendorCredentialSetRepo,
    loadDeployTargets: deps.loadDeployTargets!,
    sealer: deps.siteAssistantSecretSealer,
  }, { workspaceId: deps.workspaceId, id: originalId });
  assert.deepEqual(resolved?.connection, {
    providerId: "s3-compatible", ...VALID_FORM_SUBMISSION,
    bucket: "renamed-bucket", secretAccessKey: "rotated-secret",
  });
});

test("submit: a blank required field is rejected server-side with an actionable message, never a saved row — form.ts's own novalidate makes this the real enforcement point", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const { exchangeId, pending } = await raiseCredentialForm(proposeTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { ...VALID_FORM_SUBMISSION, bucket: "" } }, { toolId: "credential_save" });

  const result = (await pending) as { saved: boolean; reason: string; message: string };
  assert.equal(result.saved, false);
  assert.equal(result.reason, "invalid");
  assert.match(result.message, /bucket/);

  const rows = await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId });
  assert.equal(rows.filter((r) => r.vendorId === "s3-compatible").length, 0, "an invalid submission must not save anything");
});

test("cancel: nothing is saved, and the SAME call reports the cancellation", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const { exchangeId, pending } = await raiseCredentialForm(proposeTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: "credential_save" });
  const result = await pending;
  assert.deepEqual(result, { saved: false, cancelled: true });

  const rows = await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId });
  assert.equal(rows.filter((r) => r.vendorId === "s3-compatible").length, 0);
});

test("re-calling the tool while a form is pending opens a SEPARATE form — it does not answer the first one", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const first = await raiseCredentialForm(proposeTool);
  const second = await raiseCredentialForm(proposeTool);
  assert.notEqual(first.exchangeId, second.exchangeId);
  assert.equal(surfaceExchanges.size(), 2);

  surfaceExchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: "credential_save" });
  surfaceExchanges.deliver({ exchangeId: second.exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: "credential_save" });
  await Promise.all([first.pending, second.pending]);
});

// ---------------------------------------------------------------------------
// 6. deployment_generate_bucket_hosting_setup — plain read, no MCP-UI gate (spec §3a)
// ---------------------------------------------------------------------------

test("deployment_generate_bucket_hosting_setup requires deployments.read, checked before any content is composed", async () => {
  const { deps, authorizeCalls, setAllow } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const hostingSetupTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_generate_bucket_hosting_setup");

  setAllow(false);
  await assert.rejects(() => call(hostingSetupTool, { input: { target: "s3-compatible", bucket: "b", region: "us-east-1" } }), /is not authorized for 'deployments\.read'/);
  assert.ok(authorizeCalls.some((c) => c.permission === "deployments.read"));
});

test("deployment_generate_bucket_hosting_setup rejects an unrecognized target rather than silently returning generic guidance", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const hostingSetupTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_generate_bucket_hosting_setup");

  await assert.rejects(() => call(hostingSetupTool, { input: { target: "webhook", bucket: "b", region: "us-east-1" } }), /webhook/);
});

// 500-redact defect (RED->GREEN): `requireS3CompatibleProtocol` (shared by this tool and
// `deployment_propose_custom_provider_credential`) used to reject with a bare `Error`, which
// `@jini-ai/daemon`'s `ToolExecutor` tags `errorKind: 'internal'` — the classification
// `@jini-ai/http-kit`'s `delegatedToolExecuteRoute` SEC-005-redacts into a message-stripped 500. It
// now throws `ToolInputError`, mirroring `features/post/tool-registrations.ts`'s fix shape.
test("deployment_generate_bucket_hosting_setup: an unrecognized target is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const hostingSetupTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_generate_bucket_hosting_setup");

  await assert.rejects(
    () => call(hostingSetupTool, { input: { target: "webhook", bucket: "b", region: "us-east-1" } }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      return true;
    },
  );
});

test("deployment_propose_custom_provider_credential: an unrecognized target is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  await assert.rejects(
    () => call(proposeTool, { input: { target: "webhook" } }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      return true;
    },
  );
});

test("deployment_generate_bucket_hosting_setup: a host whose plugin module has no hosting-setup steps is refused with the reason", async () => {
  const { deps } = fakeDeps();
  const hostingSetupTool = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "deployment_generate_bucket_hosting_setup");
  await assert.rejects(
    () => call(hostingSetupTool, { input: { target: "netlify" } }),
    (err: unknown) => err instanceof ToolInputError && err.message === "netlify has no hosting-setup steps: publishing to it serves the site."
  );
});

test("blank/omitted endpoint infers plain AWS S3 and returns a bucket-substituted public-read policy JSON, no warning", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const hostingSetupTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_generate_bucket_hosting_setup");

  const result = (await call(hostingSetupTool, { input: { target: "s3-compatible", bucket: "my-bucket", region: "us-east-1" } })) as {
    provider: string;
    steps: { title: string; description: string; consoleJson?: string }[];
    warning: string;
  };
  assert.equal(result.provider, "aws");
  assert.equal(result.warning, "");
  const policyStep = result.steps.find((s) => s.consoleJson);
  assert.ok(policyStep, "AWS steps must include a real policy JSON block");
  const parsed = JSON.parse(policyStep!.consoleJson!) as { Statement: { Resource: string }[] };
  assert.equal(parsed.Statement[0]!.Resource, "arn:aws:s3:::my-bucket/*", "the bucket name must be substituted into the real policy, not a placeholder");
  assert.ok(result.steps.some((s) => /Block Public Access/i.test(s.title)), "AWS's Block Public Access guardrail must be named explicitly (spec §3a's D-14 finding)");
});

test("a Cloudflare R2 endpoint infers cloudflare-r2 and warns about the different credential system", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const hostingSetupTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_generate_bucket_hosting_setup");

  const result = (await call(hostingSetupTool, {
    input: { target: "s3-compatible", bucket: "my-bucket", region: "auto", endpoint: "https://abc123.r2.cloudflarestorage.com" },
  })) as { provider: string; warning: string };
  assert.equal(result.provider, "cloudflare-r2");
  assert.match(result.warning, /different/i);
  assert.match(result.warning, /Cloudflare/);
});

test("a DigitalOcean Spaces endpoint infers digitalocean-spaces and warns about the different credential system", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const hostingSetupTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_generate_bucket_hosting_setup");

  const result = (await call(hostingSetupTool, {
    input: { target: "s3-compatible", bucket: "my-bucket", region: "nyc3", endpoint: "https://nyc3.digitaloceanspaces.com" },
  })) as { provider: string; warning: string };
  assert.equal(result.provider, "digitalocean-spaces");
  assert.match(result.warning, /different/i);
  assert.match(result.warning, /DigitalOcean/);
});

// ---------------------------------------------------------------------------
// Characterization tests, added ahead of the 2026-08-20 complexity-reduction refactor of
// buildPreviewConfig/requireStaticPublishTarget/deployment_get_static_publish_capabilities/
// deployment_execute_static_publish's confirmation handling/deployment_propose_custom_provider_credential
// — pinning branches the existing suite above never exercised (confirmed via `c8` branch coverage,
// combined with `server/__tests__/routes/publish-site-route.test.ts` which also drives this file).
// ---------------------------------------------------------------------------

test("deployment_preview_static_publish: a github-pages preview with an explicit branch is accepted and does not throw", async () => {
  const { deps } = fakeDeps({ credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "x" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } } });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");

  const result = (await call(preview, { input: { target: "github-pages", owner: "octo", repo: "demo", branch: "release" } })) as Record<string, unknown>;
  assert.equal(result.valid, true);
});

test("deployment_preview_static_publish: a vercel preview with a teamId is accepted and does not throw", async () => {
  const { deps } = fakeDeps({ credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "x" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } } });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");

  const result = (await call(preview, { input: { target: "vercel", teamId: "team_1" } })) as Record<string, unknown>;
  assert.equal(result.valid, true);
  assert.equal(result.basePath, null);
});

test("deployment_preview_static_publish: a github-pages preview with owner/repo omitted reports the missing required field as invalid, never throws", async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: false, reason: "n/a" }; }, async isConfigured() { return { configured: false, reason: "n/a" }; } },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");

  const result = (await call(preview, { input: { target: "github-pages" } })) as Record<string, unknown>;
  assert.equal(result.valid, false);
  assert.equal(result.validationError, "'owner' (non-empty string) is required for target 'github-pages'");
});

test("deployment_preview_static_publish: an unrecognized target throws before any permission check or credential read", async () => {
  const { deps, authorizeCalls } = fakeDeps({
    allow: false,
    credentialSource: { async resolve() { throw new Error("must not be called"); }, async isConfigured() { throw new Error("must not be called"); } },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");

  // Plugin-id order since the deploy split (0030358d7): each host is its own plugin.
  await assert.rejects(() => call(preview, { input: { target: "bogus-provider" } }), {
    message: "publish target 'bogus-provider' is not available; choose one of: cloudflare-workers, cloudflare-pages, github-pages, netlify, s3-compatible, vercel",
  });
  assert.deepEqual(authorizeCalls, [], "unknown targets must fail before authorization");
});

// 500-redact defect (RED->GREEN): `requireStaticPublishTarget` (shared by this tool and
// `deployment_execute_static_publish`) used to reject with a bare `Error`, which
// `@jini-ai/daemon`'s `ToolExecutor` tags `errorKind: 'internal'` — the classification
// `@jini-ai/http-kit`'s `delegatedToolExecuteRoute` SEC-005-redacts into a message-stripped 500. It
// now throws `ToolInputError`, mirroring `features/post/tool-registrations.ts`'s fix shape.
test("deployment_preview_static_publish: an unrecognized target is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { throw new Error("must not be called"); }, async isConfigured() { throw new Error("must not be called"); } },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");

  await assert.rejects(
    () => call(preview, { input: { target: "bogus-provider" } }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      return true;
    },
  );
});

test("deployment_execute_static_publish: an unrecognized target is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { throw new Error("must not be called"); }, async isConfigured() { throw new Error("must not be called"); } },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  await assert.rejects(
    () => call(executeTool, { input: { target: "bogus-provider", projectName: "demo" } }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      return true;
    },
  );
});

test("deployment_execute_static_publish: an invalid config is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  // github-pages requires `owner`/`repo` — omitted here on purpose to trip validateStaticPublishConfig.
  await assert.rejects(
    () => call(executeTool, { input: { target: "github-pages", projectName: "demo" } }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      return true;
    },
  );
});

test("confirm: a partial outcome's deploymentId and basePath are both forwarded through to the tool result when the target reports them", async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    buildTarget: () => ({
      id: "fake",
      async publish() {
        return { targetId: "fake", url: "https://example.test/site", status: "link-delayed" as const, statusMessage: "not reachable yet", deploymentId: "dpl_123" };
      },
      async checkReachability() {
        return { reachable: false };
      },
    }),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "github-pages", owner: "octo", repo: "demo-repo", projectName: "demo-site" });

  const result = (await pending) as { deploymentId?: string; basePath?: string };
  assert.equal(result.deploymentId, "dpl_123");
  assert.equal(result.basePath, "/demo-repo");
});

test("confirm: a full success's deploymentId is forwarded through to the tool result when the target reports one", async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fake-token-never-real" }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    buildTarget: () => ({
      id: "fake",
      async publish() {
        return { targetId: "fake", url: "https://example.test/published", status: "ready" as const, deploymentId: "dpl_456" };
      },
      async checkReachability() {
        return { reachable: true, status: "ready" as const };
      },
    }),
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "vercel", projectName: "demo-site" });

  const result = (await pending) as { deploymentId?: string };
  assert.equal(result.deploymentId, "dpl_456");
});

test("confirm: with no buildTarget override injected, the REAL default buildJiniTarget dispatch runs and a credential missing a required s3-compatible field is still refused cleanly — no real network ever touched", async () => {
  const { deps } = fakeDeps({
    // No `buildTarget` — deliberately, to exercise `handlePublishConfirmationAnswer`'s own
    // `ctx.deps.buildTarget !== undefined` branch on its FALSE side (every other confirm test in
    // this file injects one). `buildS3CompatibleTargetConfig` throws before `S3CompatibleDeployTarget`'s
    // constructor (which never touches the network in its own constructor either) is even reached, so
    // this stays hermetic despite going through the real `buildJiniTarget` dispatch.
    credentialSource: {
      async resolve() {
        return { ok: true, basis: { kind: "env" as const }, token: "s3cr3t", accessKeyId: "AKIAEXAMPLE", region: "us-east-1" };
      },
      async isConfigured() {
        return { configured: true, basis: { kind: "env" as const } };
      },
    },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");

  const { pending } = await beginCall(executeTool, { target: "s3-compatible", projectName: "demo-site" });

  const result = (await pending) as { published: boolean; code: string; message: string; credentialSetup: unknown };
  assert.equal(result.published, false);
  assert.equal(result.code, "NO_CREDENTIALS_CONFIGURED");
  assert.equal(result.message, "credential is not usable for s3-compatible");
  assert.deepEqual(result.credentialSetup, {
    setupToolId: "credential_save", remedyToolId: "credential_save", prefill: { kind: "publish-host", target: "s3-compatible" },
    hint: "A missing or rejected credential may be fixed by saving it through the secure card.",
  });
  assert.doesNotMatch(result.message, /s3cr3t/);
});

test("propose-credential form: an unanswered form expires and reports 'expired', not a hang or a throw", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 1 });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const result = (await call(proposeTool, { input: { target: "s3-compatible" }, emitSurface: async () => undefined })) as {
    saved: boolean;
    cancelled: boolean;
    reason: string;
    note: string;
  };

  assert.equal(result.saved, false);
  assert.equal(result.cancelled, false);
  assert.equal(result.reason, "expired");
  assert.match(result.note, /did not respond/);
});

test("propose-credential form: a cancelled run abandons the form and reports 'abandoned', not a hang or a throw", async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");
  const controller = new AbortController();

  const ready = deferred<void>();
  const pending = call(proposeTool, { input: { target: "s3-compatible" }, emitSurface: async () => ready.resolve(), signal: controller.signal });
  await Promise.race([ready.promise, pending]);
  assert.equal(surfaceExchanges.size(), 1);

  controller.abort();

  const result = (await pending) as { saved: boolean; cancelled: boolean; reason: string; note: string };
  assert.equal(result.saved, false);
  assert.equal(result.cancelled, false);
  assert.equal(result.reason, "abandoned");
  assert.match(result.note, /closed because the run ended/);
});

test("submit: a non-Error thrown by the credential write step still returns a safe string message, never the raw thrown value", async () => {
  const { deps } = fakeDeps();
  const realRepo = deps.vendorCredentialSetRepo;
  // Since secrets_vault (9b20083b6) the write step is `vault.put`, not the legacy `insert`.
  const failingVault = new Proxy(realRepo.vault!, {
    get(target, prop) {
      if (prop === "put") return async () => { throw VALID_FORM_SUBMISSION.secretAccessKey; };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  deps.vendorCredentialSetRepo = new Proxy(realRepo, {
    get(target, prop) {
      if (prop === "vault") return failingVault;
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), "credential_save");

  const { exchangeId, pending } = await raiseCredentialForm(proposeTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: VALID_FORM_SUBMISSION }, { toolId: "credential_save" });

  const result = (await pending) as { saved: boolean; reason: string; message: string };
  assert.equal(result.saved, false);
  assert.equal(result.reason, "invalid");
  assert.equal(result.message, "Could not reach the server.");
  assert.equal(JSON.stringify(result).includes(VALID_FORM_SUBMISSION.secretAccessKey), false);
});

 test("n06: repository write runs after human approval and never before it", async (t) => {
  const captured: {value: DeployFile[] | null} = {value: null};
  const {deps} = fakeDeps({credentialSource: {async resolve() {return {ok: true, basis: { kind: "env" as const }, token: "fake"};}, async isConfigured() {return {configured: true, basis: { kind: "env" as const }};}}, buildTarget: () => fakeDeployTarget(captured)});
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  // Approval moved from the assembly wrapper to this prepared domain handler. Keep the full
  // publication assertions and answer through its real channel instead of calling it headless.
  let approvals = 0;
  const approvedStore: SurfaceExchangeStore = { ...store, deliver: (...args) => {
    approvals++;
    assert.equal(captured.value, null, 'no provider effect before human approval');
    return store.deliver(...args);
  } };
  const result = await call(tool(buildRegistrations(deps, approvedStore), "deployment_execute_static_publish"), {input: {target: "github-pages", owner: "octo", repo: "demo", projectName: "release"}, emitSurface: async () => undefined}) as {published: boolean; reachable: boolean; url: string};
  assert.equal(approvals, 1);
  assert.equal(result.published, true, JSON.stringify(result));
  assert.equal(result.reachable, true);
  assert.equal(result.url, "https://example.test/published");
  assert.notEqual(captured.value, null);
  assert.equal(store.size(), 0);
});

/** The card each fixture run answered, for tests of what the person was shown. */
const fixtureApprovalCards = new WeakMap<ToolRegistration, string>();

/** Provider/outcome assertions consume outcome surfaces; answer the separately tested approval. */
function fixturePublishEmitter({ registration, principalId, emitSurface }: {
  registration: ToolRegistration; principalId: string; emitSurface: SurfaceEmitter | undefined;
}): SurfaceEmitter | undefined {
  const publishExchanges = fixturePublishExchanges.get(registration);
  if (!emitSurface || !publishExchanges) return emitSurface;
  return async (surface: SurfaceEmission) => {
    const html = (surface.payload.resource as { resource: { text: string } }).resource.text;
    const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
    if (!match) return emitSurface(surface);
    fixtureApprovalCards.set(registration, html);
    assert.equal(publishExchanges.deliver({ exchangeId: match[1]!, principalId, params: { decision: 'confirm' } }, { toolId: registration.descriptor.id }).ok, true);
  };
}

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
/** Existing outcome assertions now follow the public job-status contract. The Job C test below
 * calls the raw handler to prove enqueue returns while export is blocked. The final surface is
 * the real job completion signal; a real export has no fixed number of event-loop turns. */
async function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  const completed = deferred<void>();
  const effectEmitter = fixturePublishEmitter({ registration, principalId: required.principal.id,
    emitSurface: emitSurface ? async surface => { completed.resolve(); await emitSurface(surface); } : undefined });
  const result = await registration.handler(required, effectEmitter ? { emitSurface: effectEmitter } : {});
  const accepted = result as { accepted?: boolean; jobId?: string } | undefined;
  if (!accepted?.accepted || !accepted.jobId) return result;
  const status = fixtureStatusTools.get(registration);
  assert.ok(status, "accepted jobs have a registered status tool");
  assert.ok(effectEmitter, "accepted publishes have a completion surface channel");
  await completed.promise;
  const snapshot = await status.handler({ ...required, input: { jobId: accepted.jobId }, signal: new AbortController().signal }, emitSurface ? { emitSurface } : {}) as { status: string; result?: unknown; error?: string };
  assert.notEqual(snapshot.status, "running", "the final surface is emitted only after the job settles");
  return snapshot.result ?? { published: false, message: snapshot.error };
}

// Cancellation during an async seal must still refuse the eventual repository write.
test("propose-credential: abort during sealing writes no credential", async () => {
  const { deps } = fakeDeps();
  const controller = new AbortController();
  const seal = deps.siteAssistantSecretSealer.seal.bind(deps.siteAssistantSecretSealer);
  deps.siteAssistantSecretSealer.seal = async input => {
    const sealed = await seal(input);
    controller.abort();
    return sealed;
  };
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const proposeTool = tool(buildRegistrations(deps, exchanges), "credential_save");
  const ready = deferred<void>();
  let exchangeId = "";
  const emitted: unknown[] = [];
  const pending = call(proposeTool, { input: { target: "s3-compatible" }, signal: controller.signal, emitSurface: async surface => {
    emitted.push(surface); exchangeId = exchangeIdFromSurface(surface); ready.resolve();
  } });
  await Promise.race([ready.promise, pending]);
  assert.deepEqual(exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: VALID_FORM_SUBMISSION }, { toolId: "credential_save" }), { ok: true });
  assert.deepEqual(await pending, { saved: false, cancelled: false, reason: "abandoned", note: "The credential form was closed because the run ended. Nothing was saved." });
  assert.deepEqual(await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId }), []);
  assert.equal(emitted.length, 1);
  assert.equal(exchanges.size(), 0);
});

test("capabilities list explicit host compatibility without leaking keys across a shared vendor", async () => {
  const { deps } = fakeDeps();
  const registry = await loadBundledDeployTargets();
  const vercel = registry.get("vercel")!;
  const variants = ["vercel-a", "vercel-b"].map(id => ({ ...vercel, descriptor: { ...vercel.descriptor, id } }));
  deps.loadDeployTargets = async () => ({ list: () => variants, get: id => variants.find(target => target.descriptor.id === id), refusals: [] });
  const saved = await createCustomCredential({ repo: new CustomCredentialVaultRepo({ vault: deps.vendorCredentialSetRepo.vault! }),
    sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen },
    { workspaceId: deps.workspaceId, label: "Production access", worksFor: ["vercel-a"], category: "hosting", baseUrl: "https://api.vercel.com", connection: { token: "synthetic-host-specific-key" } });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const result = await call(tool(buildRegistrations(deps, surfaceExchanges), "deployment_get_static_publish_capabilities")) as {
    providers: { providerId: string; credentialOrigin: string | null; savedCredentials: { id: string; worksFor: string[] }[] }[];
  };
  const a = result.providers.find(provider => provider.providerId === "vercel-a")!;
  assert.deepEqual(a.savedCredentials.map(row => [row.id, row.worksFor]), [[saved.id, ["vercel-a"]]]);
  assert.equal(a.credentialOrigin, "saved");
  assert.deepEqual(result.providers.find(provider => provider.providerId === "vercel-b")!.savedCredentials, []);
});

/** The bundled registry with Cloudflare Pages' provider inspection replaced by a recording fake. */
async function inspectingRegistry(preview: NonNullable<LoadedDeployTarget["module"]["preview"]>): Promise<DeployTargetRegistry> {
  const registry = await loadBundledDeployTargets();
  const bundled = registry.get("cloudflare-pages")!;
  const target: LoadedDeployTarget = { ...bundled, module: { ...bundled.module, preview } };
  return { ...registry, list: () => registry.list().map(entry => entry.descriptor.id === "cloudflare-pages" ? target : entry), get: id => id === "cloudflare-pages" ? target : registry.get(id) };
}

const selectedConnection: PublishCredentialSource = {
  async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "synthetic-cloudflare-token", accountId: "account", credentialId: "chosen" }; },
  async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
};

test("deployment_preview_static_publish returns the provider inspection for the person's selected connection, never the credential", async () => {
  const inspection: DeployTargetInspection = { resourceName: "jini-demo", targetId: "cloudflare-pages", hostingChanges: [{ action: "update", targetId: "cloudflare-pages", resourceName: "jini-demo" }] };
  const seen: unknown[] = [];
  const { deps } = fakeDeps({ credentialSource: selectedConnection });
  deps.loadDeployTargets = async () => inspectingRegistry(async input => { seen.push(input.credential); return inspection; });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");
  const result = (await call(preview, { input: { target: "cloudflare-pages", projectName: "demo", credentialId: "chosen" } })) as Record<string, unknown>;
  assert.deepEqual(result.providerInspection, inspection);
  assert.equal(seen.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-cloudflare-token/);
  // Without a project label (and no domain) the answer stays local-only: no provider read at all.
  const local = (await call(preview, { input: { target: "cloudflare-pages" } })) as Record<string, unknown>;
  assert.equal("providerInspection" in local, false);
  assert.equal(seen.length, 1);
});

for (const credentialId of [42, "   "]) test(`deployment_preview_static_publish refuses a malformed credentialId (${JSON.stringify(credentialId)}) before any provider read`, async () => {
  const { deps } = fakeDeps({ credentialSource: selectedConnection });
  deps.loadDeployTargets = async () => inspectingRegistry(async () => assert.fail("no provider read for a malformed connection choice"));
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const preview = tool(buildRegistrations(deps, surfaceExchanges), "deployment_preview_static_publish");
  await assert.rejects(call(preview, { input: { target: "cloudflare-pages", projectName: "demo", credentialId } }),
    /credentialId must be a non-empty string naming the person's selected connection/);
});

test("deployment_execute_static_publish sends a custom-domain publish through the shared gateway tool, refusing when it is absent", async () => {
  const { deps } = fakeDeps({ credentialSource: selectedConnection });
  deps.loadDeployTargets = async () => inspectingRegistry(async () => assert.fail("no inspection without the gateway"));
  deps.gatedMutations = undefined;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const execute = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");
  await assert.rejects(call(execute, { input: { target: "cloudflare-pages", projectName: "demo", customDomain: "example.com", credentialId: "chosen" } }),
    /DOMAIN_APPROVAL_UNAVAILABLE: The shared mutation gateway is not configured/);
});


test("static publish tool returns consent choices before export or provider writes", async () => {
  const { deps } = fakeDeps();
  deps.siteConsent = { deploymentCheck: async () => ({ code: 'CONSENT_REVIEW_REQUIRED', error: 'Review consent', blockingProblems: [], choices: [{ id: 'fix-now', label: 'Fix now', href: '/consent', action: 'Review' }, { id: 'publish-without-banner', label: 'Publish without banner', href: '/consent', action: 'Explicitly disable' }] }) };
  deps.exportSiteBound = async () => assert.fail('consent refusal cannot start an export');
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const result = await call(tool(buildRegistrations(deps, surfaceExchanges), 'deployment_execute_static_publish'), { input: { target: 'vercel', projectName: 'consent-test' } }) as { published: boolean; code: string };
  assert.equal(result.published, false); assert.equal(result.code, 'CONSENT_REVIEW_REQUIRED');
});

for (const scenario of ['saved', 'connected', 'auth', 'timeout', 'unreachable', 'throws'] as const) {
  test(`L210 post-save probe preserves ${scenario} connection outcome`, async () => {
    const { deps } = fakeDeps();
    const host: LoadedDeployTarget = {
      pluginId: 'pin-host',
      descriptor: { id: 'pin-host', label: 'Pin Host', module: 'host.mjs', configFields: [],
        credential: { vendorId: 'pin-host', tokenField: 'token', fields: [{ name: 'token', label: 'Token', required: true, secret: true }] } },
      module: { create: () => assert.fail('must not publish'),
        ...(scenario === 'saved' ? {} : { verifyCredential: async () => {
          if (scenario === 'throws') throw new Error('probe failed');
          if (scenario === 'connected') return { ok: true as const };
          if (scenario === 'auth') return { ok: false as const, reason: 'rejected' as const };
          return { ok: false as const, reason: 'unreachable' as const, ...(scenario === 'timeout' ? { statusCode: 408 } : {}) };
        } }) },
    };
    deps.loadDeployTargets = async () => ({ get: id => id === 'pin-host' ? host : undefined, list: () => [host], refusals: [] });
    const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
    const { pending, exchangeId } = await raiseCredentialForm(tool(buildRegistrations(deps, exchanges), 'credential_save'), { target: 'pin-host' });
    exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: 'fixture_token_1234' } }, { toolId: 'credential_save' });
    const result = await pending as { saved: boolean; connected: boolean; connection: string; message: string };
    assert.equal(result.saved, true);
    assert.equal(result.connected, scenario === 'connected');
    assert.equal(result.connection, scenario === 'throws' ? 'unreachable' : scenario);
    assert.doesNotMatch(result.message, /fixture_token_1234/);
    assert.equal(exchanges.size(), 0);
  });
}

test('L210 credential hints reject secret and invalid values before displaying a form', async () => {
  const { deps } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const registration = tool(buildRegistrations(deps, exchanges), 'credential_save');
  for (const [hint, message] of [
    [{ secretAccessKey: 'placeholder' }, "'secretAccessKey' is secret: the person types it into the form, never into the chat."],
    [{ bucket: 42 }, "'bucket' must be a string."],
  ] as const) {
    await assert.rejects(call(registration, { input: { target: 's3-compatible', ...hint } }),
      (error: unknown) => error instanceof ToolInputError && error.message === message);
  }
  const { pending, exchangeId, html } = await raiseCredentialForm(registration, { target: 's3-compatible', bucket: '  ', region: ' eu-west-1 ' });
  assert.ok(html.includes(' eu-west-1 '));
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: 'credential_save' });
  await pending;
  assert.equal(exchanges.size(), 0);
});

for (const available of [true, false]) test(`L210 execute consent refusal preserves service availability ${available}`, async () => {
  const { deps } = fakeDeps();
  const refusal = deploymentRefusal({ problems: [{ code: 'CONSENT_UNAVAILABLE', message: 'Consent refused.' }] });
  deps.siteConsent = available ? { deploymentCheck: async () => refusal } : undefined;
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const result = await call(tool(buildRegistrations(deps, exchanges), 'deployment_execute_static_publish'), { input: { target: 'netlify', projectName: 'pin-site' } }) as { published: boolean; cancelled: boolean; code: string };
  assert.equal(result.published, false);
  assert.equal(result.cancelled, false);
  assert.equal(result.code, 'CONSENT_REVIEW_REQUIRED');
});

test("deployment_generate_bucket_hosting_setup reports a host module's own refusal (Error or not) as a ToolInputError with its text", async () => {
  for (const thrown of [new Error("bucket names must be lowercase"), "bucket names must be lowercase"]) {
    const { deps } = fakeDeps();
    const registry = await loadBundledDeployTargets();
    const bundled = registry.get("s3-compatible")!;
    const target: LoadedDeployTarget = { ...bundled, module: { ...bundled.module, hostingSetup: () => { throw thrown; } } };
    deps.loadDeployTargets = async () => ({ ...registry, get: id => id === "s3-compatible" ? target : registry.get(id), list: () => registry.list().map(entry => entry.descriptor.id === "s3-compatible" ? target : entry) });
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const hostingSetupTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_generate_bucket_hosting_setup");
    await assert.rejects(() => call(hostingSetupTool, { input: { target: "s3-compatible", bucket: "B", region: "us-east-1" } }),
      (err: unknown) => err instanceof ToolInputError && err.message === "bucket names must be lowercase");
  }
});

test("deployment_execute_static_publish: a call cancelled while readiness is checked is abandoned before any export or publish", async () => {
  const controller = new AbortController();
  let resolves = 0;
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { resolves += 1; return { ok: false, reason: "must not be reached" }; },
      async isConfigured() { controller.abort(); return { configured: true, basis: { kind: "env" as const } }; },
    },
    buildTarget: () => assert.fail("a cancelled call must not build a target"),
  });
  let exports = 0;
  deps.exportSiteBound = async () => { exports += 1; throw new Error("a cancelled call must not export"); };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const executeTool = tool(buildRegistrations(deps, surfaceExchanges), "deployment_execute_static_publish");
  const result = await call(executeTool, { input: { target: "vercel", projectName: "demo" }, emitSurface: async () => undefined, signal: controller.signal });
  assert.deepEqual(result, { published: false, cancelled: false, reason: "abandoned" });
  assert.equal(resolves, 0);
  assert.equal(exports, 0);
});

test("hosts that declare no config or credential fields name that in their refusals", async () => {
  const registry = await loadBundledDeployTargets();
  const plain: LoadedDeployTarget = { pluginId: "plain", descriptor: { id: "plain-host", label: "Plain host", module: "targets/plain.mjs", configFields: [] },
    module: { create: () => assert.fail("refused before any target is built"), hostingSetup: () => assert.fail("refused before setup runs") } };
  const { deps } = fakeDeps();
  deps.loadDeployTargets = async () => ({ ...registry, get: id => id === "plain-host" ? plain : registry.get(id), list: () => [...registry.list(), plain] });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildRegistrations(deps, surfaceExchanges);
  await assert.rejects(() => call(tool(registrations, "deployment_execute_static_publish"), { input: { target: "plain-host", projectName: "demo", region: "eu" } }),
    (err: unknown) => err instanceof ToolInputError && err.message === "'region' is not a field of plain-host. It takes no config fields.");
  await assert.rejects(() => call(tool(registrations, "deployment_generate_bucket_hosting_setup"), { input: { target: "plain-host", bucket: "b" } }),
    (err: unknown) => err instanceof ToolInputError && err.message === "'bucket' is not a credential field of plain-host. It takes none.");
});

test('a throwing optional plugin card loader still opens and submits the default publish-host form', async () => {
  const { deps } = fakeDeps();
  deps.loadPluginCredentialCards = async () => { throw new Error('broken manifest'); };
  const host: LoadedDeployTarget = { pluginId: 'pin-host', descriptor: { id: 'pin-host', label: 'Pin Host', module: 'host.mjs', configFields: [], credential: { vendorId: 'pin-host', tokenField: 'token', fields: [{ name: 'token', label: 'Token', required: true, secret: true }] } }, module: { create: () => assert.fail('must not publish') } };
  deps.loadDeployTargets = async () => ({ get: id => id === 'pin-host' ? host : undefined, list: () => [host], refusals: [] });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const { pending, exchangeId, html } = await raiseCredentialForm(tool(buildRegistrations(deps, exchanges), 'credential_save'), { target: 'pin-host' });
  assert.match(html, /Pin Host/);
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: 'fixture_token_1234' } }, { toolId: 'credential_save' });
  assert.equal((await pending as { saved: boolean }).saved, true);
  assert.equal(exchanges.size(), 0);
});

for (const status of [401, 503]) test(`publish-host replacement HTTP ${status} keeps the old sealed key`, async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), 'credential_save');
  const first = await raiseCredentialForm(proposeTool);
  surfaceExchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: VALID_FORM_SUBMISSION }, { toolId: 'credential_save' });
  await first.pending;
  const before = await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId });
  deps.fetchFn = async () => new Response('SECRET-vendor-response', { status });
  // Registrations capture their deps when built, so the replacement form comes from a fresh build
  // that sees this status; reusing `proposeTool` would silently keep the fixture's default 401.
  const second = await raiseCredentialForm(tool(buildRegistrations(deps, surfaceExchanges), 'credential_save'));
  surfaceExchanges.deliver({ exchangeId: second.exchangeId, principalId: PRINCIPAL_ID, params: { ...VALID_FORM_SUBMISSION, secretAccessKey: 'SECRET-replacement' } }, { toolId: 'credential_save' });
  const result = await second.pending as { saved: boolean; message: string };
  assert.equal(result.saved, false);
  assert.match(result.message, status === 401 ? /refused/ : /service couldn't be reached/);
  assert.match(result.message, /previous key was kept/);
  assert.ok(!JSON.stringify(result).includes('SECRET-'));
  assert.deepEqual(await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId }), before);
});

test('publish-host update with a blank secret skips the replacement check and keeps the stored secret', async () => {
  const { deps } = fakeDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const proposeTool = tool(buildRegistrations(deps, surfaceExchanges), 'credential_save');
  const first = await raiseCredentialForm(proposeTool);
  surfaceExchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: VALID_FORM_SUBMISSION }, { toolId: 'credential_save' });
  await first.pending;
  const second = await raiseCredentialForm(proposeTool);
  surfaceExchanges.deliver({ exchangeId: second.exchangeId, principalId: PRINCIPAL_ID, params: { ...VALID_FORM_SUBMISSION, bucket: 'renamed-bucket', secretAccessKey: '' } }, { toolId: 'credential_save' });
  assert.equal((await second.pending as { saved: boolean }).saved, true);
  const [row] = (await deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: deps.workspaceId })).filter((r) => r.vendorId === 's3-compatible');
  const resolved = await resolveForPublish({ repo: deps.vendorCredentialSetRepo, loadDeployTargets: deps.loadDeployTargets!, sealer: deps.siteAssistantSecretSealer }, { workspaceId: deps.workspaceId, id: row!.id });
  assert.deepEqual(resolved?.connection, { providerId: 's3-compatible', ...VALID_FORM_SUBMISSION, bucket: 'renamed-bucket' });
});

test("capabilities offer every installed host with truthful activation and enable guidance", async () => {
  const { deps, setAllow } = fakeDeps({ credentialSource: {
    isConfigured: async () => ({ configured: false, reason: "not configured" }),
    resolve: async () => { throw new Error("Capabilities must not resolve credentials"); },
  } });
  const ids = ["host-a", "host-b", "host-c", "host-d", "host-e"];
  const targets: LoadedDeployTarget[] = ids.map(id => ({
    pluginId: id, descriptor: { id, label: id, module: "target.mjs", configFields: [] },
    module: { create: () => { throw new Error("Discovery must never publish"); } },
  }));
  const executable = targets.slice(0, 3);
  deps.loadDeployTargets = async () => ({ list: () => executable, get: id => executable.find(item => item.descriptor.id === id), refusals: [] });
  let inventoryReads = 0;
  deps.loadInstalledDeployTargets = async ({ workspaceId }) => {
    inventoryReads++; assert.equal(workspaceId, deps.workspaceId);
    return { items: targets.map(({ descriptor, pluginId }, index) => ({ descriptor, pluginId, enabled: index < 3 })), refusals: ["refused fixture"] };
  };
  const capabilities = tool(buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })), "deployment_get_static_publish_capabilities");
  const result = await call(capabilities) as { providers: { providerId: string; pluginId: string; enabled: boolean; ready: boolean; executable: boolean; credentialConfigured: boolean | null; guidance: string }[]; refusals: string[] };
  assert.deepEqual(result.providers.map(item => item.providerId), ids);
  assert.deepEqual(result.providers.map(item => item.enabled), [true, true, true, false, false]);
  assert.ok(result.providers.every(item => item.ready === false));
  assert.equal(result.providers[3]!.credentialConfigured, null);
  assert.equal(result.providers[3]!.executable, false);
  assert.match(result.providers[3]!.guidance, /host-d.*Agent Plugins/);
  assert.deepEqual(result.refusals, ["refused fixture"]);
  setAllow(false);
  await assert.rejects(call(capabilities), /deployments.read/);
  assert.equal(inventoryReads, 1, "denied reads must not enumerate installed hosts");
});

// Job C: keep provider work pending while the delegated tool returns a reusable job handle.
test('static publish returns a job before export finishes, survives call abort, and exposes scoped final results', async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const { deps, setAllow } = fakeDeps({ credentialSource: {
    resolve: async () => ({ ok: true, basis: { kind: "env" as const }, token: 'secret-canary' }),
    isConfigured: async () => ({ configured: true, basis: { kind: "env" as const } }),
  }, buildTarget: () => ({ id: 'vercel', publish: async (_input, options) => {
    options?.onProgress?.({ phase: 'uploading', totalFiles: 1, uploadedFiles: 1, deploymentCreated: true, deploymentId: 'dpl_new', url: 'https://new.test', providerStatus: 'READY' });
    return { targetId: 'vercel', url: 'https://new.test', status: 'ready', deploymentId: 'dpl_new' };
  }, checkReachability: async () => ({ reachable: true }) }) });
  const originalExport = deps.exportSiteBound;
  deps.exportSiteBound = async options => { await blocked; return originalExport(options); };
  const registrations = buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' }));
  const execute = tool(registrations, 'deployment_execute_static_publish');
  const controller = new AbortController();
  const context = { executionId: 'job-start', principal: { id: PRINCIPAL_ID }, run: { id: 'run-job' }, input: { target: 'vercel', projectName: 'demo' }, signal: controller.signal };
  try {
    const approve: SurfaceEmitter = async surface => {
      const exchangeId = exchangeIdFromSurface(surface);
      assert.equal(fixturePublishExchanges.get(execute)!.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision: 'confirm' } }, { toolId: execute.descriptor.id }).ok, true);
    };
    const accepted = await execute.handler(context, { emitSurface: approve }) as { jobId: string; status: string; published: boolean };
    assert.ok(accepted.jobId);
    assert.equal(accepted.status, 'running');
    assert.equal(accepted.published, false);
    controller.abort();
    const status = tool(registrations, 'deployment_get_static_publish_status');
    const running = await call(status, { input: { jobId: accepted.jobId } }) as { status: string; progress: { phase: string } };
    assert.equal(running.status, 'running');
    assert.equal(running.progress.phase, 'exporting');
    const retry = await execute.handler({ ...context, signal: new AbortController().signal }, { emitSurface: approve }) as { jobId: string; code: string };
    assert.equal(retry.jobId, accepted.jobId);
    assert.equal(retry.code, 'ALREADY_RUNNING');
    setAllow(false);
    await assert.rejects(call(status, { input: { jobId: accepted.jobId } }), /deployments.read/);
    setAllow(true);
    const other = buildRegistrations({ ...deps, workspaceId: 'another-site' }, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' }));
    const missing = await call(tool(other, 'deployment_get_static_publish_status'), { input: { jobId: accepted.jobId } }) as { code: string };
    assert.equal(missing.code, 'PUBLISH_JOB_NOT_FOUND');
    release();
    let finished: { status: string; result: { deploymentId: string; url: string }; progress: { uploadedFiles: number }; message: string } | undefined;
    for (let turn = 0; turn < 1000; turn++) {
      finished = await call(status, { input: { jobId: accepted.jobId } }) as NonNullable<typeof finished>;
      if (finished.status !== 'running') break;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.ok(finished);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.result.deploymentId, 'dpl_new');
    assert.equal(finished.result.url, 'https://new.test');
    assert.equal(finished.progress.uploadedFiles, 1);
    const replayedCards: unknown[] = [];
    for (let read = 0; read < 2; read++) await call(status, { input: { jobId: accepted.jobId }, emitSurface: async card => { replayedCards.push(card); } });
    assert.deepEqual(replayedCards, [], 'status polling must not emit the settled result card again');
    const recovered = await call(status, { input: { executionId: 'job-start' } }) as { jobId: string };
    assert.equal(recovered.jobId, accepted.jobId);
    assert.doesNotMatch(JSON.stringify(finished), /secret-canary/);
    const disclosure = delegatedToolErrorDisclosure({ reporter: testToolReporter() }, {});
    const interrupted = { source: 'delegated-tool-execute', toolId: 'deployment_execute_static_publish', runId: 'run-job', executionId: 'job-start', status: 'timed-out', error: 'timed-out' } as const;
    const recovery = disclosure.describeInternalError({ ...interrupted, recoveryMessage: finished.message }).message;
    assert.match(recovery, /Deployment: created/);
    assert.match(recovery, /uploaded files: 1 of 1/);
    assert.match(recovery, /dpl_new/);
    assert.match(recovery, /https:\/\/new.test/);
    assert.match(recovery, /deployment_get_static_publish_status/);
    const otherCall = disclosure.describeInternalError({ ...interrupted,
      recoveryMessage: publishJobRecoveryMessage({ statusToolId: 'deployment_get_static_publish_status' }) }).message;
    assert.match(otherCall, /Publish job status could not be confirmed for this call/);
    assert.match(otherCall, /Deployment: unknown/);
    assert.doesNotMatch(otherCall, /dpl_new/);
  } finally { release(); }
});

for (const status of ['ready', 'link-delayed'] as const) test(`public publish status retains the cookie preferences warning for ${status}`, async () => {
  const { deps } = fakeDeps({
    credentialSource: { async resolve() { return { ok: true, basis: { kind: "env" as const }, token: 'fixture-token' }; }, async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; } },
    buildTarget: () => ({ id: 'fixture', async publish() { return { targetId: 'fixture', url: 'https://example.test/published', status }; }, async checkReachability() { return { reachable: status === 'ready' }; } }),
  });
  const consentWarning = 'Cookie preferences could not be loaded. This published copy has no cookie banner.';
  const exportSite = deps.exportSiteBound;
  deps.exportSiteBound = async input => ({ ...await exportSite(input), consentWarning });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const execute = tool(buildRegistrations(deps, exchanges), 'deployment_execute_static_publish');
  const { pending, emitted } = await beginCall(execute, { target: 'vercel', projectName: 'fixture-warning' });
  const result = await pending as { published: boolean; consentWarning?: string };
  assert.equal(result.published, true);
  assert.equal(result.consentWarning, consentWarning);
  assert.ok(emitted.some(surface => surfaceHtmlAndUri(surface).html.includes(consentWarning)));
});

for (const target of ["vercel", "netlify"]) {
  test(`static publish to ${target} explains disabled comment submissions and keeps the forms warning`, async () => {
    const captured: { value: DeployFile[] | null } = { value: null };
    const { deps } = fakeDeps({
      credentialSource: {
        async resolve() { return { ok: true, basis: { kind: "env" as const }, token: "fixture-token" }; },
        async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
      },
      buildTarget: () => fakeDeployTarget(captured),
    });
    const commentForm = '<form method="post" action="/api/site/comments"><button>Comment</button></form>';
    const contactForm = '<form method="post" action="/forms/contact/submit"><button>Send</button></form>';
    deps.exportSiteBound = async ({ outputDir }) => ({
      outputDir, routes: { succeeded: [{ path: "/", kind: "home", outputFile: "index.html", data: commentForm + contactForm }], failed: [] },
      assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
    });
    const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const execute = tool(buildRegistrations(deps, exchanges), "deployment_execute_static_publish");
    const { pending } = await beginCall(execute, { target, projectName: "demo-site" });
    const result = await pending as { published: boolean; consentWarning?: string; formsWarning?: { forms: string[] } };

    assert.equal(result.published, true, "the missing comment service does not block publishing");
    const confirmation = fixtureApprovalCards.get(execute) ?? "";
    assert.match(confirmation, /\/newsletter\/confirm/, "inspect the unavailable confirmation route before approving");
    assert.match(confirmation, /\/newsletter\/unsubscribe/, "inspect the unavailable unsubscribe route before approving");
    assert.match(result.consentWarning ?? "", /\/api\/site\/comments/, "the publish result names the missing comment service");
    assert.deepEqual(result.formsWarning?.forms, ["contact"], "the forms receiver warning still covers native forms");
    const page = captured.value?.find(file => file.file === "index.html");
    assert.ok(page, "the provider receives the rewritten page");
    const html = String(page.data);
    assert.doesNotMatch(html, /action="\/api\/site\/comments"/, "comments cannot submit to the static host");
    assert.match(html, /This form needs a server to send messages\./, "the existing explanation is in the exported page");
  });
}

test("static publish approval lists disabled pages, site search, and checkout before export", async () => {
  const captured: { value: DeployFile[] | null } = { value: null };
  const { deps } = fakeDeps({
    credentialSource: {
      async resolve() { return { ok: true, basis: { kind: "env" }, token: "fixture-token" }; },
      async isConfigured() { return { configured: true, basis: { kind: "env" } }; },
    },
    buildTarget: () => fakeDeployTarget(captured),
  });
  let exports = 0;
  const originalExport = deps.exportSiteBound;
  deps.exportSiteBound = input => {
    exports++;
    return originalExport(input);
  };
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const execute = tool(buildRegistrations(deps, exchanges), "deployment_execute_static_publish");
  const cards: string[] = [];
  const result = await execute.handler({
    executionId: "fixture-warning", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" },
    input: { target: "vercel", projectName: "fixture-site" }, signal: new AbortController().signal,
  }, { emitSurface: async surface => {
    cards.push(surfaceHtmlAndUri(surface).html);
    assert.equal(exports, 0, "the card is shown before any export");
    assert.equal(exchanges.deliver({
      exchangeId: exchangeIdFromSurface(surface), principalId: PRINCIPAL_ID, params: { decision: "cancel" },
    }, { toolId: execute.descriptor.id }).ok, true);
  } }) as { published: boolean };

  assert.equal(cards.length, 1, "the existing approval card carries the warning");
  assert.equal(result.published, false);
  assert.equal(exports, 0);
  assert.equal(captured.value, null);
  assert.equal(exchanges.size(), 0);
  const card = cards.join("");
  for (const route of ["/newsletter/confirm", "/newsletter/unsubscribe", "/account", "/forgot-password",
    "/reset-password", "/admin/*", "/api/search", "/api/commerce/v1/workspaces/:workspaceId/orders",
    "/api/commerce/v1/workspaces/:workspaceId/orders/:orderId/pay", "/commerce/checkout.js"]) {
    assert.ok(card.includes(route), `the approval names ${route}`);
  }
  assert.match(card, /site search/i);
  assert.match(card, /checkout/i);
  assert.doesNotMatch(card, /\/signin\b/);
});
