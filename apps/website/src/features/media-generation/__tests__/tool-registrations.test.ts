import type { MediaImportToolDeps } from "@jini-ai/cms/media/site-import/bindings";
import { describeSiteBinding } from "#src/platform/site-dir/index";
import { SharpImageTransformer } from "@jini-ai/cms/media/node";
import { parseTovuStoreMeta } from "#src/platform/secrets/vault-kinds";
import { CREDENTIAL_MESSAGES, CredentialInputError, normalizeCredentialToken } from "@jini-ai/platform/secrets/credential-token";
import { assertCredentialFreeField } from "#src/contracts/core/credential-token";
import { MEDIA_PROVIDERS } from "@jini-ai/integrations/media-providers/catalog";
import { createTovuStoreVault } from "#src/platform/secrets/vault-kinds";
import { resolveMediaPublicUrls } from "#src/features/media/public-urls";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import type { HttpClientPort } from "@jini-ai/core/primitives";
import { createHttpClient } from "@jini-ai/platform/http/guarded";
import type { HttpResponse } from "#src/platform/http/index";
import { createContributionRegistry, createToolRegistry, type ToolExecutionOptions } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import type { ToolContributions } from "@jini-ai/core";
import assert from "node:assert/strict";
import { createNoopTracker } from "@jini-ai/observability";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import test from "node:test";
import { createHash } from "node:crypto";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import { ForbiddenError } from "@jini-ai/cms/core";

import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryMediaRepo, InMemoryBlobStore, InMemoryTransformDefinitionRepo, registerTransform } from "@jini-ai/cms/media";
import { MediaProviderCredentialSecretStoreUnconfiguredError, saveMediaProviderCredentials } from "@jini-ai/cms/media/site/provider-credential-store";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { TurnLock } from "@jini-ai/db/kernel";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { InMemoryMediaProviderCredentialRepo } from "@jini-ai/cms/media/site/provider-credential-store.memory";
import { InMemoryKeyring } from "../../webhooks/keyring.env.js";
import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { buildAssistantToolRegistrations } from "../../../assistant/tool-registrations.js";
import { assertRiskMetadataIsWirable } from "../../../assistant/__tests__/fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { persistImportedMedia } from "../../media-import/tool-registrations.js";
import { buildMediaGenerationRegistrations, contributeMediaGenerationTools } from "../tool-registrations.js";
import { type AgentToolDefinition } from "@jini-ai/core";
import { buildMediaGenerationAgentToolCatalog } from "@jini-ai/cms/media/site-generation/agent-tools";
import { IMAGE_MODEL_IDS } from "@jini-ai/integrations/media-providers/catalog";
const mediaGenerationAgentToolCatalog = buildMediaGenerationAgentToolCatalog({ imageModelIds: IMAGE_MODEL_IDS, mediaAssetReadToolId: "content_read.media_asset" });
import { mediaProviderDefinition, mediaVendorRegistry, type MediaGenerationRequest, type MediaProviderContribution, type MediaProviderRegistry, type MediaGenerationResult, type ProviderCredentials } from "@jini-ai/integrations/media-providers";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { publishedCatalogDescriptor } from "#src/assistant/__tests__/fixtures/published-catalog-descriptor";
import { createHostMediaProviderRegistry } from "../host-media-providers.js";

const MEDIA_CREDENTIAL_POLICY = { ownerKey: "tovu", legacyIds: { grok: ["xai-grok-imagine"] },
  parseMeta: ({ meta }: { meta: unknown }) => parseTovuStoreMeta({ kind: "media-provider", meta }) as { baseUrl: string | null; model: string | null } };
const MEDIA_CREDENTIAL_BINDINGS = { vaultPolicy: MEDIA_CREDENTIAL_POLICY,
  credentialPolicy: { assertCredentialFreeField, normalizeCredentialToken }, builtInProviderIds: new Set(MEDIA_PROVIDERS.map(provider => provider.id)),
  credentialInputMessage: ({ error }: { error: unknown }) => error instanceof CredentialInputError ? error.message : undefined,
  storageMessage: CREDENTIAL_MESSAGES.storage, sha256Hex: ({ text }: { text: string }) => createHash("sha256").update(text).digest("hex"),
  createVault: (required: Omit<Parameters<typeof createTovuStoreVault>[0], "kind">) => createTovuStoreVault({ ...required, kind: "media-provider" }),
};


const contributions: ToolContributions<Parameters<typeof buildAssistantToolRegistrations>[0], NonNullable<NonNullable<Parameters<typeof buildAssistantToolRegistrations>[1]>["surfaces"]>> = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }) => contribution.domain }),
};

/** A `KeyringPort` that always fails — simulates a missing/rotated `TOVU_SITE_KEY`
 *  without touching real env state. Same local-duplicate idiom every other credential-store test in
 *  this codebase uses (e.g. `media/__tests__/provider-credential-store.test.ts`'s own copy). */
class BrokenKeyring implements KeyringPort {
  async activeKey(): Promise<{ readonly keyId: string }> {
    throw new Error("no site key: TOVU_SITE_KEY is not set");
  }
  async deriveSigningSecret(): Promise<Uint8Array> {
    throw new Error("no site key");
  }
  async derive(): Promise<Uint8Array> {
    throw new Error("no site key");
  }
}

/**
 * Covers `media_generate_asset`: catalog completeness, the "no credential configured" fail-closed
 * path (nothing written, nothing generated), the real decrypt -> generate -> upload -> publicUrl
 * pipeline against a FAKE `generateMedia` (never a real network call — see Jini's
 * `MediaGenerationHostToolDeps.generateMedia` contract for why this seam exists), default-vs-explicit
 * model selection, and the authorization half (this domain's own inline `requireToolPermission`
 * call, mirroring `tool-registrations.media.test.ts`'s identical structure for the sibling domain).
 */

contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeMediaGenerationTools({ resolvePublicUrls: resolveMediaPublicUrls }) });

const WORKSPACE_ID = "ws-media-generation-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-02T00:00:00.000Z";
const FAKE_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function fakeGenerateMedia(
  recorded: Array<{ request: MediaGenerationRequest; credentials: ProviderCredentials; options: { providerId: string; allowStubFallback: boolean } }>
): (
  required: { request: MediaGenerationRequest; credentials: ProviderCredentials; options: { providerId: string; allowStubFallback: boolean } },
  optional?: { signal?: AbortSignal }
) => Promise<MediaGenerationResult> {
  return async ({ request, credentials, options }) => {
    recorded.push({ request, credentials, options });
    return { bytes: FAKE_PNG_BYTES, providerNote: "fake/test", providerId: options.providerId, usedStubFallback: false, warnings: [] };
  };
}

async function seedPublicTransform(transformDefinitionRepo: InMemoryTransformDefinitionRepo): Promise<void> {
  await registerTransform({
    deps: { transformRepo: transformDefinitionRepo, idGen: { newId: () => "transform-public-v1" }, clock: createFakeClock({ startIso: NOW }) },
    input: { workspaceId: WORKSPACE_ID, name: "public", params: { format: "webp" }, owner: "core" },
  });
}

