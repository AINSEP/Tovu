import { SOURCE_CONTROL_CREDENTIAL_DEPS } from "#src/features/source-control/store";
/** t10: real human exchange and credential persistence; fake only the provider network boundary. */
import { credentialSaveFixtureInput, credentialSaveFixtureRegistrations } from "../../../__tests__/support/credential-save.js";
import { credentialSaveCatalog, credentialSaveDerivedRisk } from "../../custom-credentials/credential-save-tool.js";
/** t10: real human exchange and credential persistence; fake only the provider network boundary. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SurfaceEmission, SurfaceEmitter, ToolExecutionContext } from '@jini-ai/core';

/** Context fields a test call may override, plus the surface channel the handler receives separately. */
type CallExtra = Partial<ToolExecutionContext> & { emitSurface?: SurfaceEmitter };
import { createSurfaceExchangeStore, SURFACE_DISMISSED_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryKeyring } from '../../webhooks/keyring.env.js';
import { InMemorySourceControlCredentialSetRepo } from '../repo.memory.js';
import { listSourceControlCredentials, resolveDefaultForSourceControl } from '@jini-ai/devops/source-control/site/store';
import { sourceControlDerivedRisk } from '@jini-ai/devops/source-control/site/tool-registrations';
import { buildSourceControlCredentialHandler, buildSourceControlRegistrations, sourceControlAgentToolCatalog } from '../tool-registrations.js';
import { githubFromSource } from './fixtures/github-from-source.js';
import { exampleRegistry } from './fixtures/example-provider.js';
import { isMcpUiToolCallAllowed, isMcpUiToolCallPermitted } from '../../../assistant/mcp-ui-tool-calls.js';
import { startMcpUiToolCallsServer } from "../../../assistant/__tests__/support/mcp-ui-tool-calls-server.js";
import { SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import type { ToolExecutor } from '@jini-ai/daemon';
import { PROPOSE_CREDENTIAL_ABORTED, PROPOSE_CREDENTIAL_CANCELLED, PROPOSE_CREDENTIAL_CLOSED, PROPOSE_CREDENTIAL_SAVE_FAILED } from '@jini-ai/devops/source-control/site/credential-setup';
import { proposeSourceControlCredential, type SourceControlCredentialSetupDeps } from '../credential-setup.js';
import type { LoadedSourceControlProvider, LoadSourceControlProviders, SourceControlProviderDescriptor } from '../provider-registry.js';
import type { SourceControlProviderModule } from '@jini-ai/devops/source-control/site/provider-module';
import { createSystemClock } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { ProjectKeyCreateConflictError } from '#src/contracts/core/credential-store';


const ID = 'credential_save';
const SECRET = 't10-source-secret-unique-982';
test('t10 source credential form submit and cancel pass both MCP-UI callback gates', () => {
  assert.equal(isMcpUiToolCallAllowed({ toolName: ID }), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: ID, answersAnExchange: true }), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: ID, answersAnExchange: false }), false, 'secrets must only answer a parked exchange, never enter a fresh audited tool call');
  assert.equal(isMcpUiToolCallAllowed({ toolName: 'source_control_get_capabilities' }), false);
});

