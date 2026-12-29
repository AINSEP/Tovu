/** @file Consent 1b: every tool, real confirmation exchange, stale cards and fail-closed writes. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createSystemClock } from '@jini-ai/platform/system';
import type { ToolExecutionContext, ToolExecutionOptions } from '@jini-ai/core';
import { buildConsentRegistrations, consentDerivedRisk, contributeConsentTools } from '@jini-ai/cookie-consent/site/tool-registrations';
import { consentToolHost as host } from '../host-bindings.js';
import { consentFixture } from './fixture.js';
import { nativeToolMetadata } from '#src/contracts/core/tool-metadata/index';
import { SITE_CONSENT_DEFAULT_CSS } from '@jini-ai/cookie-consent/site/config';
import { contentKernel } from '#src/platform/db/content-kernel';
import { createSiteConsentStore } from '@jini-ai/cookie-consent/site/revisions.repo';

function tools({ t, signal }: { t: import('node:test').TestContext; signal?: AbortSignal }, _options = {}) {
  const f = consentFixture({ t });
  let exchangeCount = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => `exchange-${++exchangeCount}` }, defaultChannel: 'mcp-ui' });
  const registrations = buildConsentRegistrations({ siteConsent: f.service, host }, { surfaceExchanges });
  const call = (name: string, input: unknown = {}, options: ToolExecutionOptions = {}) => {
    const tool = registrations.find(item => item.descriptor.id === name); assert.ok(tool);
    const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'owner' }, run: { id: 'run' }, input, signal: signal ?? new AbortController().signal };
    return tool.handler(ctx, options);
  };
  const answer = (toolId: string, decision: 'confirm' | 'cancel' | 'typed' = 'confirm', before?: () => void | Promise<void>): ToolExecutionOptions => ({ emitSurface: async () => {
    await before?.();
    surfaceExchanges.deliver({ exchangeId: `exchange-${exchangeCount}`, principalId: 'owner', params: decision === 'typed' ? { __typedAnswer: 'yes' } : { decision } }, { toolId });
  } });
  return { ...f, registrations, call, answer, surfaceExchanges };
}

for (const name of ['consent_get_settings', 'consent_get_readiness', 'consent_explain_blocked']) test(`${name} is read-only, permission checked and rejects model approval fields`, async t => {
  const f = tools({ t });
  assert.ok(await f.call(name));
  assert.equal(f.registrations.find(item => item.descriptor.id === name)?.descriptor.readOnly, true);
  assert.equal(consentDerivedRisk.get(name), 'none');
  await assert.rejects(f.call(name, { confirm: true }));
  f.ports.store = undefined; await assert.rejects(f.call(name), /unavailable/);
  f.deny(); await assert.rejects(f.call(name), /not authorized/);
  assert.deepEqual(await f.store.read({}), { draft: null, published: null });
});

for (const name of ['consent_publish_settings']) test(`${name} refuses headless, cancelled, typed and revoked approvals without mutating published policy`, async t => {
  const f = tools({ t });
  const saved = name === 'consent_publish_settings' ? await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: null }) : null;
  const input = saved ? { draftId: saved.revision.id, expectedPublishedId: null } : { config: f.config, expectedDraftId: null };
  assert.ok(nativeToolMetadata.redeemableIds.has(name));
  assert.equal(f.registrations.find(item => item.descriptor.id === name)?.descriptor.readOnly, false);
  await assert.rejects(f.call(name, input), /NO_CONFIRMATION_CHANNEL/);
  for (const decision of ['cancel', 'typed'] as const) await f.call(name, input, f.answer(name, decision));
  assert.equal((await f.store.read({})).published, null);
  await assert.rejects(f.call(name, { ...input, confirm: true }));
  await assert.rejects(f.call(name, input, f.answer(name, 'confirm', f.deny)), /not authorized/);
  assert.equal((await f.store.read({})).published, null);
  assert.equal(f.surfaceExchanges.size(), 0);
});

test('draft and publish use fixed values; a changed draft invalidates an open publish card', async t => {
  const f = tools({ t });
  await f.call('consent_update_settings', { config: f.config, expectedDraftId: null }, f.answer('consent_update_settings'));
  const first = (await f.store.read({})).draft!;
  await assert.rejects(f.call('consent_publish_settings', { draftId: first.id, expectedPublishedId: null }, f.answer('consent_publish_settings', 'confirm', async () => {
    await f.service.saveDraft({ principalId: 'owner', config: { ...f.config, title: 'Changed during review' }, expectedDraftId: first.id });
  })), /changed|Reload/);
  assert.equal((await f.store.read({})).published, null);
  const latest = (await f.store.read({})).draft!;
  await f.call('consent_publish_settings', { draftId: latest.id, expectedPublishedId: null }, f.answer('consent_publish_settings'));
  assert.equal((await f.store.read({})).published?.config.title, 'Changed during review');
});

test('draft save aborts before the first SQL write', async t => {
  const controller = new AbortController();
  const reason = new DOMException('consent write cancelled', 'AbortError');
  const f = tools({ t, signal: controller.signal });
  const kernel = contentKernel({ store: f.db });
  const store = createSiteConsentStore({ tables: { revisions: "site_consent_revisions", heads: "site_consent_heads" }, workspaceId: 'ws', kernel: {
    query: kernel.query.bind(kernel),
    execute: kernel.execute.bind(kernel),
    transaction: kernel.transaction.bind(kernel),
    lockKey: async key => { await kernel.lockKey(key); controller.abort(reason); },
  } });
  f.ports.store = store;
  await assert.rejects(f.call('consent_update_settings', { config: f.config, expectedDraftId: null }, f.answer('consent_update_settings')), reason, 'The draft save rejects with the cancellation reason');
  assert.deepEqual(await store.read({}), { draft: null, published: null }, 'Cancellation leaves both consent pointers empty');
});

test('confirmed publication aborts before changing the public pointer', async t => {
  const controller = new AbortController();
  const reason = new DOMException('consent publication cancelled', 'AbortError');
  const f = tools({ t, signal: controller.signal });
  const saved = await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: null });
  const published = t.mock.fn(async () => {});
  f.ports.published = published;
  const kernel = contentKernel({ store: f.db });
  const store = createSiteConsentStore({ tables: { revisions: "site_consent_revisions", heads: "site_consent_heads" }, workspaceId: 'ws', kernel: {
    query: kernel.query.bind(kernel),
    execute: kernel.execute.bind(kernel),
    transaction: kernel.transaction.bind(kernel),
    lockKey: async key => { await kernel.lockKey(key); controller.abort(reason); },
  } });
  f.ports.store = store;
  await assert.rejects(f.call('consent_publish_settings', { draftId: saved.revision.id, expectedPublishedId: null }, f.answer('consent_publish_settings')), reason, 'The confirmed publication rejects with the cancellation reason');
  const state = await store.read({});
  assert.equal(state.draft?.id, saved.revision.id, 'Cancellation preserves the saved draft');
  assert.equal(state.published, null, 'Cancellation leaves the public pointer empty');
  assert.equal(published.mock.callCount(), 0, 'Cancellation does not refresh the published policy');
});

for (const name of ['consent_update_settings', 'consent_publish_settings']) test(`${name} does not acknowledge a failed durable write`, async t => {
  const f = tools({ t });
  const saved = name === 'consent_publish_settings' ? await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: null }) : null;
  const input = saved ? { draftId: saved.revision.id, expectedPublishedId: null } : { config: f.config, expectedDraftId: null };
  const failWrite = () => {
    f.ports.store = { ...f.store, saveDraft: async () => { throw new Error('write failed'); }, publish: async () => { throw new Error('write failed'); } };
  };
  // The direct draft path can hit a failing writer immediately. The publish path still waits.
  if (!saved) failWrite();
  await assert.rejects(f.call(name, input, f.answer(name, 'confirm', failWrite)), /write failed/);
  assert.equal((await f.store.read({})).published, null);
  if (!saved) assert.equal((await f.store.read({})).draft, null);
});

test('with no consent service bound, every tool fails closed instead of using a permissive fallback', async t => {
  const f = tools({ t });
  const unbound = buildConsentRegistrations({ host }, { surfaceExchanges: f.surfaceExchanges });
  const inputs: Record<string, unknown> = { consent_update_settings: { config: f.config, expectedDraftId: null }, consent_publish_settings: { draftId: 'draft', expectedPublishedId: null } };
  for (const tool of unbound) {
    const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'owner' }, run: { id: 'run' }, input: inputs[tool.descriptor.id] ?? {}, signal: new AbortController().signal };
    await assert.rejects(tool.handler(ctx, {}), { message: 'The site consent service is unavailable. Nothing was changed.' }, tool.descriptor.id);
  }
  assert.equal(unbound.length, 5);
});

for (const name of ['consent_get_readiness', 'consent_explain_blocked']) test(`${name} accepts an omitted input and a string path, and refuses a non-string path`, async t => {
  const f = tools({ t });
  const tool = f.registrations.find(item => item.descriptor.id === name); assert.ok(tool);
  const omitted = await tool.handler({ executionId: 'exec', principal: { id: 'owner' }, run: { id: 'run' }, input: undefined, signal: new AbortController().signal }, {});
  assert.deepEqual(omitted, await f.call(name, {}));
  assert.ok(await f.call(name, { path: '/' }));
  await assert.rejects(f.call(name, { path: 42 }), { message: 'path must be a local page path.' });
});

test('consent_get_settings accepts an omitted input the same as an empty one', async t => {
  const f = tools({ t });
  const tool = f.registrations.find(item => item.descriptor.id === 'consent_get_settings'); assert.ok(tool);
  const omitted = await tool.handler({ executionId: 'exec', principal: { id: 'owner' }, run: { id: 'run' }, input: undefined, signal: new AbortController().signal }, {});
  assert.deepEqual(omitted, await f.call('consent_get_settings', {}));
});

test('consent_publish_settings refuses a missing or stale draft id before asking for approval', async t => {
  const f = tools({ t });
  await assert.rejects(f.call('consent_publish_settings', { draftId: null, expectedPublishedId: null }), { message: 'Reload the saved consent draft before publishing.' });
  await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: null });
  await assert.rejects(f.call('consent_publish_settings', { draftId: 'not-the-draft', expectedPublishedId: null }), { message: 'Reload the saved consent draft before publishing.' });
  assert.equal(f.surfaceExchanges.size(), 0);
});

/** What the publish approval card tells the owner will happen to visitors. Jini words it by the policy's banner
 *  mode and by whether this replaces a published one, and by whether optional scripts are held while the banner is off. */