function fakeRouteDeps(
  options: {
    allow?: boolean;
    withCredential?: boolean;
    httpClient?: HttpClientPort;
    /** Pass `null` to omit the field entirely, so the handler falls through to the REAL
     *  `defaultGenerateMedia` (the real dispatch engine) instead of this file's injected fake — only
     *  safe with a deterministic guarded HTTP port, or scenarios proven never to reach a network call (the stub-fallback tests below, where
     *  the selected model's provider has no adapter registered at all). Omitted/`undefined` uses the
     *  fake, as before. */
    generateMedia?:
      | ((required: { request: MediaGenerationRequest; credentials: ProviderCredentials; options: { providerId: string; allowStubFallback: boolean } }, optional?: { signal?: AbortSignal }) => Promise<MediaGenerationResult>)
      | null;
    /** Defaults to `{}` (no env vars at all) — deliberately NOT the real `process.env` — so no test
     *  here can pass or fail depending on what happens to be set on the machine running it. Tests
     *  that need the env-fallback path pass their own fixed map. */
    env?: NodeJS.ProcessEnv;
    /** Defaults to a fresh built-in-only registry (what `app.ts` composes). */
    mediaProviderRegistry?: MediaProviderRegistry;
  } = {}
) {
  const allow = options.allow ?? true;
  const captures: Parameters<Tracker["capture"]>[] = [];
  const mediaRepo = new InMemoryMediaRepo({});
  const assetBlobRepo = new InMemoryAssetBlobRepo({});
  const assetRenditionRepo = new InMemoryAssetRenditionRepo({});
  const blobStore = new InMemoryBlobStore();
  const mediaContentTypeStore = new InMemoryMediaContentTypeStore();
  const transformDefinitionRepo = new InMemoryTransformDefinitionRepo({});
  let counter = 0;
  const idGen = { newId: () => `id-${++counter}` };
  const mediaProviderCredentialRepo = new InMemoryMediaProviderCredentialRepo({ vault: new InMemoryVaultRepo({}), policy: MEDIA_CREDENTIAL_POLICY, providerWrites: new TurnLock(), idGen });
  const keyring = new InMemoryKeyring();
  const siteAssistantSecretSealer = new AesGcmSecretSealer({ keyring });
  const authorizeCalls: Array<Record<string, unknown>> = [];
  const generateCalls: Array<{ request: MediaGenerationRequest; credentials: ProviderCredentials; options: { providerId: string; allowStubFallback: boolean } }> = [];

  const deps = {
    createHash, siteBinding: describeSiteBinding(),
    workspaceId: WORKSPACE_ID,
    tracker: { ...createNoopTracker({}), capture: (...args: Parameters<Tracker["capture"]>) => { captures.push(args); } },
    clock: createFakeClock({ startIso: NOW }),
    idGen,
    mediaRepo,
    assetBlobRepo,
    assetRenditionRepo,
    blobStore,
    mediaContentTypeStore,
    transformDefinitionRepo,
    mediaProviderCredentialRepo,
    siteAssistantSecretSealer,
    mediaImportHttpClient: { send: async () => assert.fail("the import parity fixture must not request remote media") },
    mediaGenerationHttpClient: options.httpClient ?? {
      send: async () => { throw new Error("fixture forbids external media HTTP"); },
    },
    mediaProviderRegistry: options.mediaProviderRegistry ?? createHostMediaProviderRegistry(),
    generateMedia: options.generateMedia === null ? undefined : (options.generateMedia ?? fakeGenerateMedia(generateCalls)),
    env: options.env ?? {},
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  } satisfies Parameters<typeof buildMediaGenerationRegistrations>[0] & MediaImportToolDeps;

  return { captures, deps: deps as unknown as RegistryDepsWithoutLimiter, blobStore, assetBlobRepo, mediaContentTypeStore, mediaRepo, transformDefinitionRepo, mediaProviderCredentialRepo, siteAssistantSecretSealer, keyring, authorizeCalls, generateCalls };
}

/** Seeds a real, decryptable "openai" credential row through the actual write path
 *  (`saveMediaProviderCredentials`), so `resolveMediaProviderCredential` inside the handler decrypts
 *  genuine ciphertext rather than a hand-built fixture. Takes the WHOLE `fakeRouteDeps()` fixture
 *  (not just its `deps`) because the repo/sealer/keyring instances it needs are returned alongside
 *  `deps`, not readable off `deps` itself — `RouteDeps` has no `keyring` field of its own; only this
 *  test's own seeding needs one. */
async function seedOpenAiCredential(fixture: Pick<ReturnType<typeof fakeRouteDeps>, "mediaProviderCredentialRepo" | "siteAssistantSecretSealer" | "keyring" | "deps">): Promise<void> {
  await saveMediaProviderCredentials(
    { deps: { ...MEDIA_CREDENTIAL_BINDINGS, idGen: fixture.deps.idGen, repo: fixture.mediaProviderCredentialRepo, sealer: fixture.siteAssistantSecretSealer, keyring: fixture.keyring, clock: createFakeClock({ startIso: NOW }) }, input: { workspaceId: WORKSPACE_ID, providers: { openai: { apiKey: "sk-real-test-key-7777", baseUrl: "https://api.openai.com/v1" } } } }
  );
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

test("Stop while resolving an image credential starts no paid call and saves nothing", async (t) => {
  await t.test("Stop during credential resolution", async (t) => {
    const fixture = fakeRouteDeps();
    await seedOpenAiCredential(fixture);
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const open = fixture.siteAssistantSecretSealer.open.bind(fixture.siteAssistantSecretSealer);
    t.mock.method(fixture.siteAssistantSecretSealer, "open", async (...args: Parameters<typeof open>) => {
      entered();
      await gate;
      return open(...args);
    });
    const put = t.mock.method(fixture.blobStore, "put");
    const putIfAbsent = t.mock.method(fixture.blobStore, "putIfAbsent");
    const abort = new AbortController();
    const pending = wired("media_generate_asset", fixture.deps).handler({ ...executionContext({ prompt: "a logo", model: "gpt-image-2" }), signal: abort.signal });
    await waiting;
    abort.abort();
    release();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(fixture.generateCalls.length, 0);
    assert.equal(put.mock.callCount(), 0);
    assert.equal(putIfAbsent.mock.callCount(), 0);
    assert.deepEqual(await fixture.mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);
  });
  await t.test("a live generator observes Stop", async (t) => {
    let entered!: () => void;
    let release!: () => void;
    let observed: AbortSignal | undefined;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fixture = fakeRouteDeps({ generateMedia: async ({ options }, optional) => {
      observed = optional?.signal;
      entered();
      await gate;
      return { bytes: FAKE_PNG_BYTES, providerNote: "fake/test", providerId: options.providerId, usedStubFallback: false, warnings: [] };
    } });
    await seedOpenAiCredential(fixture);
    const put = t.mock.method(fixture.blobStore, "put");
    const putIfAbsent = t.mock.method(fixture.blobStore, "putIfAbsent");
    const abort = new AbortController();
    const pending = wired("media_generate_asset", fixture.deps).handler({ ...executionContext({ prompt: "a logo", model: "gpt-image-2" }), signal: abort.signal });
    await waiting;
    abort.abort();
    release();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(observed, abort.signal);
    assert.equal(observed?.aborted, true);
    assert.equal(put.mock.callCount(), 0);
    assert.equal(putIfAbsent.mock.callCount(), 0);
    assert.deepEqual(await fixture.mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);
  });
});

test("generated assets stamp the acting principal independently of the model and credit", async () => {
  const fixture = fakeRouteDeps();
  await seedOpenAiCredential(fixture);
  const result = await wired("media_generate_asset", fixture.deps).handler(executionContext({
    prompt: "A green bicycle", credit: "Editorial credit", createdBy: "forged-source-actor",
  })) as { media: { id: string; createdBy: string } };
  assert.equal(result.media.createdBy, PRINCIPAL_ID);
  const stored = await fixture.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: result.media.id });
  assert.ok(stored);
  assert.equal((stored as { createdBy?: string }).createdBy, PRINCIPAL_ID);
  assert.deepEqual(stored.source.provenance, { kind: 'generated', model: "gpt-image-2", provider: "openai" });
  assert.equal(stored.credit, "Editorial credit");
  assert.deepEqual(fixture.captures.map(([event]) => event), [{ name: "media_uploaded", userId: PRINCIPAL_ID }]);
});