test('t10 source callback delivers a human token only to its parked call, rejects wrong principals and replay', async (t) => {
  const f = fixture(); const { pending, emitted } = await form(f);
  // Drive the production route over real HTTP: the route mounts through the Jini route table, so there is no handler to capture.
  const server = await startMcpUiToolCallsServer({ t, deps: {
    scheduler: nodeIntervalScheduler, surfaceExchanges: f.surfaces,
    toolExecutor: { execute: async () => assert.fail('human secrets must never enter a fresh tool execution') } as unknown as ToolExecutor,
  } });
  async function callback(principal: string, params: Record<string, unknown>) {
    const { status, body } = await server.post({ body: { toolName: ID, params }, principalId: principal });
    return { status, body };
  }
  assert.deepEqual(await callback('person', { label: 'Human label', token: SECRET }), { status: 403, body: {
    error: "'credential_save' is not an MCP-UI-redeemable tool", code: 'TOOL_NOT_ALLOWLISTED',
  } });
  const params = { [SURFACE_EXCHANGE_ID_PARAM]: 'source-exchange-t10', label: 'Human label', token: SECRET };
  assert.deepEqual(await callback('intruder', params), { status: 409, body: {
    error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'binding-mismatch',
  } });
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []);
  assert.deepEqual(await callback('person', params), { status: 202, body: { delivered: true } });
  const result = await pending;
  assert.deepEqual(result, { saved: true, credentialId: 'credential-t10', provider: 'github', label: 'Human label', tokenHint: { length: 28, last4: '-982' }, connection: 'connected', message: '…-982, 28 chars. Connected.' });
  assertNoSecret(result); assertNoSecret(emitted);
  assert.equal((await resolveDefaultForSourceControl({ repo: f.repo, sealer: f.sealer, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10', providerId: 'github' }))?.connection.token, SECRET);
  assert.deepEqual(await callback('person', params), { status: 409, body: {
    error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'unknown-or-closed',
  } });
  assert.equal(f.surfaces.size(), 0);
});
function fixture(allowed = true, exchangeOptions: NonNullable<Parameters<typeof createSurfaceExchangeStore>[1]> = {}) {
  const repo = new InMemorySourceControlCredentialSetRepo(); const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring }); const auth: unknown[] = [];
  const deps = { workspaceId: 'ws-t10', sourceControlCredentialSetRepo: repo, siteAssistantSecretSealer: sealer,
    siteAssistantSecretKeyring: keyring, clock: { nowMs: () => Date.parse('2026-10-01T00:00:00.000Z'), nowIso: () => '2026-10-01T00:00:00.000Z' }, idGen: { newId: () => 'credential-t10' },
    sourceControlExportRootDir: '/unused', exportSiteBound: async () => assert.fail('setup must not export'),
    staticSiteContext: async () => assert.fail('credential setup must not read export context'),
    staticSitePackager: { get entryFile(): string { return assert.fail('credential setup must not package a site'); }, packageSite: () => assert.fail('credential setup must not package a site') },
    loadSourceControlProviders: githubFromSource,
    customCredentialsHttpClient: { send: async (request: { url: string; headers: Readonly<Record<string, string>> }, options?: { redirect?: string }) => {
      assert.equal(request.url, 'https://api.github.com/user');
      assert.equal(request.headers.Authorization, `Bearer ${SECRET}`);
      assert.equal(options?.redirect, 'error');
      return { status: 200, headers: {}, bodyText: JSON.stringify({ login: 't10-owner' }) };
    } },
    authorize: async (input: unknown) => { auth.push(input); return { allowed, reason: allowed ? 'matched' : 'insufficient_permission' }; } };
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => 'source-exchange-t10' }, defaultChannel: "mcp-ui" }, { ...exchangeOptions });
  const registrations = credentialSaveFixtureRegistrations({ registrations: buildSourceControlRegistrations(deps, { surfaceExchanges: surfaces }), adapters: { sourceControl: buildSourceControlCredentialHandler({ deps, surfaces: { surfaceExchanges: surfaces } }) } });
  function tool() { const found = registrations.find(r => r.descriptor.id === ID); assert.ok(found, `expected '${ID}' to be wired`); return found; }
  function call(input: unknown, extra: CallExtra = {}) { return invokeFixtureHandler(tool(), { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: credentialSaveFixtureInput({ input, kind: 'source-control' }), signal: new AbortController().signal, ...extra }); }
  return { repo, sealer, deps, surfaces, call, auth, tool };
}
async function form(f: ReturnType<typeof fixture>, extra: CallExtra = {}) {
  const emitted: SurfaceEmission[] = []; let raised!: () => void;
  const ready = new Promise<void>(resolve => { raised = resolve; });
  const pending = f.call({ provider: 'github', label: 'My backup connection' }, { emitSurface: async s => { emitted.push(s); raised(); }, ...extra });
  await Promise.race([ready, pending.then(() => assert.fail('call returned without a form'))]);
  return { pending, emitted, html: (emitted[0]!.payload as { resource: { resource: { text: string } } }).resource.resource.text };
}
function submit(f: ReturnType<typeof fixture>, params: Record<string, unknown>) {
  assert.deepEqual(f.surfaces.deliver({ exchangeId: 'source-exchange-t10', principalId: 'person', params }, { toolId: ID }), { ok: true });
}
function assertNoSecret(value: unknown) { assert.equal(JSON.stringify(value).includes(SECRET), false, 'model/surface output contains submitted secret'); }

