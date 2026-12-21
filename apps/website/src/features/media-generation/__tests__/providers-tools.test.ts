import { parseTovuStoreMeta } from "#src/platform/secrets/vault-kinds";
import { createHash } from "node:crypto";
import { CREDENTIAL_MESSAGES, normalizeCredentialToken } from "@jini-ai/platform/secrets/credential-token";
import { assertCredentialFreeField } from "#src/contracts/core/credential-token";
import { MEDIA_PROVIDERS } from "@jini-ai/integrations/media-providers/catalog";
import { createTovuStoreVault } from "#src/platform/secrets/vault-kinds";
import { mediaProviderHost } from "../provider-card-host.js";
import { resolveMediaPublicUrls } from "#src/features/media/public-urls";
/** t10: human credential setup; real exchange/store/sealer, no HTTP listener or provider API. */
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { credentialSaveFixtureInput, credentialSaveFixtureRegistrations } from "../../../__tests__/support/credential-save.js";
import { credentialSaveCatalog, credentialSaveDerivedRisk } from "../../custom-credentials/credential-save-tool.js";
/** t10: human credential setup; real exchange/store/sealer, no HTTP listener or provider API. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { CredentialInputError } from '@jini-ai/platform/secrets/credential-token';
import { type SurfaceEmission, type SurfaceEmitter, type ToolExecutionContext } from '@jini-ai/core';

/** Context overrides a call may pass; `emitSurface` travels as a handler option, not on the context. */
type CallExtra = Partial<ToolExecutionContext> & { emitSurface?: SurfaceEmitter };
import { createSurfaceExchangeStore, SURFACE_DISMISSED_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { TurnLock } from "@jini-ai/db/kernel";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { InMemoryMediaProviderCredentialRepo } from "@jini-ai/cms/media/site/provider-credential-store.memory";
import { resolveMediaProviderCredential, saveMediaProviderCredentials } from "@jini-ai/cms/media/site/provider-credential-store";
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryKeyring } from '../../webhooks/keyring.env.js';
import { buildMediaGenerationRegistrations } from '../tool-registrations.js';
import { createRouteDeps } from '#src/server/runtime/composition/app';
import { saveMediaCredential, buildMediaProviderRegistrations, contributeMediaProviderTools, mediaProvidersAgentToolCatalog, mediaProvidersDerivedRisk } from '@jini-ai/cms/media/site-generation/providers-tools';
import { MCP_UI_REDEEMABLE_TOOL_IDS, isMcpUiToolCallPermitted } from '../../../assistant/mcp-ui-tool-calls.js';
import { startMcpUiToolCallsServer } from "../../../assistant/__tests__/support/mcp-ui-tool-calls-server.js";
import { SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import type { ToolExecutor } from '@jini-ai/daemon';
import { createFakeClock } from "../../../__tests__/support/fake-clock.js";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createHostMediaProviderRegistry } from "../host-media-providers.js";

const MEDIA_CREDENTIAL_POLICY = { ownerKey: "tovu", legacyIds: { grok: ["xai-grok-imagine"] },
  parseMeta: ({ meta }: { meta: unknown }) => parseTovuStoreMeta({ kind: "media-provider", meta }) as { baseUrl: string | null; model: string | null } };
const MEDIA_CREDENTIAL_BINDINGS = { vaultPolicy: MEDIA_CREDENTIAL_POLICY,
  credentialPolicy: { assertCredentialFreeField, normalizeCredentialToken }, builtInProviderIds: new Set(MEDIA_PROVIDERS.map(provider => provider.id)),
  credentialInputMessage: ({ error }: { error: unknown }) => error instanceof CredentialInputError ? error.message : undefined,
  storageMessage: CREDENTIAL_MESSAGES.storage, sha256Hex: ({ text }: { text: string }) => createHash("sha256").update(text).digest("hex"),
  createVault: (required: Omit<Parameters<typeof createTovuStoreVault>[0], "kind">) => createTovuStoreVault({ ...required, kind: "media-provider" }),
};



const SECRET = 't10-media-secret-unique-731';
test('t10 media credential form submit and cancel pass both MCP-UI callback gates', () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has('credential_save'), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: 'credential_save', answersAnExchange: true }), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: 'credential_save', answersAnExchange: false }), false, 'secrets must only answer a parked exchange, never enter a fresh audited tool call');
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has('media_list_providers'), false);
});