test("a failed chat preview never loses the generated media result or its placeholder flag", async (t) => {
  const fixture = fakeRouteDeps();
  await seedOpenAiCredential(fixture);
  const imageCodec = new SharpImageTransformer();
  const encode = t.mock.method(imageCodec, "encode", async () => { throw new Error("cannot encode preview"); });
  const deps = { ...fixture.deps, imageCodec };
  const result = await wired("media_generate_asset", deps).handler(executionContext({ prompt: "saved image" })) as { media: { id: string; placeholder: boolean } };
  assert.equal(result.media.placeholder, false);
  const stored = await fixture.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: result.media.id });
  assert.equal(stored?.source.sha256, createHash("sha256").update(FAKE_PNG_BYTES).digest("hex"));
  assert.equal(encode.mock.callCount(), 1);
});

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = mediaGenerationAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

type Surfaces = NonNullable<Parameters<typeof buildAssistantToolRegistrations>[1]>["surfaces"];

function mediaGenerationRegistrations(deps: RegistryDepsWithoutLimiter, surfaces?: Surfaces): Map<string, ToolRegistration> {
  return new Map(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces, options: { contributions } }).filter((r) => r.descriptor.id.startsWith("media_generate")).map((r) => [r.descriptor.id, r]));
}

type CardAnswer = { decision?: "confirm" | "cancel"; cards?: string[] };

/** The wired tool with the owner clicking `decision` on its approval card, as the chat does.
 * `cards` collects the HTML of each card drawn. */
function wired(toolId: string, deps: RegistryDepsWithoutLimiter, { decision = "confirm", cards = [] }: CardAnswer = {}): ToolRegistration {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const found = mediaGenerationRegistrations(deps, { surfaceExchanges }).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  const emitSurface: NonNullable<ToolExecutionOptions["emitSurface"]> = async (emission) => {
    const html = (emission.payload as { resource?: { resource?: { text?: string } } }).resource?.resource?.text ?? "";
    const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
    if (!exchangeId) return;
    cards.push(html);
    setImmediate(() => surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision } }, { toolId }));
  };
  return { ...found, handler: (ctx, options) => found.handler(ctx, { ...options, emitSurface }) };
}

// ---------------------------------------------------------------------------
// 1. Catalog completeness and published contract
// ---------------------------------------------------------------------------

test("exactly one tool is wired: media_generate_asset", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...mediaGenerationRegistrations(deps).keys()], ["media_generate_asset"]);
});

type ModelEnumSchema = { properties: { model: { enum: string[] } } };
/** The host mounts the xAI plugin by default: its image model follows the catalog's built-in enum. */
const HOST_PLUGIN_IMAGE_MODELS = ["grok-imagine-image"];
function withHostPluginModels<T>(schema: T): T {
  const typed = schema as T & ModelEnumSchema;
  return { ...typed, properties: { ...typed.properties, model: { ...typed.properties.model, enum: [...typed.properties.model.enum, ...HOST_PLUGIN_IMAGE_MODELS] } } };
}

test("media_generate_asset publishes its catalog entry's inputSchema and description", () => {
  const { deps } = fakeRouteDeps();
  const registration = wired("media_generate_asset", deps);
  assert.ok(registration.descriptor.inputSchema);
  const published = publishedCatalogDescriptor({ registration, entry: catalogEntry("media_generate_asset") });
  assert.deepEqual(registration.descriptor.inputSchema, withHostPluginModels(published.inputSchema));
  assert.equal(registration.descriptor.description, published.description);
  // Jini routes setup copy-first (credential_copy_from_project), keeping credential_save as the fallback,
  // then exactly one retry after the key is saved.
  assert.equal(registration.descriptor.description?.includes("Open credential_copy_from_project first so the user can select a saved key or enter a new one."), true);
  assert.equal(registration.descriptor.description?.includes("If the picker is unavailable, use credential_save with kind media-provider. After saving the key, retry the original request once."), true);
  assert.equal(registration.descriptor.description?.includes("Do not retry"), false);
});

test("generation asks on the site's own card before anything reaches the provider, and a no starts nothing", async () => {
  const fixture = fakeRouteDeps();
  await seedOpenAiCredential(fixture);
  const cards: string[] = [];
  const registration = wired("media_generate_asset", fixture.deps, { decision: "cancel", cards });
  // The executor's gate draws no card here, so the site's card must replace it.
  assert.equal(registration.descriptor.requiresConfirmation, undefined);
  const result = await registration.handler(executionContext({ prompt: "a logo" }));
  assert.equal(cards.length, 1);
  assert.match(cards[0]!, /may charge/);
  assert.equal(fixture.generateCalls.length, 0);
  assert.deepEqual(result, { executed: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
});

test("through the real executor, one card: a yes calls the provider once and a no never does", async () => {
  for (const [decision, calls] of [["cancel", 0], ["confirm", 1]] as const) {
    const fixture = fakeRouteDeps();
    await seedOpenAiCredential(fixture);
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const registry = createToolRegistry({});
    registry.register(mediaGenerationRegistrations(fixture.deps, { surfaceExchanges }).get("media_generate_asset")!);
    let cards = 0;
    const emitSurface: NonNullable<ToolExecutionOptions["emitSurface"]> = async (emission) => {
      const html = (emission.payload as { resource?: { resource?: { text?: string } } }).resource?.resource?.text ?? "";
      const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
      if (!exchangeId) return;
      cards += 1;
      setImmediate(() => surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision } }, { toolId: "media_generate_asset" }));
    };

    const result = await createToolExecutor({ registry }).execute(
      { toolId: "media_generate_asset", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input: { prompt: "a logo" } }, { emitSurface });

    assert.equal(result.status, "completed", String(result.error));
    assert.equal(cards, 1, decision);
    assert.equal(fixture.generateCalls.length, calls, decision);
  }
});

test("a run nobody is watching is told to use a chat, before anything reaches the provider", async () => {
  const fixture = fakeRouteDeps();
  await seedOpenAiCredential(fixture);
  const registry = createToolRegistry({});
  registry.register(wired("media_generate_asset", fixture.deps));
  const result = await createToolExecutor({ registry }).execute({ toolId: "media_generate_asset", principal: { id: PRINCIPAL_ID }, run: { id: "run-1", unattended: true }, input: { prompt: "a logo" } });
  assert.equal(result.status, "failed");
  assert.match(String(result.error), /Use this tool from a chat where someone can approve the action/);
  assert.equal(fixture.generateCalls.length, 0);
});

