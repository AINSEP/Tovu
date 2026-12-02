import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolExecutionContext, ToolRegistration } from '@jini-ai/core';
import { PAGE_CAPABILITIES } from '@jini-ai/agentic';
import { InMemoryPostRepo, listPublishedPosts } from '#src/features/post/index';
import { publishVisitorPage, readVisitorPagePublication } from '#src/features/theme/visitor-publication';
import { createVisitorPageCapabilities, type VisitorPageTools } from '../visitor-page-tools.js';
import { anonymousMemberAccess } from './member-access.fixture.js';

function pageFixture({ path }: { path?: string }, _optional = {}) {
  const deps = { postRepo: new InMemoryPostRepo({}), workspaceId: 'page-tools-gap', listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const html = publishVisitorPage({ workspaceId: deps.workspaceId, path, html: '<html><body><main data-visitor-scope><button type="button" data-toolname="menu" data-tooldescription="Open menu" data-tool-action="menu">Menu</button></main><div id="tovu-site-assistant-root"></div></body></html>' });
  const revision = /data-agent-publication="([^"]+)"/.exec(html)![1]!;
  const publication = readVisitorPagePublication({ revision, workspaceId: deps.workspaceId })!;
  const received: ToolExecutionContext[] = [];
  const registrations: ToolRegistration[] = PAGE_CAPABILITIES.map(capability => ({
    descriptor: { id: capability.id }, policy: { authorize: () => 'allow' },
    handler: async context => { received.push(context); return { operated: capability.id }; },
  }));
  const pages = [{ id: 'contact', label: 'Contact', path: '/contact' }, { id: 'pricing', label: 'Pricing', path: '/pricing' }];
  const page: VisitorPageTools = { publication, registrations, listPages: async () => pages };
  const context: ToolExecutionContext = { executionId: 'exec-page', principal: { id: 'guest' }, run: { id: 'run-page' },
    signal: new AbortController().signal, input: { stale: true } };
  return { deps, page, received, context };
}

test('navigation delegates a detached server target and strips model routing fields', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const f = pageFixture({ path: '/contact' });
  const checked: unknown[] = [];
  const page = { ...f.page, assertPath: async (args: { path: string }) => { checked.push(args); } };
  const capability = createVisitorPageCapabilities({ deps: f.deps, page }).find(entry => entry.name === 'page.navigate')!;
  const input = { slug: 'pricing', page: 'forged', entity: { type: 'page', id: 'wrong' }, query: {} };
  assert.deepEqual(await capability.execute({ input, context: f.context }), { result: { operated: 'page.navigate' } });
  assert.deepEqual(checked, [{ path: '/pricing' }]);
  assert.deepEqual(f.received, [{ ...f.context, input: { page: 'pricing', __visitorPage: {
    revision: f.page.publication.revision, approved: true, path: '/pricing',
    pages: [{ id: 'pricing', label: 'Pricing' }, { id: 'contact', label: 'Contact' }],
  } } }]);
  assert.deepEqual(input, { slug: 'pricing', page: 'forged', entity: { type: 'page', id: 'wrong' }, query: {} });
});

test('a published menu action delegates without a navigation path or mutating the model input', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const f = pageFixture({});
  const capability = createVisitorPageCapabilities({ deps: f.deps, page: f.page }).find(entry => entry.name === 'page.click')!;
  const input = { handle: 'visitor-menu' };
  assert.equal(capability.acceptsInput!({ input }), true);
  assert.equal(capability.requiresConfirmation!({ input }), false);
  assert.deepEqual(await capability.execute({ input, context: f.context }), { result: { operated: 'page.click' } });
  assert.deepEqual(f.received, [{ ...f.context, input: { handle: 'visitor-menu', __visitorPage: {
    revision: f.page.publication.revision, approved: true,
    pages: [{ id: 'contact', label: 'Contact' }, { id: 'pricing', label: 'Pricing' }],
  } } }]);
  assert.deepEqual(input, { handle: 'visitor-menu' });
});

test('unpublished handles are refused even when execute is called without the input precheck', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const f = pageFixture({ path: '/contact' });
  const capability = createVisitorPageCapabilities({ deps: f.deps, page: f.page }).find(entry => entry.name === 'page.click')!;
  assert.equal(capability.acceptsInput!({ input: { handle: 'admin-save' } }), false);
  await assert.rejects(capability.execute({ input: { handle: 'admin-save' }, context: f.context }), {
    name: 'Error', message: 'Unpublished page action',
  });
  assert.deepEqual(f.received, []);
});

test('missing execution context and expired publication each refuse before listing or delegation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const f = pageFixture({ path: '/contact' });
  const listed: string[] = [];
  const capability = createVisitorPageCapabilities({ deps: f.deps, page: { ...f.page, listPages: async () => { listed.push('read'); return []; } } })
    .find(entry => entry.name === 'page.navigate')!;
  await assert.rejects(capability.execute({ input: { slug: 'pricing' } }), { name: 'Error', message: 'Page publication expired' });
  t.mock.timers.tick(30 * 60_000);
  await assert.rejects(capability.execute({ input: { slug: 'pricing' }, context: f.context }), { name: 'Error', message: 'Page publication expired' });
  assert.deepEqual(listed, []);
  assert.deepEqual(f.received, []);
});