test('t10 media callback delivers a human key only to its parked call, rejects wrong principals and replay', async (t) => {
  const f = fixture(); const { pending, emitted } = await form(f);
  // Drive the production route over real HTTP: the route mounts through the Jini route table, so there is no handler to capture.
  const server = await startMcpUiToolCallsServer({ t, deps: {
    scheduler: nodeIntervalScheduler, surfaceExchanges: f.surfaces,
    toolExecutor: { execute: async () => assert.fail('human secrets must never enter a fresh tool execution') } as unknown as ToolExecutor,
  } });
  async function callback(principal: string, params: Record<string, unknown>) {
    const { status, body, closeListenersAfterReply } = await server.post({ body: { toolName: 'credential_save', params }, principalId: principal });
    assert.equal(closeListenersAfterReply, 0, 'restoration must release its response-close listener');
    return { status, body };
  }
  assert.deepEqual(await callback('person', { apiKey: SECRET }), { status: 403, body: {
    error: "'credential_save' is not an MCP-UI-redeemable tool", code: 'TOOL_NOT_ALLOWLISTED',
  } });
  const params = { [SURFACE_EXCHANGE_ID_PARAM]: 'exchange-t10', apiKey: SECRET };
  assert.deepEqual(await callback('intruder', params), { status: 409, body: {
    error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'binding-mismatch',
  } });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
  assert.deepEqual(await callback('person', params), { status: 202, body: { delivered: true } });
  const result = await pending;
  assert.deepEqual(result, { saved: true, provider: 'openai', configured: true, tokenHint: { length: 27, last4: '-731' }, connection: 'not_tested', message: '…-731, 27 chars. Saved, not tested.' });
  assertNoSecret(result); assertNoSecret(emitted);
  assert.deepEqual(await resolveMediaProviderCredential({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: f.repo, sealer: f.sealer }, workspaceId: 'ws-t10', providerId: 'openai' }),
    { apiKey: SECRET, baseUrl: null, model: null });
  assert.deepEqual(await callback('person', params), { status: 409, body: {
    error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'unknown-or-closed',
  } });
  assert.equal(f.surfaces.size(), 0);
});
function fixture(allowed = true, exchangeOptions: NonNullable<Parameters<typeof createSurfaceExchangeStore>[1]> = {}) {
  let nextId = 0;
  const idGen = { newId: () => `fresh-vault-${++nextId}` };
  const repo = new InMemoryMediaProviderCredentialRepo({ vault: new InMemoryVaultRepo({}), policy: MEDIA_CREDENTIAL_POLICY, providerWrites: new TurnLock(), idGen });
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const auth: unknown[] = [];
  const deps = { workspaceId: 'ws-t10', idGen, mediaProviderCredentialRepo: repo, siteAssistantSecretSealer: sealer, mediaProviderRegistry: createHostMediaProviderRegistry(),
    siteAssistantSecretKeyring: keyring, clock: { nowMs: () => Date.parse('2026-10-01T00:00:00.000Z'), nowIso: () => '2026-10-01T00:00:00.000Z' },
    authorize: async (input: unknown) => { auth.push(input); return { allowed, reason: allowed ? 'matched' : 'insufficient_permission' }; } };
  const exchangeClock = createFakeClock({ startIso: '2026-10-01T00:00:00.000Z' });
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: exchangeClock, idGenerator: { newId: () => 'exchange-t10' }, defaultChannel: "mcp-ui" }, { ...exchangeOptions });
  const registrations = credentialSaveFixtureRegistrations({ registrations: buildMediaProviderRegistrations({ deps, surfaces: { surfaceExchanges: surfaces }, host: mediaProviderHost }), adapters: { mediaProvider: (ctx, optional = {}) => saveMediaCredential({ ctx, deps, surfaces: { surfaceExchanges: surfaces }, host: mediaProviderHost }, optional) } });
  function tool(id: string) { const found = registrations.find(r => r.descriptor.id === id); assert.ok(found, `expected '${id}' to be wired`); return found; }
  function call(id: string, input: unknown, extra: CallExtra = {}) {
    return invokeFixtureHandler(tool(id), { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: id === 'credential_save' ? credentialSaveFixtureInput({ input, kind: 'media-provider' }) : input,
      signal: new AbortController().signal, ...extra });
  }
  const writeDeps = { repo, sealer, keyring, clock: deps.clock, idGen };
  return { deps, repo, sealer, auth, surfaces, tool, call, writeDeps, exchangeClock };
}
async function form(f: ReturnType<typeof fixture>, extra: CallExtra = {}) {
  const emitted: SurfaceEmission[] = [];
  let raised!: () => void;
  const ready = new Promise<void>(resolve => { raised = resolve; });
  const pending = f.call('credential_save', { provider: 'openai', reason: 'Generate a cover' }, {
    emitSurface: async s => { emitted.push(s); raised(); }, ...extra });
  await Promise.race([ready, pending.then(() => assert.fail('call returned without a form'))]);
  return { pending, emitted, html: (emitted[0]!.payload as { resource: { resource: { text: string } } }).resource.resource.text };
}
function submit(f: ReturnType<typeof fixture>, params: Record<string, unknown>) {
  assert.deepEqual(f.surfaces.deliver({ exchangeId: 'exchange-t10', principalId: 'person', params }, { toolId: 'credential_save' }), { ok: true });
}
function assertNoSecret(value: unknown) { assert.equal(JSON.stringify(value).includes(SECRET), false, 'model/surface output contains submitted secret'); }