test("the real catalog and this wiring layer's own risk classification agree", () => {
  assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: "media_generate_asset", catalogEntry: catalogEntry("media_generate_asset") }, { contributions: contributions }));
});

// ---------------------------------------------------------------------------
// 2. No credential configured — fails closed, nothing written, nothing generated
// ---------------------------------------------------------------------------

test("no OpenAI credential configured: returns the secure-card diagnostic, calls neither generateMedia nor uploadMedia", async () => {
  const { deps, mediaRepo, generateCalls } = fakeRouteDeps();

  const result = await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a red bicycle" })) as { generated: boolean; message: string; credentialSetup: unknown };
  assert.equal(result.generated, false);
  assert.ok(result.message.endsWith(" Call credential_copy_from_project FIRST to choose from Shared Keys or keys saved on other sites; the picker includes 'Enter a new key'. Call credential_save directly only if credential_copy_from_project is unavailable. Never ask the person to create a token before showing the picker. If the picker tool is unavailable, use kind media-provider with credential_save."));
  assert.deepEqual(result.credentialSetup, {
    setupToolId: "credential_save", remedyToolId: "credential_save", prefill: { kind: "media-provider", target: "openai" },
    hint: "A missing or rejected credential may be fixed by saving it through the secure card.",
  });

  assert.equal(generateCalls.length, 0, "the vendor must never be called when there is no credential to call it with");
  assert.deepEqual(await mediaRepo.list({ workspaceId: WORKSPACE_ID }), [], "nothing may be written when generation never ran");
});

test("a legacy credential saved with baseUrl/model but no key yet is treated the same as no credential at all", async () => {
  const { deps, mediaProviderCredentialRepo, generateCalls } = fakeRouteDeps();
  // New credential creates require a key; seed the legacy keyless row directly to exercise reads.
  await mediaProviderCredentialRepo.upsert({
    workspaceId: WORKSPACE_ID, providerId: "openai", baseUrl: "https://api.openai.com/v1", model: null,
    sealed: null, keyTail: null, aadVersion: 0, createdAt: NOW, updatedAt: NOW,
  });

  const result = await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a red bicycle" })) as { generated: boolean; credentialSetup: { setupToolId: string } };
  assert.equal(result.generated, false);
  assert.equal(result.credentialSetup.setupToolId, "credential_save");
  assert.equal(generateCalls.length, 0);
});

// ---------------------------------------------------------------------------
// 3. The real pipeline: decrypt -> generate -> upload -> content-type -> publicUrl
// ---------------------------------------------------------------------------

test("with a saved credential: generates through the injected seam, uploads the bytes, and returns the same view shape media_upload_asset returns", async () => {
  const fixture = fakeRouteDeps();
  const { deps, blobStore, assetBlobRepo, transformDefinitionRepo, generateCalls } = fixture;
  await seedOpenAiCredential(fixture);
  await seedPublicTransform(transformDefinitionRepo);

  const out = (await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a red bicycle on a beach" }))) as {
    media: { id: string; slug: string; title: string; alt: string; caption: string; credit: string; sha256: string; status: string; version: number; placeholder: boolean; publicUrl: string | null; createdBy: string | null };
  };

  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0]!.request.prompt, "a red bicycle on a beach");
  assert.equal(generateCalls[0]!.request.model, "gpt-image-2", "default model must be gpt-image-2 when omitted");
  assert.equal(generateCalls[0]!.request.surface, "image");
  assert.equal(generateCalls[0]!.credentials.apiKey, "sk-real-test-key-7777", "the decrypted key must reach the generation call");
  assert.equal(generateCalls[0]!.credentials.baseUrl, "https://api.openai.com/v1");

  assert.equal(out.media.status, "active");
  assert.equal(out.media.version, 1);
  assert.ok(out.media.id);
  assert.ok(out.media.sha256, "the uploaded bytes must be hashed like any other upload");
  assert.equal(out.media.sha256, createHash("sha256").update(FAKE_PNG_BYTES).digest("hex"));
  const blob = await assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: out.media.sha256 });
  assert.ok(blob);
  const storedBytes = await blobStore.get({ storageKey: blob.storageKey });
  assert.deepEqual(Buffer.from(storedBytes), FAKE_PNG_BYTES, "binary renderer bytes survive the upload unchanged");
  assert.equal(createHash("sha256").update(storedBytes).digest("hex"), out.media.sha256);
  assert.equal(out.media.publicUrl, `/m/${out.media.slug}/public.v1/image.webp?v=${out.media.sha256.slice(0, 12)}`);
  assert.equal(out.media.placeholder, false, "a real (non-stub) generation must report placeholder:false");
  // Jini 0.7.5 media views also carry the asset's provenance as `source`, like media_upload_asset's.
  assert.deepEqual(Object.keys(out.media).sort(), ["alt", "caption", "createdBy", "credit", "id", "placeholder", "publicUrl", "sha256", "slug", "source", "status", "title", "version"]);
  assert.equal(out.media.createdBy, PRINCIPAL_ID, "the view carries the acting principal, like media_upload_asset's");
});

test("an explicit model is passed through instead of the default", async () => {
  const fixture = fakeRouteDeps();
  const { deps, transformDefinitionRepo, generateCalls } = fixture;
  await seedOpenAiCredential(fixture);
  await seedPublicTransform(transformDefinitionRepo);

  await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a logo", model: "dall-e-3" }));

  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0]!.request.model, "dall-e-3");
});

test("the generated asset's content type is recorded (image/png) so it appears correctly typed in media_list_assets", async () => {
  const fixture = fakeRouteDeps();
  const { deps, mediaRepo, mediaContentTypeStore } = fixture;
  await seedOpenAiCredential(fixture);

  const out = (await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a logo" }))) as { media: { sha256: string } };
  const [stored] = await mediaRepo.list({ workspaceId: WORKSPACE_ID });
  assert.equal(stored?.source.sha256, out.media.sha256);
  const contentTypes = await mediaContentTypeStore.getMany({ workspaceId: WORKSPACE_ID, sha256s: [out.media.sha256] });
  assert.equal(contentTypes.get(out.media.sha256), "image/png");
});

test("an unsupported model id is rejected with the schema attached for retry, and generateMedia is never called", async () => {
  // A credential IS configured — otherwise a rejection could come from "no credential configured"
  // instead of the model check this test targets, masking a regression in the validation itself.
  const fixture = fakeRouteDeps();
  const { deps, generateCalls } = fixture;
  await seedOpenAiCredential(fixture);

  const error = await wired("media_generate_asset", deps)
    .handler(executionContext({ prompt: "a logo", model: "some-other-vendor-model" }))
    .then(() => null, (e: unknown) => e as Error);

  assert.ok(error, "an unsupported model must reject");
  assert.match(error.message, /'model' must be a registered image model — got 'some-other-vendor-model'/);
  assert.match(error.message, /"additionalProperties":false/, "the published schema must travel with the failure, per withSchemaOnRejection");
  assert.equal(generateCalls.length, 0, "an invalid model must never reach the vendor call");
});

// ---------------------------------------------------------------------------
// 3a. Which model and vendor made the image (owner request 2026-11-13)
// ---------------------------------------------------------------------------

type ModelReport = { media: { id: string; placeholder: boolean }; model: string; provider: string };

async function storedProvenance(fixture: ReturnType<typeof fakeRouteDeps>, id: string): Promise<unknown> {
  const stored = await fixture.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id });
  assert.ok(stored, "the generated asset must be stored");
  return stored.source.provenance;
}