test('t10 source registration uses credential write permission, durable risk and exact non-secret model fields', () => {
  const f = fixture(); const entry = credentialSaveCatalog.find(t => t.name === ID); assert.ok(entry, 'source credential catalog entry exists');
  assert.equal(entry.authorization.permission, 'resolved-per-kind'); assert.equal(entry.sideEffects, 'mutates-durable-state');
  assert.equal(credentialSaveDerivedRisk.get(ID), 'mutates-durable-state'); assert.equal(f.tool().descriptor.readOnly, false);
  assert.deepEqual(Object.keys((entry.inputSchema as any).properties).sort(), ['baseUrl', 'category', 'kind', 'label', 'prefill', 'reason', 'target', 'worksFor']);
  assert.equal(entry.inputSchema!.additionalProperties, false);
});

test('t10 source form uses the provider declared masked field; submit saves a usable default and returns exact safe keys', async () => {
  const f = fixture(); const { pending, emitted, html } = await form(f);
  assert.match(html, /Connect GitHub/); assert.match(html, /My backup connection/);
  assert.match(html, /name="token"[^>]*type="password"|type="password"[^>]*name="token"/);
  assert.match(html, /credential_save/); assert.match(html, /source-exchange-t10/); assertNoSecret(emitted);
  assert.deepEqual(f.surfaces.deliver({ exchangeId: 'source-exchange-t10', principalId: 'intruder', params: { token: SECRET } }, { toolId: ID }), { ok: false, reason: 'binding-mismatch' });
  submit(f, { label: 'Human chosen label', token: SECRET, providerId: 'gitlab' });
  const result = await pending;
  assert.deepEqual(result, { saved: true, credentialId: 'credential-t10', provider: 'github', label: 'Human chosen label', tokenHint: { length: 28, last4: '-982' }, connection: 'connected', message: '…-982, 28 chars. Connected.' });
  assertNoSecret(result); assertNoSecret(emitted);
  const stored = await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' });
  assert.equal(stored.length, 1); assert.equal(stored[0]!.label, 'Human chosen label'); assert.equal(stored[0]!.isDefault, true); assert.equal(stored[0]!.accountLabel, 't10-owner');
  const resolved = await resolveDefaultForSourceControl({ repo: f.repo, sealer: f.sealer, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10', providerId: 'github' });
  assert.ok(resolved); assert.equal(resolved.connection.token, SECRET); assert.equal(resolved.connection.providerId, 'github');
  assert.equal(f.surfaces.size(), 0); assert.equal(emitted.length, 2);
  assert.deepEqual(f.auth, [{ principalId: 'person', permission: 'source-control.credentials.write', workspaceId: 'ws-t10', entityType: 'source-control' }]);
});

// Demo dry run 2026-10-05: a Cancel came back identical to a failed save, so the reply guessed
// "Either it was closed or the save failed". Each way of not saving now says which it was.
// Pins credential-setup.ts:138: cancelled runs must not emit an outcome on the form URI.
test('t10 source cancellation returns saved false, cancelled true, with no credential or outcome', async () => {
  const f = fixture(); const { pending, emitted } = await form(f); submit(f, { [SURFACE_DISMISSED_PARAM]: true, token: SECRET });
  assert.deepEqual(await pending, { saved: false, credentialId: null, provider: 'github', label: 'My backup connection', cancelled: true, message: PROPOSE_CREDENTIAL_CANCELLED });
  assert.deepEqual(emitted.map(s => (s.payload as { resource: { resource: { uri: string } } }).resource.resource.uri),
    ['ui://tovu/secret-card/credential_save/source-exchange-t10']);
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []); assert.equal(f.surfaces.size(), 0);
});

// Demo dry run 2026-10-05: the token form opened before the person heard the repository rules.
test('t10 source form states the backup repository rules next to the token rules', async () => {
  const f = fixture(); const { pending, html } = await form(f);
  assert.match(html, /private/); assert.match(html, /at least one commit/);
  submit(f, { [SURFACE_DISMISSED_PARAM]: true }); await pending;
});

test('t10 source capabilities guidance asks for the repository and states its rules before the form', async () => {
  const f = fixture();
  const registration = buildSourceControlRegistrations(f.deps, { surfaceExchanges: f.surfaces }).find(r => r.descriptor.id === 'source_control_get_capabilities'); assert.ok(registration);
  const out = await invokeFixtureHandler(registration, { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal }) as { providers: Array<{ guidance?: string }> };
  const guidance = out.providers[0]?.guidance ?? '';
  assert.match(guidance, /ask which repository/i); assert.match(guidance, /private/); assert.match(guidance, /at least one commit/); assert.match(guidance, /Contents/);
  assert.ok(guidance.indexOf('ask which repository') < guidance.indexOf('credential_save'), 'asks for the repository before opening the form');
});

test('t10 source permission denied opens no surface and does not read credentials', async () => {
  const f = fixture(false); f.repo.listByProvider = async () => assert.fail('unauthorized store access');
  f.deps.loadSourceControlProviders = async () => assert.fail('unauthorized provider lookup');
  await assert.rejects(f.call({ provider: 'github' }, { emitSurface: async () => assert.fail('unauthorized form') }),
    { message: "principal 'person' is not authorized for 'source-control.credentials.write' (insufficient_permission)" });
  assert.equal(f.surfaces.size(), 0);
});

test('t10 source failed outcome emission still returns the persisted safe result', async () => {
  const f = fixture(); let ready!: () => void;
  const raised = new Promise<void>(resolve => { ready = resolve; });
  let emissions = 0;
  const pending = f.call({ provider: 'github' }, { emitSurface: async () => {
    emissions += 1;
    if (emissions === 1) ready();
    else throw new Error('human closed the tab');
  } });
  await Promise.race([raised, pending.then(() => assert.fail('call returned without a form'))]);
  submit(f, { label: 'Saved despite closed tab', token: SECRET });
  const result = await pending;
  assert.deepEqual(result, { saved: true, credentialId: 'credential-t10', provider: 'github', label: 'Saved despite closed tab', tokenHint: { length: 28, last4: '-982' }, connection: 'connected', message: '…-982, 28 chars. Connected.' });
  assertNoSecret(result);
  const resolved = await resolveDefaultForSourceControl({ repo: f.repo, sealer: f.sealer, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10', providerId: 'github' });
  assert.equal(resolved?.connection.token, SECRET);
  assert.equal(emissions, 2); assert.equal(f.surfaces.size(), 0);
});

test('t10 source rejects unexpected model fields and unavailable hosts with exact actionable refusals', async () => {
  const f = fixture();
  await assert.rejects(f.call({ provider: 'github', token: SECRET }),
    { message: 'source_control_propose_credential accepts only provider and label; enter secrets in the human form.' });
  await assert.rejects(f.call({ provider: 'unknown' }),
    { message: 'No enabled source control provider declares this credential form. Call source_control_get_capabilities for available hosts.' });
});

// Pins credential-setup.ts:138's abandoned-run policy; the closed exchange also blocks sends.
test('t10 source missing channel and abort fail closed without an outcome', async () => {
  const f = fixture();
  await assert.rejects(f.call({ provider: 'github' }), { message: 'source_control_propose_credential requires an interactive form channel. Nothing was saved.' });
  const controller = new AbortController(); const { pending, emitted } = await form(f, { signal: controller.signal }); controller.abort();
  assert.deepEqual(await pending, { saved: false, credentialId: null, provider: 'github', label: 'My backup connection', cancelled: false, message: PROPOSE_CREDENTIAL_CLOSED });
  assert.deepEqual(emitted.map(s => (s.payload as { resource: { resource: { uri: string } } }).resource.resource.uri),
    ['ui://tovu/secret-card/credential_save/source-exchange-t10']);
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []); assert.equal(f.surfaces.size(), 0);
});

for (const token of ['', 42]) test(`t10 source malformed submitted token ${JSON.stringify(token)} saves nothing`, async () => {
  const f = fixture(); const { pending } = await form(f); submit(f, { label: 'New connection', token });
  assert.deepEqual(await pending, { saved: false, credentialId: null, provider: 'github', label: 'My backup connection', cancelled: false, message: 'Enter a token. Spaces alone are not a token.' });
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []);
});

// Contrast for credential-setup.ts:138: failed saves still render a failure outcome.
test('t10 source raw save errors stay secret and render the exact failure outcome', async () => {
  const f = fixture(); f.repo.vault.put = async () => { throw new Error(`db echoed ${SECRET}`); };
  const { pending, emitted } = await form(f); submit(f, { label: 'New connection', token: SECRET });
  const result = await pending;
  assert.deepEqual(result, { saved: false, credentialId: null, provider: 'github', label: 'My backup connection', cancelled: false, message: PROPOSE_CREDENTIAL_SAVE_FAILED });
  assert.deepEqual(emitted.map(s => (s.payload as { resource: { resource: { uri: string } } }).resource.resource.uri),
    ['ui://tovu/secret-card/credential_save/source-exchange-t10', 'ui://tovu/secret-card/credential_save/source-exchange-t10']);
  const outcome = (emitted[1]!.payload as { resource: { resource: { text: string } } }).resource.resource.text;
  assert.equal(outcome.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1], 'Credential not saved');
  // The renderer maps the outcome's state "failure" to the status region's data-state "failed".
  assert.deepEqual(outcome.match(/<p[^>]*role="status"[^>]*data-state="([^"]*)"[^>]*>([^<]*)<\/p>/)?.slice(1),
    ['failed', PROPOSE_CREDENTIAL_SAVE_FAILED]);
  assertNoSecret(result); assertNoSecret(emitted); assert.equal(f.surfaces.size(), 0);
});