test('t10 media registration risk, permissions and exact model input fields', () => {
  const f = fixture();
  for (const [id, permission, risk, keys, readOnly] of [
    ['media_list_providers', 'media.read', 'none', [], true],
    ['credential_save', 'resolved-per-kind', 'mutates-durable-state', ['baseUrl', 'category', 'kind', 'label', 'prefill', 'reason', 'target', 'worksFor'], false],
  ] as const) {
    const entry = [...mediaProvidersAgentToolCatalog, ...credentialSaveCatalog].find(t => t.name === id); assert.ok(entry);
    assert.equal(entry.authorization.permission, permission); assert.equal(entry.sideEffects, risk);
    assert.equal((id === "credential_save" ? credentialSaveDerivedRisk : mediaProvidersDerivedRisk).get(id), risk); assert.equal(f.tool(id).descriptor.readOnly, readOnly);
    assert.deepEqual(Object.keys((entry.inputSchema as any).properties).sort(), [...keys]);
    assert.equal(entry.inputSchema!.additionalProperties, false);
  }
});

test('t10 media list contains exact safe keys, includes configured and unconfigured image/video providers', async () => {
  const f = fixture();
  await saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...f.writeDeps }, input: { workspaceId: 'ws-t10', providers: { openai: { apiKey: SECRET } } } });
  const result = await f.call('media_list_providers', {}) as { providers: Array<{ id: string; label: string; kinds: string[]; configured: boolean }> };
  assert.deepEqual(Object.keys(result), ['providers']); assert.ok(result.providers.length > 1);
  for (const provider of result.providers) {
    assert.deepEqual(Object.keys(provider).sort(), ['configured', 'id', 'integrated', 'kinds', 'label']);
    assert.ok(provider.kinds.length > 0); assert.ok(provider.kinds.every(k => k === 'image' || k === 'video'));
  }
  assert.equal(result.providers.find(p => p.id === 'openai')!.configured, true);
  assert.equal(result.providers.find(p => p.id === 'replicate')!.configured, false);
  assert.ok(result.providers.some(p => p.kinds.includes('video'))); assertNoSecret(result);
  assert.deepEqual(f.auth, [{ principalId: 'person', permission: 'media.read', workspaceId: 'ws-t10', entityType: 'media' }]);
});

test('t10 media form masks the key and submits through a bound exchange; save readback preserves other providers and metadata', async () => {
  const f = fixture();
  await saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...f.writeDeps }, input: { workspaceId: 'ws-t10', providers: {
    openai: { apiKey: 'old-key', baseUrl: 'https://images.example.com', model: 'chosen-model' }, replicate: { apiKey: 'other-key' },
  } } });
  const otherBefore = (await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' })).find(r => r.providerId === 'replicate');
  const { pending, emitted, html } = await form(f);
  assert.match(html, /Connect OpenAI/); assert.match(html, /name="apiKey"[^>]*type="password"|type="password"[^>]*name="apiKey"/);
  assert.match(html, /credential_save/); assert.match(html, /exchange-t10/); assertNoSecret(emitted);
  assert.deepEqual(f.surfaces.deliver({ exchangeId: 'exchange-t10', principalId: 'intruder', params: { apiKey: SECRET } }, { toolId: 'credential_save' }), { ok: false, reason: 'binding-mismatch' });
  submit(f, { apiKey: SECRET, provider: 'replicate' }); // provider identity is bound, not taken from the browser.
  assert.deepEqual(await pending, { saved: true, provider: 'openai', configured: true, tokenHint: { length: 27, last4: '-731' }, connection: 'not_tested', message: '…-731, 27 chars. Saved, not tested.' });
  assert.deepEqual(await resolveMediaProviderCredential({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: f.repo, sealer: f.sealer }, workspaceId: 'ws-t10', providerId: 'openai' }),
    { apiKey: SECRET, baseUrl: 'https://images.example.com', model: 'chosen-model' });
  assert.deepEqual((await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' })).find(r => r.providerId === 'replicate'), otherBefore);
  assert.equal(f.surfaces.size(), 0); assert.equal(emitted.length, 2); assertNoSecret(emitted);
});