test("the result and the stored asset name the default-resolved model and its vendor", async () => {
  const fixture = fakeRouteDeps();
  await seedOpenAiCredential(fixture);
  const out = await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "a red bicycle" })) as ModelReport;
  assert.equal(out.model, "gpt-image-2");
  assert.equal(out.provider, "openai");
  assert.deepEqual(await storedProvenance(fixture, out.media.id), { kind: "generated", model: "gpt-image-2", provider: "openai" });
});

test("the result and the stored asset name an explicitly chosen model and its vendor", async () => {
  const fixture = fakeRouteDeps({ env: { GEMINI_API_KEY: "env-gemini-key" } });
  const out = await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "a red circle", model: "gemini-3.1-flash-image-preview" })) as ModelReport;
  assert.equal(out.model, "gemini-3.1-flash-image-preview");
  assert.equal(out.provider, "nanobanana");
  assert.deepEqual(await storedProvenance(fixture, out.media.id), { kind: "generated", model: "gemini-3.1-flash-image-preview", provider: "nanobanana" });
});

test("the vendor reported is the one the engine actually used, not only the catalog's guess", async () => {
  const fixture = fakeRouteDeps({ generateMedia: async () => ({ bytes: FAKE_PNG_BYTES, providerNote: "override", providerId: "custom-image", usedStubFallback: false, warnings: [] }) });
  await seedOpenAiCredential(fixture);
  const out = await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "a logo", model: "gpt-image-2" })) as ModelReport;
  assert.equal(out.provider, "custom-image");
  assert.deepEqual(await storedProvenance(fixture, out.media.id), { kind: "generated", model: "gpt-image-2", provider: "custom-image" });
});

test("a placeholder says so: the result names what was asked for, and the library never credits the model with the stand-in", async () => {
  const fixture = fakeRouteDeps({ generateMedia: async ({ options }) => ({ bytes: FAKE_PNG_BYTES, providerNote: "stub", providerId: options.providerId, usedStubFallback: true, warnings: [] }) });
  const out = await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "Placeholder", model: "gpt-image-2", allowStubFallback: true })) as ModelReport;
  assert.equal(out.media.placeholder, true);
  assert.equal(out.model, "gpt-image-2");
  assert.equal(out.provider, "openai");
  assert.deepEqual(await storedProvenance(fixture, out.media.id), { kind: "generated" });
});

test("the tool description tells the assistant to name the model and vendor it used", () => {
  const { description } = catalogEntry("media_generate_asset");
  // Jini 0.7.4x names the returned fields in plain words (no backticks) in its Returns section.
  assert.match(description, /\nReturns: [^\n]*Tell the user the returned model and provider, or identify the image as a stand-in when placeholder is true\./);
});

// ---------------------------------------------------------------------------
// 3b. Multi-provider model resolution + credential precedence (2026-09-02 follow-up)
// ---------------------------------------------------------------------------

test("a non-OpenAI model (nanobanana) with no saved credential falls back to the injected env credential", async () => {
  const { deps, generateCalls } = fakeRouteDeps({ env: { GEMINI_API_KEY: "env-gemini-key" } });

  await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a red circle", model: "gemini-3.1-flash-image-preview" }));

  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0]!.options.providerId, "nanobanana", "the provider id must be resolved from the selected model, not hardcoded to openai");
  assert.equal(generateCalls[0]!.credentials.apiKey, "env-gemini-key");
  assert.equal(generateCalls[0]!.request.model, "gemini-3.1-flash-image-preview");
});

test("no model specified, no OpenAI credential anywhere, but a different vendor's env credential IS set: the default resolves to a model that vendor can actually generate with, not a hardcoded OpenAI id that always fails here", async () => {
  const { deps, generateCalls } = fakeRouteDeps({ env: { GEMINI_API_KEY: "env-gemini-key" } });

  await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a red circle" }));

  assert.equal(generateCalls.length, 1, "must not reject with 'no OpenAI credential configured' when a different vendor is actually usable");
  assert.equal(generateCalls[0]!.options.providerId, "nanobanana", "default must resolve to the one provider with an actual credential, not stay hardcoded to openai");
  assert.equal(generateCalls[0]!.request.model, "gemini-3.1-flash-image-preview");
  assert.equal(generateCalls[0]!.credentials.apiKey, "env-gemini-key");
});

test("an omitted model uses the image model saved with the provider credential", async () => {
  const fixture = fakeRouteDeps({ env: { OPENAI_API_KEY: "env-key-must-be-ignored" } });
  await saveMediaProviderCredentials(
    { deps: { ...MEDIA_CREDENTIAL_BINDINGS, idGen: fixture.deps.idGen, repo: fixture.mediaProviderCredentialRepo, sealer: fixture.siteAssistantSecretSealer, keyring: fixture.keyring, clock: createFakeClock({ startIso: NOW }) }, input: { workspaceId: WORKSPACE_ID, providers: { openai: { apiKey: "sk-real-test-key-7777", model: "dall-e-3" } } } }
  );

  await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "a logo" }));

  assert.equal(fixture.generateCalls[0]!.request.model, "dall-e-3", "an omitted model selects the saved credential's advertised image model");
});

test("a saved credential wins over the env fallback even when both are present", async () => {
  const fixture = fakeRouteDeps({ env: { OPENAI_API_KEY: "env-key-must-be-ignored" } });
  const { deps, generateCalls } = fixture;
  await seedOpenAiCredential(fixture);

  await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a logo" }));

  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0]!.credentials.apiKey, "sk-real-test-key-7777", "the SAVED key must win, not the env one");
});

test("a saved credential that fails to decrypt throws its own error and never falls through to env", async () => {
  const fixture = fakeRouteDeps({ env: { OPENAI_API_KEY: "env-key-must-never-be-used" } });
  await seedOpenAiCredential(fixture);
  // Same repo (holds the already-seeded row), but a sealer built on a keyring that can never derive
  // the key it was sealed with — simulates a rotated/missing site key without touching real env
  // state (same idiom `media/__tests__/provider-credential-store.test.ts` already establishes).
  const brokenDeps = { ...fixture.deps, siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring: new BrokenKeyring() }) };

  await assert.rejects(
    () => wired("media_generate_asset", brokenDeps).handler(executionContext({ prompt: "a logo" })),
    (error: unknown) => {
      assert.ok(error instanceof MediaProviderCredentialSecretStoreUnconfiguredError, `expected MediaProviderCredentialSecretStoreUnconfiguredError, got ${String(error)}`);
      return true;
    }
  );
  assert.equal(fixture.generateCalls.length, 0, "a broken saved credential must never silently fall through to the env key and generate anyway");
});