test('t10 source commit without a credential names the setup tool', async () => {
  const f = fixture();
  const registration = buildSourceControlRegistrations(f.deps, { surfaceExchanges: f.surfaces }).find(r => r.descriptor.id === 'source_control_execute_commit'); assert.ok(registration);
  assert.deepEqual(await invokeFixtureHandler(registration, { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' },
    input: { provider: 'github', owner: 't10-owner', repo: 'site', commitMessage: 'Backup' }, signal: new AbortController().signal }),
    { committed: false, reason: 'no-credential', message: 'No GitHub source control credential is configured for this workspace. Call credential_save with kind source-control to open a human credential form before committing.' });
});

// Pins credential-setup.ts:138's expired-run policy; cancellation above detects guard removal.
test('t10 source expired form closes without saving or an outcome', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(true, { idleTtlMs: 5 }); const { pending, emitted } = await form(f); t.mock.timers.tick(5);
  assert.deepEqual(await pending, { saved: false, credentialId: null, provider: 'github', label: 'My backup connection', cancelled: false, message: PROPOSE_CREDENTIAL_CLOSED });
  assert.deepEqual(emitted.map(s => (s.payload as { resource: { resource: { uri: string } } }).resource.resource.uri),
    ['ui://tovu/secret-card/credential_save/source-exchange-t10']);
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []); assert.equal(f.surfaces.size(), 0);
});