test('t10 media decline has no writes and returns saved false', async () => {
  const f = fixture(); const { pending } = await form(f);
  submit(f, { [SURFACE_DISMISSED_PARAM]: true, apiKey: SECRET });
  assert.deepEqual(await pending, { saved: false, provider: 'openai', configured: false });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []); assert.equal(f.surfaces.size(), 0);
});

test('t10 media both tools deny permission before reading or opening a form', async () => {
  const f = fixture(false); f.repo.listByWorkspaceId = async () => assert.fail('unauthorized read');
  for (const [id, permission, input] of [['media_list_providers', 'media.read', {}], ['credential_save', 'admin.integrations.manage', { provider: 'openai' }]] as const) {
    await assert.rejects(f.call(id, input, { emitSurface: async () => assert.fail('unauthorized form') }),
      { message: `principal 'person' is not authorized for '${permission}' (insufficient_permission)` });
  }
  assert.equal(f.surfaces.size(), 0);
});

test('t10 media rejects extra model fields and unsupported providers before a form', async () => {
  const f = fixture();
  await assert.rejects(f.call('credential_save', { provider: 'openai', apiKey: SECRET }),
    { message: 'credential_save rejects field "apiKey" for media-provider. Allowed fields: target, reason. Enter secrets in the human form.' });
  await assert.rejects(f.call('credential_save', { provider: 'not-a-provider' }),
    { message: 'Unknown media provider. Call media_list_providers for supported provider ids.' });
});

test('t10 media fails closed without a surface channel or after abort', async () => {
  const f = fixture();
  await assert.rejects(f.call('credential_save', { provider: 'openai' }),
    { message: 'media_propose_provider_credential requires an interactive form channel. Nothing was saved.' });
  const controller = new AbortController(); const { pending } = await form(f, { signal: controller.signal }); controller.abort();
  assert.deepEqual(await pending, { saved: false, provider: 'openai', configured: false });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []); assert.equal(f.surfaces.size(), 0);
});

for (const key of ['', '   ', 42]) test(`t10 media malformed submitted key ${JSON.stringify(key)} saves nothing`, async () => {
  const f = fixture(); const { pending } = await form(f); submit(f, { apiKey: key });
  assert.deepEqual(await pending, { saved: false, provider: 'openai', configured: false, message: 'Enter a token. Spaces alone are not a token.' });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
});

test('t10 media raw save errors containing the key never reach the model or outcome surface', async () => {
  const f = fixture(); f.repo.replaceWorkspace = async () => { throw new Error(`driver echoed ${SECRET}`); };
  const { pending, emitted } = await form(f); submit(f, { apiKey: SECRET });
  const result = await pending; assert.deepEqual(result, { saved: false, provider: 'openai', configured: false });
  assertNoSecret(result); assertNoSecret(emitted); assert.equal(f.surfaces.size(), 0);
});

test('t10 media expired form closes without saving', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let wallNow = Date.parse('2026-10-01T00:00:00.000Z');
  t.mock.method(Date, 'now', () => wallNow += 6);
  const f = fixture(true, { idleTtlMs: 5 }); const { pending, emitted } = await form(f);
  assert.equal(emitted.length, 1);
  assert.equal(f.surfaces.size(), 1);
  f.exchangeClock.advanceMs(4);
  t.mock.timers.tick(4);
  assert.equal(await Promise.race([pending.then(() => false), Promise.resolve(true)]), true);
  assert.equal(f.surfaces.size(), 1);
  f.exchangeClock.advanceMs(1);
  t.mock.timers.tick(1);
  assert.deepEqual(await pending, { saved: false, provider: 'openai', configured: false });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []); assert.equal(f.surfaces.size(), 0);
});