test("no credential anywhere (saved or env) names the selected model's vendor, not always 'OpenAI'", async () => {
  const { deps, mediaRepo, generateCalls } = fakeRouteDeps({ env: {} });

  const result = await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a red circle", model: "gemini-3.1-flash-image-preview" })) as { generated: boolean; message: string; credentialSetup: unknown };
  assert.equal(result.generated, false);
  assert.equal(result.message,
    "media_generate_asset: no Nano Banana media-provider credential is configured for this workspace (also checked GOOGLE_API_KEY, GEMINI_API_KEY in this process's environment — none were set). " +
    "Call credential_save with kind media-provider to open a human key form, or an operator can add one in the admin under Media -> \"Media providers\" (Access Tokens' " +
    "counterpart for generation vendors) then retry this tool once with the same model. " +
    "this will not resolve without that credential being added. " +
    "Call credential_copy_from_project FIRST to choose from Shared Keys or keys saved on other sites; the picker includes 'Enter a new key'. Call credential_save directly only if credential_copy_from_project is unavailable. Never ask the person to create a token before showing the picker. If the picker tool is unavailable, use kind media-provider with credential_save.");
  assert.deepEqual(result.credentialSetup, {
    setupToolId: "credential_save", remedyToolId: "credential_save", prefill: { kind: "media-provider", target: "nanobanana" },
    hint: "A missing or rejected credential may be fixed by saving it through the secure card.",
  });
  assert.equal(generateCalls.length, 0);
  assert.deepEqual(await mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);
});

// ---------------------------------------------------------------------------
// 3c. Stub fallback — explicit opt-in only, flag visibly set on the return
// ---------------------------------------------------------------------------

// 2026-09-02 catalogue fix: 'flux-schnell-fal' (provider 'fal') used to be `integrated: true` in
// the catalogue with ZERO adapter registered anywhere in the dispatch engine's
// `mediaVendorRegistry` — a catalogue lie (see `agent-tools.ts`'s `IMAGE_MODEL_IDS` doc, and
// `@jini-ai/integrations`'s `providers.test.ts` adapter-coverage assertion that now guards every
// provider against this recurring). `fal` is `integrated: false` now, so `IMAGE_MODEL_IDS` no
// longer contains any of its models — 'flux-schnell-fal' fails the SAME schema-level check as any
// other unsupported model id (see "an unsupported model id is rejected..." above) and never reaches
// the dispatch engine at all. The two tests below used to force the REAL engine to run
// (`generateMedia: null`) specifically because this (provider, surface) pair could reach it without
// a fetch call; that's no longer true for any catalogued vendor, so they're rewritten to match.
const UNIMPLEMENTED_VENDOR_MODEL = "flux-schnell-fal";

test("a real vendor's model with no registered adapter is rejected the same as any unsupported model id — never reaches generateMedia", async () => {
  const fixture = fakeRouteDeps();
  const { deps, generateCalls } = fixture;
  await seedOpenAiCredential(fixture);

  const error = await wired("media_generate_asset", deps)
    .handler(executionContext({ prompt: "a red circle", model: UNIMPLEMENTED_VENDOR_MODEL }))
    .then(() => null, (e: unknown) => e as Error);

  assert.ok(error, "a model naming a vendor with no adapter must reject before generation, not at generation time");
  assert.match(error.message, /'model' must be a registered image model — got 'flux-schnell-fal'/);
  assert.equal(generateCalls.length, 0, "this must never reach generateMedia — that's the whole point of the catalogue fix");
});

// The dispatch engine's own "no renderer configured" error and allowStubFallback-returns-a-
// placeholder behavior (`resolveRenderer` finding nothing registered) are still real production
// code paths — every currently catalogued `integrated: true` provider has an adapter now, but a
// FUTURE provider shipped with `integrated: true` and no adapter yet would still hit them. That
// engine-level behavior is proven directly against the engine, bypassing this tool's schema gate
// (which now blocks any such model from reaching the engine at all), in Jini's own
// `dispatch/__tests__/engine.test.ts` ("returns placeholder bytes when allowStubFallback is true and
// no renderer is wired", using `leonardo-phoenix` — a model this tool's own schema rejects for the
// same reason `flux-schnell-fal` now is). What THIS test still owns: proving
// `tool-registrations.ts`'s handler correctly threads `MediaGenerationResult.usedStubFallback` into
// the returned `media.placeholder` field, independent of which vendor produced it.
test("usedStubFallback:true from generateMedia is surfaced as media.placeholder:true on the tool's return", async () => {
  const fixture = fakeRouteDeps({
    generateMedia: async ({ options }) => ({
      bytes: FAKE_PNG_BYTES,
      providerNote: "stub/test",
      providerId: options.providerId,
      usedStubFallback: true,
      warnings: [],
    }),
  });
  const { deps, mediaRepo } = fixture;
  await seedOpenAiCredential(fixture);

  const out = (await wired("media_generate_asset", deps).handler(
    executionContext({ prompt: "a red circle", allowStubFallback: true })
  )) as { media: { id: string; placeholder: boolean } };

  assert.equal(out.media.placeholder, true, "a stub-fallback render must be visibly flagged, never mistaken for a real generation");
  const [stored] = await mediaRepo.list({ workspaceId: WORKSPACE_ID });
  assert.ok(stored, "the placeholder bytes must still be uploaded like any other generated asset");
});

test("allowStubFallback:true is forwarded and a non-stub generator result preserves its bytes and placeholder:false", async () => {
  const fixture = fakeRouteDeps();
  const { deps, generateCalls, blobStore, assetBlobRepo } = fixture;
  await seedOpenAiCredential(fixture);

  const out = (await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a logo", allowStubFallback: true }))) as {
    media: { sha256: string; placeholder: boolean };
  };

  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0]!.options.allowStubFallback, true, "the flag is still threaded through to the engine...");
  assert.equal(out.media.placeholder, false);
  const blob = await assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: out.media.sha256 });
  assert.ok(blob);
  assert.deepEqual(Buffer.from(await blobStore.get({ storageKey: blob.storageKey })), FAKE_PNG_BYTES);
});

// ---------------------------------------------------------------------------
// 4. Authorization
// ---------------------------------------------------------------------------

test("calls authorize() with media.upload and the run's principal", async () => {
  const fixture = fakeRouteDeps();
  const { deps, authorizeCalls } = fixture;
  await seedOpenAiCredential(fixture);
  authorizeCalls.length = 0;

  await wired("media_generate_asset", deps).handler(executionContext({ prompt: "a logo" }));

  assert.equal(authorizeCalls.length, 1);
  assert.equal(authorizeCalls[0]!.principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0]!.permission, "media.upload");
  assert.equal(authorizeCalls[0]!.permission, catalogEntry("media_generate_asset").authorization.permission);
  assert.equal(authorizeCalls[0]!.workspaceId, WORKSPACE_ID);
});

test("a denied principal is rejected and NOTHING is written or generated", async () => {
  const fixture = fakeRouteDeps({ allow: false });
  const { deps, mediaRepo, generateCalls } = fixture;
  // A credential IS configured — proves the denial is the permission gate, not a fallthrough to
  // the "no credential" rejection.
  await seedOpenAiCredential(fixture);

  await assert.rejects(
    () => wired("media_generate_asset", deps).handler(executionContext({ prompt: "a logo" })),
    (error: unknown) => {
      assert.ok(error instanceof ForbiddenError);
      assert.match((error as Error).message, new RegExp(PRINCIPAL_ID));
      assert.match((error as Error).message, /media\.upload/);
      return true;
    }
  );

  assert.equal(generateCalls.length, 0, "the permission gate must run before any generation call");
  assert.deepEqual(await mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);
});