const PUBLISH_CARD_CASES = [
  { name: 'a first enabled policy asks visitors for consent', enabled: true, alreadyPublished: false, warning: 'Visitors will be asked for their consent.' },
  { name: 'an enabled policy replacing a published one asks visitors again', enabled: true, alreadyPublished: true, warning: 'Visitors will be asked again for this policy revision.' },
  { name: 'a disabled policy turns the banner off and holds optional scripts', enabled: false, alreadyPublished: false, warning: 'The banner will be off. Optional declared scripts will be held.' },
  { name: 'a disabled policy that does not hold scripts says they may run without a visitor choice', enabled: false, alreadyPublished: false, heldWhenConsentOff: false,
    warning: 'The banner will be off. Optional declared scripts may run without a visitor choice.' },
] as const;
for (const { name, enabled, alreadyPublished, warning, ...rest } of PUBLISH_CARD_CASES) test(`the publish approval card says ${name}`, async t => {
  const f = tools({ t });
  let expectedPublishedId: string | null = null;
  let expectedDraftId: string | null = null;
  if (alreadyPublished) {
    const first = await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: null });
    await f.call('consent_publish_settings', { draftId: first.revision.id, expectedPublishedId: null }, f.answer('consent_publish_settings'));
    expectedPublishedId = (await f.store.read({})).published?.id ?? null;
    expectedDraftId = first.revision.id;
    assert.ok(expectedPublishedId, 'the first policy is published before the replacement card is shown');
  }
  const config = { ...f.config, enabled, ...('heldWhenConsentOff' in rest ? { heldWhenConsentOff: rest.heldWhenConsentOff } : {}), title: alreadyPublished ? 'Second revision' : f.config.title };
  const saved = await f.service.saveDraft({ principalId: 'owner', config, expectedDraftId });
  const surfaces: unknown[] = [];
  const confirm = f.answer('consent_publish_settings');
  await f.call('consent_publish_settings', { draftId: saved.revision.id, expectedPublishedId }, { emitSurface: async (surface: unknown) => { surfaces.push(surface); await confirm.emitSurface?.(surface as never); } });
  const card = JSON.stringify(surfaces);
  assert.ok(card.includes(warning), `The approval card should include: ${warning}`);
  assert.equal((await f.store.read({})).published?.config.enabled, enabled);
});