test('t10 media initial emission failure releases the exchange', async () => {
  const f = fixture();
  await assert.rejects(f.call('credential_save', { provider: 'openai' }, { emitSurface: async () => { throw new Error('surface unavailable'); } }), { message: 'surface unavailable' });
  assert.equal(f.surfaces.size(), 0); assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
});

test('t10 media failed outcome emission still returns the persisted safe result', async () => {
  const f = fixture(); let ready!: () => void;
  const raised = new Promise<void>(resolve => { ready = resolve; });
  let emissions = 0;
  const pending = f.call('credential_save', { provider: 'openai' }, { emitSurface: async () => {
    emissions += 1;
    if (emissions === 1) ready();
    else throw new Error('human closed the tab');
  } });
  await Promise.race([raised, pending.then(() => assert.fail('call returned without a form'))]);
  submit(f, { apiKey: SECRET });
  const result = await pending;
  assert.deepEqual(result, { saved: true, provider: 'openai', configured: true, tokenHint: { length: 27, last4: '-731' }, connection: 'not_tested', message: '…-731, 27 chars. Saved, not tested.' });
  assertNoSecret(result);
  assert.deepEqual(await resolveMediaProviderCredential({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: f.repo, sealer: f.sealer }, workspaceId: 'ws-t10', providerId: 'openai' }), { apiKey: SECRET, baseUrl: null, model: null });
  assert.equal(emissions, 2); assert.equal(f.surfaces.size(), 0);
});


test('t10 media generation missing key names the human setup tool in its refusal', async () => {
  const f = fixture();
  const deps = { ...createRouteDeps(), ...f.deps, createHash, env: {}, generateMedia: async () => assert.fail('missing credential must not call a vendor') };
  const registration = buildMediaGenerationRegistrations(deps, { resolvePublicUrls: resolveMediaPublicUrls }).find(r => r.descriptor.id === 'media_generate_asset'); assert.ok(registration);
  const result = await invokeFixtureHandler(registration, { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' },
    input: { prompt: 'Cover image', model: 'gpt-image-2' }, signal: new AbortController().signal }) as { generated: boolean; credentialSetup: unknown };
  assert.equal(result.generated, false);
  assert.deepEqual(result.credentialSetup, {
    setupToolId: 'credential_save', remedyToolId: 'credential_save', prefill: { kind: 'media-provider', target: 'openai' },
    hint: 'A missing or rejected credential may be fixed by saving it through the secure card.',
  });
});

test('t10 media saving while a different provider rotates preserves the latest ciphertext and current metadata', async () => {
  const f = fixture(); const { pending } = await form(f);
  await saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...f.writeDeps }, input: { workspaceId: 'ws-t10', providers: {
    openai: { apiKey: 'previous-key', baseUrl: 'https://new-images.example.com', model: 'latest-model' }, replicate: { apiKey: 'concurrent-key' },
  } } });
  const otherBefore = (await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' })).find(r => r.providerId === 'replicate');
  submit(f, { apiKey: SECRET });
  assert.deepEqual(await pending, { saved: true, provider: 'openai', configured: true, tokenHint: { length: 27, last4: '-731' }, connection: 'not_tested', message: '…-731, 27 chars. Saved, not tested.' });
  assert.deepEqual((await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' })).find(r => r.providerId === 'replicate'), otherBefore);
  assert.deepEqual(await resolveMediaProviderCredential({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: f.repo, sealer: f.sealer }, workspaceId: 'ws-t10', providerId: 'openai' }),
    { apiKey: SECRET, baseUrl: 'https://new-images.example.com', model: 'latest-model' });
});

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  return registration.handler(required, emitSurface ? { emitSurface } : {});
}

test('an unimplemented media provider stays in the catalog and its save outcome names the limitation', async () => {
  const f = fixture(); const emitted: SurfaceEmission[] = [];
  let resolve!: () => void; const ready = new Promise<void>(done => { resolve = done; });
  const pending = f.call('credential_save', { provider: 'replicate' }, { emitSurface: async surface => { emitted.push(surface); resolve(); } });
  await ready; submit(f, { apiKey: SECRET });
  const result = await pending as { saved: boolean; message: string };
  assert.equal(result.saved, true);
  assert.equal(result.message, '…-731, 27 chars. Saved, not tested. Generation is not available yet for this provider.');
  const providers = await f.call('media_list_providers', {}) as { providers: Array<{ id: string; integrated: boolean }> };
  assert.equal(providers.providers.find(provider => provider.id === 'replicate')!.integrated, false);
  assert.equal(emitted.length, 2); assertNoSecret(result);
});