test("the ToolPolicy layer is a pass-through 'allow' — enforcement is this file's own inline requireToolPermission call", () => {
  const { deps } = fakeRouteDeps();
  const registration = wired("media_generate_asset", deps);
  const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
  assert.equal(decision, "allow");
});

test("a punctuation-only prompt uses a safe fallback title", async () => {
  const fixture = fakeRouteDeps();
  await seedOpenAiCredential(fixture);
  const out = await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "!@#$%^&*()" })) as {
    media: { id: string; title: string; publicUrl: string | null };
  };
  assert.equal(out.media.title, "generated-image");
  assert.equal(out.media.publicUrl, null, "no public transform is registered");
  const stored = await fixture.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: out.media.id });
  assert.ok(stored);
  assert.equal(stored.title, "generated-image");
});

test("a saved key without a base URL reaches the generator without inventing one", async () => {
  const fixture = fakeRouteDeps();
  await saveMediaProviderCredentials(
    { deps: { ...MEDIA_CREDENTIAL_BINDINGS, idGen: fixture.deps.idGen, repo: fixture.mediaProviderCredentialRepo, sealer: fixture.siteAssistantSecretSealer, keyring: fixture.keyring, clock: createFakeClock({ startIso: NOW }) }, input: { workspaceId: WORKSPACE_ID, providers: { openai: { apiKey: "key-without-base-url" } } } },
  );
  const out = await wired("media_generate_asset", fixture.deps).handler(executionContext({
    prompt: "Abstract shape", model: "gpt-image-2", allowStubFallback: false,
  })) as { media: { id: string } };
  assert.deepEqual(fixture.generateCalls[0]!.credentials, { apiKey: "key-without-base-url" });
  const stored = await fixture.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: out.media.id });
  assert.ok(stored);
  assert.equal(stored.title, "Abstract-shape");
});

test("an explicit stub opt-in lets the generator decide what to do without credentials", async () => {
  const calls: ProviderCredentials[] = [];
  const fixture = fakeRouteDeps({ generateMedia: async ({ credentials, options }) => {
    calls.push(credentials);
    assert.equal(options.allowStubFallback, true);
    return { bytes: FAKE_PNG_BYTES, providerNote: "test placeholder", providerId: options.providerId, usedStubFallback: true, warnings: [] };
  } });
  const result = await wired("media_generate_asset", fixture.deps).handler(executionContext({
    prompt: "Placeholder", model: "gpt-image-2", allowStubFallback: true,
  })) as { media: { id: string; placeholder: boolean } };
  assert.deepEqual(calls, [{}]);
  assert.equal(result.media.placeholder, true);
  const stored = await fixture.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: result.media.id });
  assert.ok(stored);
  assert.equal(stored.title, "Placeholder");
  assert.equal(stored.source.sha256, createHash("sha256").update(FAKE_PNG_BYTES).digest("hex"));
});

test("the production credential environment is used when the optional environment port is omitted", async (t) => {
  const previous = process.env.OPENAI_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  });
  process.env.OPENAI_API_KEY = "test-process-openai-key";
  const fixture = fakeRouteDeps();
  const deps: RegistryDepsWithoutLimiter & { env?: NodeJS.ProcessEnv } = { ...fixture.deps };
  delete deps.env;
  const result = await wired("media_generate_asset", deps).handler(executionContext({ prompt: "Environment fixture", model: "gpt-image-2" })) as { media: { id: string } };
  assert.deepEqual(fixture.generateCalls[0]!.credentials, { apiKey: "test-process-openai-key" });
  const stored = await fixture.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: result.media.id });
  assert.ok(stored);
  assert.equal(stored.title, "Environment-fixture");
});


// REGRESSION: fails if defaultGenerateMedia stops forwarding the host's guarded HTTP client.
for (const scenario of ["private", "redirect", "public"] as const) {
  test(`media generation enforces host egress policy for a provider-returned ${scenario} asset`, async (t) => {
    t.mock.method(mediaVendorRegistry, "get", () => { throw new Error("deprecated registry must not be consulted"); });
    const transported: string[] = [];
    const assetUrl = scenario === "private" ? "http://127.0.0.1/private.png" : "https://assets.example/generated.png";
    const httpClient = createHttpClient({
      userAgent: "Tovu-media-egress-test",
      dns: { resolve: async () => ["8.8.8.8"] },
      clock: { nowMs: () => Date.parse(NOW), timeoutSignal: () => new AbortController().signal },
      policy: {
        allowedSchemes: ["http", "https"], denyPrivateAddresses: true, devHostAllowlist: [],
        maxRedirects: 0, connectTimeoutMs: 600_000,
        maxResponseBytes: 96 * 1024 * 1024, maxDecompressedBytes: 96 * 1024 * 1024,
      },
      transport: { requestPinned: async ({ request }): Promise<HttpResponse> => {
        transported.push(request.url);
        if (request.method === "POST") {
          return { status: 200, headers: { "content-type": "application/json" },
            bodyText: JSON.stringify({ data: [{ url: assetUrl }] }), finalUrl: request.url };
        }
        if (scenario === "redirect") {
          return { status: 302, headers: { location: "http://127.0.0.1/private.png" }, bodyText: "", finalUrl: request.url };
        }
        return { status: 200, headers: { "content-type": "image/png" }, bodyText: "",
          bodyBytes: FAKE_PNG_BYTES, bodyTruncated: false, bodyBytesTruncated: false, finalUrl: request.url };
      } },
    });
    const fixture = fakeRouteDeps({ generateMedia: null, httpClient });
    await seedOpenAiCredential(fixture);
    await seedPublicTransform(fixture.transformDefinitionRepo);
    const pending = wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "a red bicycle", model: "gpt-image-2" }));
    if (scenario === "public") {
      const result = await pending;
      assert.ok(result && typeof result === "object" && "media" in result);
      assert.deepEqual(transported, ["https://api.openai.com/v1/images/generations", assetUrl]);
    } else {
      // Jini's vendor dispatch re-throws a secret-redacted plain Error, so the guard's refusal is
      // pinned by its own wording rather than its class; the transport check below still proves it.
      const refusal = scenario === "private"
        ? /image download failed: EgressRefusedError: egress to '127\.0\.0\.1' \(127\.0\.0\.1\) rejected: resolved address is loopback/
        : /image download failed: EgressRefusedError: redirect response refused by the request's redirect policy/;
      await assert.rejects(pending, refusal);
      assert.equal(transported.some(url => url.includes("127.0.0.1")), false, "a refused peer must never reach the transport");
      assert.equal(transported.length, scenario === "private" ? 1 : 2);
    }
  });
}