test('t10 source initial emission failure releases the exchange', async () => {
  const f = fixture();
  await assert.rejects(f.call({ provider: 'github' }, { emitSurface: async () => { throw new Error('surface unavailable'); } }), { message: 'surface unavailable' });
  assert.equal(f.surfaces.size(), 0); assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []);
});

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  return registration.handler(required, emitSurface ? { emitSurface } : {});
}

/** A hand-written registry serving one host whose form has no help text and a non-secret field, and
 *  whose module learns the account label without any network call. */
function bitbucketRegistry(onLoad: () => void = () => {}): LoadSourceControlProviders {
  const descriptor: SourceControlProviderDescriptor = { id: 'bitbucket', label: 'Bitbucket', apiOrigin: 'https://api.bitbucket.org', module: './module.mjs',
    credential: { tokenField: 'token', fields: [{ name: 'token', label: 'App password', required: true, secret: true }, { name: 'username', label: 'Username', required: true }] } };
  const module = { create: () => ({ readAccountLabel: async () => 'bb-owner' }) } as unknown as SourceControlProviderModule;
  const loaded: LoadedSourceControlProvider = { descriptor, pluginId: 'bitbucket-plugin', module };
  return async () => { onLoad(); return { list: () => [loaded], get: ({ providerId: id }) => (id === 'bitbucket' ? loaded : undefined), refusals: [] }; };
}
function directDeps(f: ReturnType<typeof fixture>, load: LoadSourceControlProviders): SourceControlCredentialSetupDeps {
  const { customCredentialsHttpClient: _unused, ...rest } = f.deps;
  return { ...rest, loadSourceControlProviders: load };
}
function directCall(f: ReturnType<typeof fixture>, deps: SourceControlCredentialSetupDeps, input: unknown, extra: Partial<ToolExecutionContext> = {}, emitSurface?: (s: SurfaceEmission) => Promise<void>) {
  return proposeSourceControlCredential({ ctx: { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input, signal: new AbortController().signal, ...extra }, deps, surfaces: { surfaceExchanges: f.surfaces } }, emitSurface ? { emitSurface } : {});
}