// Abort while sealing is pending must not commit a credential after the run ends.
test('t10 media abort during sealing writes nothing', async () => {
  const f = fixture();
  const controller = new AbortController();
  const seal = f.sealer.seal.bind(f.sealer);
  f.sealer.seal = async input => {
    const sealed = await seal(input);
    controller.abort();
    return sealed;
  };
  const { pending, emitted } = await form(f, { signal: controller.signal });
  submit(f, { apiKey: SECRET });
  assert.deepEqual(await pending, { saved: false, provider: 'openai', configured: false });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
  assert.equal(emitted.length, 1);
  assert.equal(f.surfaces.size(), 0);
  assertNoSecret(emitted);
});

test('media credential reasons longer than 1000 characters refuse before authorization or a form', async () => {
  const f = fixture();
  // Exercise the domain adapter directly: the public credential dispatcher has its own validation.
  await assert.rejects(saveMediaCredential({ host: mediaProviderHost, deps: f.deps, surfaces: { surfaceExchanges: f.surfaces }, ctx: {
    executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' },
    input: { provider: 'openai', reason: 'x'.repeat(1001) }, signal: new AbortController().signal,
  } }), { message: 'Credential setup reason must be at most 1000 characters.' });
  assert.deepEqual(f.auth, []);
  assert.equal(f.surfaces.size(), 0);
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
});

test('a configured media provider can preserve its exact key with an empty submission', async () => {
  const f = fixture();
  await saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...f.writeDeps }, input: { workspaceId: 'ws-t10', providers: { openai: { apiKey: SECRET } } } });
  const before = await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' });
  const { pending, emitted } = await form(f);
  submit(f, { apiKey: '' });
  assert.deepEqual(await pending, { saved: true, provider: 'openai', configured: true,
    tokenHint: { length: 27, last4: '-731' }, connection: 'not_tested', message: '…-731, 27 chars. Saved, not tested.' });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), before);
  assert.deepEqual(await resolveMediaProviderCredential({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: f.repo, sealer: f.sealer }, workspaceId: 'ws-t10', providerId: 'openai' }),
    { apiKey: SECRET, baseUrl: null, model: null });
  assert.equal(emitted.length, 2);
  assert.equal(f.surfaces.size(), 0);
  assertNoSecret(emitted);
});

test('preserving a migrated media credential with unknown length reports success without a hint', async () => {
  const f = fixture();
  await saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...f.writeDeps }, input: { workspaceId: 'ws-t10', providers: { openai: { apiKey: SECRET } } } });
  const [row] = await f.repo.vault.list({ workspaceId: 'ws-t10', kind: 'media-provider', ownerKey: 'tovu', principalId: null });
  assert.ok(row, 'the saved credential must exist before its legacy hint metadata is restored');
  await f.repo.vault.put({ record: { ...row, tokenLength: null, last4: null, revision: row.revision + 1 }, expectedRevision: row.revision });
  const { pending, emitted } = await form(f);
  submit(f, { apiKey: '' });
  assert.deepEqual(await pending, { saved: true, provider: 'openai', configured: true, tokenHint: null,
    connection: 'not_tested', message: 'Saved, not tested.' });
  assert.deepEqual(await resolveMediaProviderCredential({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: f.repo, sealer: f.sealer }, workspaceId: 'ws-t10', providerId: 'openai' }),
    { apiKey: SECRET, baseUrl: null, model: null });
  assert.equal(emitted.length, 2);
  assert.match(JSON.stringify(emitted[1]), /Saved, not tested\./);
  assertNoSecret(emitted);
});

test('non-Error media persistence failures use fixed safe outcomes and leave no credential', async t => {
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (line: string) => { warnings.push(line); });
  const f = fixture();
  f.repo.replaceWorkspace = async () => { throw `storage echoed ${SECRET}`; };
  const { pending, emitted } = await form(f);
  submit(f, { apiKey: SECRET });
  assert.deepEqual(await pending, { saved: false, provider: 'openai', configured: false });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
  assert.deepEqual(warnings.map(line => JSON.parse(line)), [{ toolId: 'credential_save', exchangeId: 'exchange-t10', saved: false }]);
  assert.equal(emitted.length, 2);
  assert.match(JSON.stringify(emitted[1]), /Nothing was saved\. Check the key and the server credential store, then try again\./);
  assert.equal(f.surfaces.size(), 0);
  assertNoSecret(emitted);
});