test('contributeConsentTools contributes the consent domain builder and its derived risk table', () => {
  const contribution = contributeConsentTools({ host });
  assert.equal(contribution.domain, 'consent');
  // The contributor binds the host collaborators once, so `build` is a closure over buildConsentRegistrations.
  const surfaces = { surfaceExchanges: undefined } as unknown as Parameters<typeof buildConsentRegistrations>[1];
  const names = (registrations: ReturnType<typeof buildConsentRegistrations>) => registrations.map(registration => registration.descriptor.id);
  assert.deepEqual(names(contribution.build({}, surfaces)), names(buildConsentRegistrations({ host }, surfaces)));
  assert.equal(names(contribution.build({}, surfaces)).length, 5);
  assert.equal(contribution.risk, consentDerivedRisk);
});

for (const toolId of ['consent_publish_settings']) test(`${toolId} shows structured configuration changes with unchanged CSS collapsed`, async t => {
  const f = tools({ t });
  const previous = { ...f.config, title: 'Previous banner title', customCss: SITE_CONSENT_DEFAULT_CSS };
  const saved = await f.service.saveDraft({ principalId: 'owner', config: previous, expectedDraftId: null });
  await f.service.publish({ principalId: 'owner', draftId: saved.revision.id, expectedPublishedId: null });
  const config = { ...previous, title: 'Updated banner title' };
  const draft = toolId === 'consent_publish_settings'
    ? await f.service.saveDraft({ principalId: 'owner', config, expectedDraftId: saved.revision.id }) : null;
  const input = draft ? { draftId: draft.revision.id, expectedPublishedId: saved.revision.id } : { config, expectedDraftId: saved.revision.id };
  let html = '';
  const answer = f.answer(toolId, 'cancel');
  await f.call(toolId, input, { emitSurface: async emission => {
    html = (emission.payload as { resource: { resource: { text: string } } }).resource.resource.text;
    await answer.emitSurface!(emission);
  } });
  assert.match(html, /<dt>Title<\/dt>/);
  assert.match(html, /mcpui-detail-change[\s\S]*Before[\s\S]*Previous banner title[\s\S]*After[\s\S]*Updated banner title/);
  assert.match(html, /<details class="[^"]*mcpui-detail-unchanged"[\s\S]*Unchanged fields/);
  assert.match(html, /<dt>Privacy policy URL<\/dt>/);
  assert.match(html, /<dt>Custom CSS<\/dt><dd><details class="[^"]*mcpui-detail-code"/);
  assert.match(html, /View raw/);
  assert.equal((await f.store.read({})).published?.config.title, previous.title, 'cancel keeps the published configuration');
});