test('a non-default token name stays on the human form and saves as canonical connection.token', async () => {
  const f = fixture();
  const base = exampleRegistry({ probe: false, ids: ['example-access'] }).list()[0]!;
  const loaded = { ...base, descriptor: { ...base.descriptor, credential: { tokenField: 'accessToken', fields: [
    { name: 'accessToken', label: 'Access token', required: true, secret: true as const },
    { name: 'username', label: 'Username', required: true },
  ] } } };
  const deps = directDeps(f, async () => ({ list: () => [loaded], get: ({ providerId: id }) => id === loaded.descriptor.id ? loaded : undefined, refusals: [] }));
  const emitted: SurfaceEmission[] = [];
  let raised!: () => void;
  const ready = new Promise<void>(resolve => { raised = resolve; });
  const pending = directCall(f, deps, { provider: 'example-access' }, {}, async surface => { emitted.push(surface); raised(); });
  await Promise.race([ready, pending.then(() => assert.fail('call returned without a form'))]);
  const html = (emitted[0]!.payload as { resource: { resource: { text: string } } }).resource.resource.text;
  assert.match(html, /name="accessToken"[^>]*type="password"|type="password"[^>]*name="accessToken"/);
  submit(f, { label: 'Team', accessToken: SECRET, username: 'operator', token: 'undeclared-token' });
  const saved = await pending;
  assert.equal(saved.saved, true);
  assertNoSecret(saved);
  assert.deepEqual((await resolveDefaultForSourceControl({ repo: f.repo, sealer: f.sealer, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10', providerId: 'example-access' }))?.connection,
    { providerId: 'example-access', token: SECRET, username: 'operator' });
  assert.equal(f.surfaces.size(), 0);
});

test('t10 source label over 200 characters is refused before any permission check or provider load', async () => {
  const f = fixture(); const deps = directDeps(f, async () => assert.fail('no provider lookup for an invalid label'));
  await assert.rejects(directCall(f, deps, { provider: 'github', label: 'x'.repeat(201) }), { message: 'Credential label must be at most 200 characters.' });
  assert.deepEqual(f.auth, []);
});

test('t10 source pre-aborted call returns declined without loading providers or opening a form', async () => {
  const f = fixture(); const controller = new AbortController(); controller.abort();
  const deps = directDeps(f, async () => assert.fail('aborted call must not load providers'));
  assert.deepEqual(await directCall(f, deps, { provider: 'github' }, { signal: controller.signal }, async () => assert.fail('aborted call must not open a form')),
    { saved: false, credentialId: null, provider: 'github', label: 'default', cancelled: false, message: PROPOSE_CREDENTIAL_ABORTED });
  assert.equal(f.surfaces.size(), 0);
});

test('t10 source call aborted while providers load returns declined and opens no form', async () => {
  const f = fixture(); const controller = new AbortController();
  const deps = directDeps(f, bitbucketRegistry(() => controller.abort()));
  assert.deepEqual(await directCall(f, deps, { provider: 'bitbucket', label: 'Team' }, { signal: controller.signal }, async () => assert.fail('aborted call must not open a form')),
    { saved: false, credentialId: null, provider: 'bitbucket', label: 'Team', cancelled: false, message: PROPOSE_CREDENTIAL_ABORTED });
  assert.equal(f.surfaces.size(), 0);
});

test('t10 source form without provider help shows the default hint, renders non-secret fields as text, saves with no injected fetch', async () => {
  const f = fixture(); const emitted: SurfaceEmission[] = []; let raised!: () => void;
  const ready = new Promise<void>(resolve => { raised = resolve; });
  const pending = directCall(f, directDeps(f, bitbucketRegistry()), { provider: 'bitbucket' }, {}, async s => { emitted.push(s); raised(); });
  await ready;
  const html = (emitted[0]!.payload as { resource: { resource: { text: string } } }).resource.resource.text;
  assert.match(html, /Type the secret here\. The assistant never sees it\./);
  assert.match(html, /name="token"[^>]*type="password"|type="password"[^>]*name="token"/);
  assert.doesNotMatch(html, /name="username"[^>]*type="password"|type="password"[^>]*name="username"/);
  assert.match(html, /name="username"/);
  submit(f, { label: 'Team', token: SECRET, username: 'bb-user' });
  assert.deepEqual(await pending, { saved: true, credentialId: 'credential-t10', provider: 'bitbucket', label: 'Team', tokenHint: { length: 28, last4: '-982' }, connection: 'saved', message: '…-982, 28 chars. Saved, not tested.' });
  const stored = await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' });
  assert.equal(stored[0]!.accountLabel, 'bb-owner');
});

// Abort while sealing is pending must not commit a credential after the run ends.
test('t10 source abort during sealing writes nothing', async () => {
  const f = fixture();
  const controller = new AbortController();
  const seal = f.sealer.seal.bind(f.sealer);
  f.sealer.seal = async input => {
    const sealed = await seal(input);
    controller.abort();
    return sealed;
  };
  const { pending, emitted } = await form(f, { signal: controller.signal });
  submit(f, { label: 'Human label', token: SECRET });
  assert.deepEqual(await pending, { saved: false, credentialId: null, provider: 'github', label: 'My backup connection', cancelled: false, message: PROPOSE_CREDENTIAL_CLOSED });
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []);
  assert.equal(emitted.length, 1);
  assert.equal(f.surfaces.size(), 0);
  assertNoSecret(emitted);
});

test('a credential save failure logs only fixed exchange metadata and leaves no persisted row', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const f = fixture();
  const writes: string[] = [];
  f.repo.vault.put = async input => {
    writes.push(input.record.workspaceId);
    throw new Error(`storage failure involving ${SECRET}`);
  };
  const { pending } = await form(f);
  submit(f, { label: 'New connection', token: SECRET });
  assert.deepEqual(await pending, { saved: false, credentialId: null, provider: 'github', label: 'My backup connection', cancelled: false, message: PROPOSE_CREDENTIAL_SAVE_FAILED });
  assert.deepEqual(writes, ['ws-t10']);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [[JSON.stringify({ toolId: 'credential_save', exchangeId: 'source-exchange-t10', saved: false })]]);
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []);
});