test('media token policy failures return the allowlisted message without saving', async () => {
  const f = fixture();
  const { pending, emitted } = await form(f);
  submit(f, { apiKey: 'x'.repeat(8193) });
  assert.deepEqual(await pending, { saved: false, provider: 'openai', configured: false,
    message: 'The token exceeds the 8192-character limit. Copy only the token.' });
  assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
  assert.equal(emitted.length, 2);
  assert.equal(f.surfaces.size(), 0);
});

test('the media provider contributor builds a working read-only provider catalog', async () => {
  const f = fixture();
  const contributor = contributeMediaProviderTools({ host: mediaProviderHost });
  assert.equal(contributor.domain, 'media-providers');
  assert.deepEqual(contributor.risk, mediaProvidersDerivedRisk);
  const registrations = contributor.build(f.deps as unknown as Parameters<typeof contributor.build>[0], { surfaceExchanges: f.surfaces });
  assert.equal(registrations.length, 1);
  const registration = registrations.find(item => item.descriptor.id === 'media_list_providers');
  assert.ok(registration, 'the contributor must provide the provider-list tool');
  const result = await invokeFixtureHandler(registration, { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' },
    input: {}, signal: new AbortController().signal }) as { providers: Array<{ id: string; configured: boolean }> };
  assert.equal(result.providers.find(provider => provider.id === 'openai')?.configured, false);
  assert.equal(result.providers.some(provider => provider.id === 'tavily'), false);
  assert.deepEqual(f.auth, [{ principalId: 'person', permission: 'media.read', workspaceId: 'ws-t10', entityType: 'media' }]);
});

// L241 pins both projections before sharing the saved-message formatting.
for (const provider of ['openai', 'replicate']) {
  for (const withHint of [true, false]) {
    test(`L241 ${provider} saved result and outcome agree with hint=${withHint}`, async () => {
      const f = fixture();
      await saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...f.writeDeps }, input: { workspaceId: 'ws-t10', providers: { [provider]: { apiKey: SECRET } } } });
      if (!withHint) {
        const [row] = await f.repo.vault.list({ workspaceId: 'ws-t10', kind: 'media-provider', ownerKey: 'tovu', principalId: null });
        assert.ok(row);
        await f.repo.vault.put({ record: { ...row, tokenLength: null, last4: null, revision: row.revision + 1 }, expectedRevision: row.revision });
      }
      const emitted: SurfaceEmission[] = [];
      let ready!: () => void;
      const raised = new Promise<void>(resolve => { ready = resolve; });
      const pending = f.call('credential_save', { provider }, { emitSurface: async surface => { emitted.push(surface); ready(); } });
      await Promise.race([raised, pending.then(() => assert.fail('expected a form'))]);
      submit(f, { apiKey: '' });
      const message = `${withHint ? '…-731, 27 chars. ' : ''}Saved, not tested.${provider === 'replicate' ? ' Generation is not available yet for this provider.' : ''}`;
      assert.deepEqual(await pending, { saved: true, provider, configured: true,
        tokenHint: withHint ? { length: 27, last4: '-731' } : null, connection: 'not_tested', message });
      assert.equal(emitted.length, 2);
      const html = (emitted[1]!.payload as { resource: { resource: { text: string } } }).resource.resource.text;
      assert.ok(html.includes(message));
      assert.match(html, /Provider key saved/);
      assert.match(html, /data-state="done"/);
      assert.equal(f.surfaces.size(), 0);
      assertNoSecret(emitted);
    });
  }
}