for (const toolId of ['consent_publish_settings']) test(`${toolId} preserves the retired flag without claiming page-wide script protection`, async t => {
  const f = tools({ t });
  const config = { ...f.config, allowUnsafeEval: true };
  const draft = toolId === 'consent_publish_settings' ? await f.service.saveDraft({ principalId: 'admin', config, expectedDraftId: null }) : null;
  const input = draft ? { draftId: draft.revision.id, expectedPublishedId: null } : { config, expectedDraftId: null };
  let shown = '';
  const answer = f.answer(toolId);
  await f.call(toolId, input, { emitSurface: async surface => {
    shown += JSON.stringify(surface);
    await answer.emitSurface!(surface);
  } });
  assert.doesNotMatch(shown, /weakens script protection/);
  assert.doesNotMatch(shown, /Optional scripts still wait for consent/);
  assert.match(shown, /Save|Publish/);
  assert.equal((await f.store.read({}))[draft ? 'published' : 'draft']?.config.allowUnsafeEval, true);
});

test('saving a consent draft preserves the retired flag and leaves the published policy alone', async t => {
  const f = tools({ t });
  const config = { ...f.config, allowUnsafeEval: true };
  await f.call('consent_update_settings', { config, expectedDraftId: null }, { emitSurface: async () => assert.fail('draft writes have no card') });
  const state = await f.store.read({});
  assert.equal(state.draft?.config.allowUnsafeEval, true);
  assert.equal(state.published, null);
});

test('reserved path refuses before local rendering', async t => {
  const f = tools({ t });
  const render = t.mock.fn(f.ports.renderPage);
  f.ports.renderPage = render;
  await assert.rejects(f.call('consent_get_readiness', { path: '/api/admin' }), /Choose a local public page path/);
  assert.equal(render.mock.callCount(), 0);
});

test("a rejected banner mode uses Tovu’s copy during held preparation without saving a draft", async t => {
  const f = tools({ t });
  let opened = false;
  await assert.rejects(f.call('consent_update_settings', { config: { ...f.config, bannerMode: 'invalid' }, expectedDraftId: null }, {
    emitSurface: async () => { opened = true; },
  }), { name: 'ToolInputError', message: 'Choose the Tovu banner, your own banner, or none.' });
  assert.equal(opened, false);
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.deepEqual(await f.store.read({}), { draft: null, published: null });
});

test('saving a consent draft never opens a card or changes the public policy', async t => {
  const f = tools({ t });
  const input = { config: f.config, expectedDraftId: null };
  await assert.rejects(f.call('consent_update_settings', { ...input, confirm: true }));
  assert.equal((await f.store.read({})).draft, null);
  assert.equal(nativeToolMetadata.redeemableIds.has('consent_update_settings'), false);
  assert.equal(f.registrations.find(item => item.descriptor.id === 'consent_update_settings')?.descriptor.readOnly, false);
  await f.call('consent_update_settings', input, { emitSurface: async () => assert.fail('a private draft must save directly') });
  const state = await f.store.read({});
  assert.ok(state.draft, "saving consent settings must create a draft");
  assert.equal(state.published, null);
  f.deny();
  await assert.rejects(f.call('consent_update_settings', { ...input, expectedDraftId: state.draft.id }), /not authorized/);
  assert.deepEqual(await f.store.read({}), state);
  assert.equal(f.surfaceExchanges.size(), 0);
});