test('the direct credential setup binding reports a failed save without exposing storage detail', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const f = fixture();
  const writes: string[] = [];
  f.repo.vault.put = async input => {
    writes.push(input.record.workspaceId);
    throw new Error(`private storage detail ${SECRET}`);
  };
  const emitted: SurfaceEmission[] = [];
  let raised!: () => void;
  const ready = new Promise<void>(resolve => { raised = resolve; });
  const pending = directCall(f, directDeps(f, bitbucketRegistry()), { provider: 'bitbucket', label: 'Backup key' }, {}, async surface => {
    emitted.push(surface); raised();
  });
  await Promise.race([ready, pending.then(() => assert.fail('the human form must open'))]);
  submit(f, { label: 'Human label', token: SECRET, username: 'bb-user' });
  assert.deepEqual(await pending, { saved: false, credentialId: null, provider: 'bitbucket', label: 'Backup key', cancelled: false, message: PROPOSE_CREDENTIAL_SAVE_FAILED });
  assert.deepEqual(writes, ['ws-t10']);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [[JSON.stringify({ toolId: 'credential_save', exchangeId: 'source-exchange-t10', saved: false })]]);
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []);
  assert.equal(f.surfaces.size(), 0);
  assertNoSecret(emitted);
});

test('the direct credential setup binding preserves the safe shared-key conflict remedy', async () => {
  const f = fixture();
  f.repo.vault.put = async () => { throw new ProjectKeyCreateConflictError({}); };
  let raised!: () => void;
  const ready = new Promise<void>(resolve => { raised = resolve; });
  const pending = directCall(f, directDeps(f, bitbucketRegistry()), { provider: 'bitbucket', label: 'Backup key' }, {}, async () => { raised(); });
  await Promise.race([ready, pending.then(() => assert.fail('the human form must open'))]);
  submit(f, { label: 'Human label', token: SECRET, username: 'bb-user' });
  const result = await pending;
  assert.equal(result.saved, false);
  assert.equal(result.credentialId, null);
  assert.match(result.message, /Use a saved key/);
  assert.match(result.message, /P25_KEY_CREATE_CONFLICT/);
  assertNoSecret(result);
  assert.deepEqual(await listSourceControlCredentials({ repo: f.repo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: 'ws-t10' }), []);
  assert.equal(f.surfaces.size(), 0);
});