for (const ending of ['blank', 'safe-failure', 'raw-failure', 'cancelled', 'expired', 'abandoned'] as const) {
  test(`L241 ${ending} pins the declined result and outcome visibility`, async t => {
    t.mock.method(console, 'warn', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(true, { idleTtlMs: 5 });
    if (ending === 'raw-failure') f.repo.replaceWorkspace = async () => { throw new Error('storage unavailable'); };
    const controller = new AbortController();
    const { pending, emitted } = await form(f, { signal: controller.signal });
    switch (ending) {
      case 'expired': f.exchangeClock.advanceMs(5); t.mock.timers.tick(5); break;
      case 'abandoned': controller.abort(); break;
      case 'cancelled': submit(f, { [SURFACE_DISMISSED_PARAM]: true }); break;
      case 'blank': submit(f, { apiKey: '   ' }); break;
      case 'safe-failure': submit(f, { apiKey: 'x'.repeat(8193) }); break;
      case 'raw-failure': submit(f, { apiKey: SECRET }); break;
    }
    const result = await pending;
    const messages = {
      blank: 'Enter a token. Spaces alone are not a token.',
      'safe-failure': 'The token exceeds the 8192-character limit. Copy only the token.',
      'raw-failure': 'Nothing was saved. Check the key and the server credential store, then try again.',
    };
    const declined = { saved: false, provider: 'openai', configured: false };
    if (ending === 'blank' || ending === 'safe-failure') assert.deepEqual(result, { ...declined, message: messages[ending] });
    else assert.deepEqual(result, declined);
    if (ending === 'blank' || ending === 'safe-failure' || ending === 'raw-failure') {
      assert.equal(emitted.length, 2);
      const html = (emitted[1]!.payload as { resource: { resource: { text: string } } }).resource.resource.text;
      assert.ok(html.includes(messages[ending]));
      assert.match(html, /Provider key not saved/);
      assert.match(html, /data-state="failed"/);
    } else assert.equal(emitted.length, 1);
    assert.deepEqual(await f.repo.listByWorkspaceId({ workspaceId: 'ws-t10' }), []);
    assert.equal(f.surfaces.size(), 0);
    assertNoSecret(emitted);
  });
}

test('an invalid secret-looking reason fails before a card opens and an approved save returns no key', async () => {
  const f = fixture();
  let opened = 0;
  await assert.rejects(saveMediaCredential({ ctx: {
    executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' },
    input: { provider: 'openai', reason: 'sk-' + 'a'.repeat(48) }, signal: new AbortController().signal,
  }, deps: f.deps, surfaces: { surfaceExchanges: f.surfaces }, host: mediaProviderHost }, { emitSurface: async () => { opened++; throw new Error("unexpected card"); } }), CredentialInputError);
  assert.equal(opened, 0);
  assert.deepEqual(f.auth, []);
  const { pending, emitted } = await form(f);
  submit(f, { apiKey: SECRET });
  const result = await pending as { saved: boolean };
  assert.equal(result.saved, true);
  assertNoSecret(result);
  assertNoSecret(emitted);
});

test("media provider deletion rejects model-supplied confirmation and stale approval", async () => {
  const f = fixture();
  const { buildMediaProviderDeleteRegistrations } = await import("../../permanent-delete/tool-registrations.js");
  const { bindMediaProviderDelete } = await import("../provider-card-host.js");
  const providerId = "stored-provider";
  const { workspaceId } = f.deps;
  const initial = { workspaceId, providerId, baseUrl: null, model: "old", sealed: null, keyTail: null,
    aadVersion: 0, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" };
  await f.repo.upsert(initial);
  const [tool] = buildMediaProviderDeleteRegistrations({ deps: bindMediaProviderDelete({ deps: f.deps }),
    surfaces: { surfaceExchanges: f.surfaces, assertChatDeleteAllowed: async () => {} },
  });
  assert.ok(tool);
  const ctx = { executionId: "e", run: { id: "r" }, principal: { id: "person" }, signal: new AbortController().signal };
  await assert.rejects(tool.handler({ ...ctx, input: { providerId, confirmed: true } }), /confirmed/);
  await assert.rejects(tool.handler({ ...ctx, input: { providerId, checked: true } }), /checked/);
  await assert.rejects(tool.handler({ ...ctx, input: { providerId } }, { emitSurface: async () => {
    await f.repo.upsert({ ...initial, model: "new", updatedAt: "2026-10-02T00:00:00.000Z" });
    const exchangeId = f.surfaces.findTypedAnswerTarget({ principalId: "person", toolId: tool.descriptor.id })!;
    assert.equal(f.surfaces.deliver({ exchangeId, principalId: "person", params: { decision: "confirm" } }, { toolId: tool.descriptor.id }).ok, true);
  } }), /changed while confirmation was open/);
  assert.equal((await f.repo.listByWorkspaceId({ workspaceId }))[0]?.model, "new");
});