/** A plugin-shaped vendor: one image model, one adapter that returns the response body as the image. */
function acmeVendor(): MediaProviderContribution {
  return {
    provider: { id: "acme-media", label: "Acme Media", hint: "plugin vendor", integrated: true },
    models: [{ id: "acme-image-1", label: "acme-image-1", hint: "", provider: "acme-media", caps: ["t2i"], surface: "image" }],
    adapters: {
      image: {
        buildRequest: ({ credentials }) => ({ url: "https://api.acme.example/v1/images", init: { method: "POST", headers: { authorization: `Bearer ${credentials.apiKey ?? "none"}` } }, meta: undefined as never }),
        parseResponse: async ({ resp }) => ({ bytes: Buffer.from(await resp.arrayBuffer()), providerNote: "acme" }),
      },
    },
  };
}

function registryWithAcme(): MediaProviderRegistry {
  const registry = createHostMediaProviderRegistry();
  assert.equal(registry.providers.contribute({ definition: mediaProviderDefinition({ contribution: acmeVendor() }), pluginId: "acme-plugin" }), true);
  return registry;
}

test("a plugin-contributed image model is in the published model enum, built from the live registry", () => {
  const withPlugin = wired("media_generate_asset", fakeRouteDeps({ mediaProviderRegistry: registryWithAcme() }).deps);
  const builtinOnly = wired("media_generate_asset", fakeRouteDeps().deps);
  const enumOf = (registration: ToolRegistration) => ((registration.descriptor.inputSchema as { properties: { model: { enum: string[] } } }).properties.model.enum);
  assert.deepEqual(enumOf(builtinOnly), [...(catalogEntry("media_generate_asset").inputSchema as ModelEnumSchema).properties.model.enum, ...HOST_PLUGIN_IMAGE_MODELS]);
  assert.deepEqual(enumOf(withPlugin), [...enumOf(builtinOnly), "acme-image-1"]);
});

test("a plugin vendor generates end to end through the composition-built registry with its saved credential", async () => {
  const sent: Array<{ url: string; authorization: string | undefined }> = [];
  const httpClient: HttpClientPort = {
    send: async ({ request }) => {
      sent.push({ url: request.url, authorization: (request.headers as Record<string, string> | undefined)?.authorization });
      return { status: 200, headers: { "content-type": "image/png" }, bodyText: "", bodyBytes: FAKE_PNG_BYTES, finalUrl: request.url };
    },
  };
  const registry = registryWithAcme();
  const fixture = fakeRouteDeps({ generateMedia: null, httpClient, mediaProviderRegistry: registry });
  await saveMediaProviderCredentials(
    { deps: { ...MEDIA_CREDENTIAL_BINDINGS, idGen: fixture.deps.idGen, repo: fixture.mediaProviderCredentialRepo, sealer: fixture.siteAssistantSecretSealer, keyring: fixture.keyring, clock: createFakeClock({ startIso: NOW }), providerCatalog: registry }, input: { workspaceId: WORKSPACE_ID, providers: { "acme-media": { apiKey: "acme-key-1" } } } }
  );
  await seedPublicTransform(fixture.transformDefinitionRepo);
  const result = await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "a kite", model: "acme-image-1" })) as { media: { placeholder: boolean; sha256: string } };
  assert.equal(result.media.placeholder, false);
  assert.equal(result.media.sha256, createHash("sha256").update(FAKE_PNG_BYTES).digest("hex"));
  assert.deepEqual(sent, [{ url: "https://api.acme.example/v1/images", authorization: "Bearer acme-key-1" }]);
});

test("a plugin vendor with no saved credential gets the same credential-setup diagnostic, labelled from the registry", async () => {
  const fixture = fakeRouteDeps({ mediaProviderRegistry: registryWithAcme() });
  const result = await wired("media_generate_asset", fixture.deps).handler(executionContext({ prompt: "a kite", model: "acme-image-1" })) as { generated: false; message: string };
  assert.equal(result.generated, false);
  assert.match(result.message, /no Acme Media media-provider credential/);
  assert.equal(fixture.generateCalls.length, 0);
});

test("construction over metadata-only deps (no registry) publishes the built-in enum", () => {
  const deps = { ...fakeRouteDeps().deps, mediaProviderRegistry: undefined };
  const registration = buildMediaGenerationRegistrations(deps, { resolvePublicUrls: resolveMediaPublicUrls }).find((r) => r.descriptor.id === "media_generate_asset");
  assert.ok(registration);
  assert.deepEqual(registration.descriptor.inputSchema, catalogEntry("media_generate_asset").inputSchema);
});

for (const variant of ["rendition", "original", "no-transform"] as const) {
  test(`import and generation preserve the same saved-media ${variant} URL`, async () => {
    const generated = fakeRouteDeps({ env: { OPENAI_API_KEY: "fixture-key" } });
    const imported = fakeRouteDeps();
    const bytes = variant === "original" ? Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') : FAKE_PNG_BYTES;
    generated.deps.generateMedia = async () => ({ bytes, providerNote: "fixture", providerId: "openai", usedStubFallback: false, warnings: [] });
    if (variant !== "no-transform") {
      await seedPublicTransform(generated.transformDefinitionRepo);
      await seedPublicTransform(imported.transformDefinitionRepo);
    }
    const generatedResult = await wired("media_generate_asset", generated.deps).handler(executionContext({ prompt: "Shared" })) as { media: { slug: string; sha256: string; publicUrl: string | null } };
    const importedResult = await persistImportedMedia({
      resolvePublicUrls: resolveMediaPublicUrls,
      routeDeps: imported.deps, actorId: PRINCIPAL_ID, sourceUrl: "",
      input: { workspaceId: WORKSPACE_ID, bytes, filename: "Shared.png", contentType: variant === "original" ? "image/svg+xml" : "image/png", createdByPrincipal: PRINCIPAL_ID },
    });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    assert.equal(generatedResult.media.slug, "shared");
    assert.equal(importedResult.media.slug, "shared");
    assert.equal(generatedResult.media.sha256, sha256);
    assert.equal(importedResult.media.sha256, sha256);
    const expected = variant === "no-transform" ? null : `/m/shared/${variant === "original" ? "original.svg" : "public.v1/image.webp"}?v=${sha256.slice(0, 12)}`;
    assert.equal(generatedResult.media.publicUrl, expected);
    assert.equal(importedResult.media.publicUrl, expected);
  });
}

test("import and generation propagate public-URL lookup failure after saving", async () => {
  const failure = new Error("public URL lookup unavailable");
  const generated = fakeRouteDeps({ env: { OPENAI_API_KEY: "fixture-key" } });
  const imported = fakeRouteDeps();
  generated.mediaContentTypeStore.getMany = async () => { throw failure; };
  imported.mediaContentTypeStore.getMany = async () => { throw failure; };
  await assert.rejects(wired("media_generate_asset", generated.deps).handler(executionContext({ prompt: "Shared" })), error => error === failure);
  await assert.rejects(persistImportedMedia({
    resolvePublicUrls: resolveMediaPublicUrls,
    routeDeps: imported.deps, actorId: PRINCIPAL_ID, sourceUrl: "",
    input: { workspaceId: WORKSPACE_ID, bytes: FAKE_PNG_BYTES, filename: "Shared.png", contentType: "image/png", createdByPrincipal: PRINCIPAL_ID },
  }), error => error === failure);
  assert.equal((await generated.mediaRepo.list({ workspaceId: WORKSPACE_ID })).length, 1);
  assert.equal((await imported.mediaRepo.list({ workspaceId: WORKSPACE_ID })).length, 1);
});
