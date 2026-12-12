import { createSiteCapabilityRegistry } from '../capability-registry.js';
import { createVisitorPageCapabilities, type VisitorPageTools } from '../visitor-page-tools.js';
import type { VisitorExecutionPorts } from '../visitor-execution-ports.js';
import { anonymousMemberAccess } from './member-access.fixture.js';
import { InMemoryPostRepo, listPublishedPosts } from '#src/features/post/index';
import test from 'node:test';
import { agentHandleSegment } from '@jini-ai/core/agent-handles';
import assert from 'node:assert/strict';
import { parseVisitorToolPolicy, resolveVisitorToolChoice, visitorToolBudgetId } from '#src/contracts/site-assistant/visitor-tools';
import { publishVisitorPage, readVisitorPagePublication } from '#src/features/theme/visitor-publication';

test('page grants migrate Off/Ask and limits; quotas keep their original identity', () => {
  for (const mode of ['off', 'ask', 'auto'] as const) {
    const policy = parseVisitorToolPolicy({ value: { version: 1, tools: { navigate_to_entry: { mode, limits: { perIpPerHour: 2, perSitePerDay: 3 } } } } });
    assert.deepEqual(resolveVisitorToolChoice({ policy, toolId: 'page.navigate' }), { mode, limits: { perIpPerHour: 2, perSitePerDay: 3 } });
    assert.equal(visitorToolBudgetId({ toolId: 'page.navigate' }), 'navigate_to_entry');
  }
  const policy = parseVisitorToolPolicy({ value: { version: 1, tools: { 'page.fill': { mode: 'ask' } } } });
  assert.equal(resolveVisitorToolChoice({ policy, toolId: 'page.fill' }).mode, 'ask');
  assert.equal(resolveVisitorToolChoice({ policy, toolId: 'page.click' }).mode, 'off');
});
test('only server-reviewed annotations publish handles; collisions and private nodes grant nothing', () => {
  const html = publishVisitorPage({ html: '<html><body><main data-visitor-scope><button type="button" data-toolname="menu_open" data-tooldescription="Open" data-tool-action="menu">Open</button><p data-toolname="dup" data-tooldescription="One" data-tool-action="read">One</p><p data-toolname="dup" data-tooldescription="Two" data-tool-action="read">Two</p><aside data-agent-private><button data-toolname="private" data-tooldescription="Private" data-tool-action="menu">Secret</button></aside><button data-agent-element="admin-save">Save</button></main><div id="tovu-site-assistant-root"></div></body></html>' });
  const json = html.match(/<script type="application\/json" id="tovu-visitor-publication">(.*?)<\/script>/s)![1]!;
  const manifest = JSON.parse(json);
  assert.deepEqual(manifest.elements.map((element: { handle: string }) => element.handle), [`visitor-${agentHandleSegment({ value: 'menu_open' })}`]);
  assert.ok(readVisitorPagePublication({ revision: manifest.revision }));
  assert.equal(readVisitorPagePublication({ revision: 'forged' }), null);
});
test('mixed-version migration retains the stricter mode and both smaller allowances', () => {
  const policy = parseVisitorToolPolicy({ value: { version: 1, tools: {
    navigate_to_entry: { mode: 'off', limits: { perIpPerHour: 2, perSitePerDay: 50 } },
    'page.navigate': { mode: 'auto', limits: { perIpPerHour: 30, perSitePerDay: 10 } },
  } } });
  assert.deepEqual(policy.tools['page.navigate'], { mode: 'off', limits: { perIpPerHour: 2, perSitePerDay: 10 } });
  assert.equal(Object.hasOwn(policy.tools, 'navigate_to_entry'), false);
});
test('a publication from another workspace cannot grant this site handles', () => {
  const html = publishVisitorPage({ workspaceId: 'site-a', html: '<html><body><div id="tovu-site-assistant-root"></div></body></html>' });
  const revision = JSON.parse(html.match(/id="tovu-visitor-publication">(.*?)<\/script>/s)![1]!).revision;
  assert.ok(readVisitorPagePublication({ revision, workspaceId: 'site-a' }));
  assert.equal(readVisitorPagePublication({ revision, workspaceId: 'site-b' }), null);
  assert.ok(readVisitorPagePublication({ revision, workspaceId: 'site-a' }));
});

test('concurrent documents at the same path retain independent publications inside the document body', () => {
  const first = publishVisitorPage({ workspaceId: 'concurrent', path: '/about', html: '<html><body><main data-visitor-scope data-toolname="content" data-tooldescription="Content" data-tool-action="read">Public</main><div id="tovu-site-assistant-root"></div></body></html>' });
  const second = publishVisitorPage({ workspaceId: 'concurrent', path: '/about', html: '<html><body><div id="tovu-site-assistant-root"></div></body></html>' });
  const revisionOf = (html: string) => JSON.parse(html.match(/id="tovu-visitor-publication">(.*?)<\/script>/s)![1]!).revision;
  assert.notEqual(revisionOf(first), revisionOf(second));
  assert.equal(readVisitorPagePublication({ revision: revisionOf(first), workspaceId: 'concurrent' })?.elements.length, 1);
  assert.equal(readVisitorPagePublication({ revision: revisionOf(second), workspaceId: 'concurrent' })?.elements.length, 0);
  assert.match(first, /<\/script><\/body><\/html>$/);
});

test('derived mobile handles cannot collide with authored handles', () => {
  const html = publishVisitorPage({ html: '<html><body><nav class="main-nav" data-visitor-scope><a href="/public" data-toolname="docs" data-tooldescription="Docs" data-tool-action="navigate">Docs</a><a href="/public" data-toolname="docs-mobile" data-tooldescription="Other" data-tool-action="navigate">Other</a></nav><div id="tovu-site-assistant-root"></div></body></html>' });
  const manifest = JSON.parse(html.match(/id="tovu-visitor-publication">(.*?)<\/script>/s)![1]!);
  assert.equal(manifest.elements.some((entry: { handle: string }) => entry.handle === 'visitor-docs-mobile'), false);
  const handles = manifest.elements.map((entry: { handle: string }) => entry.handle);
  assert.equal(new Set(handles).size, handles.length);
});

function pageTurn() {
  const workspaceId = 'visitor-turn';
  const html = publishVisitorPage({ workspaceId, path: '/about', html: '<html><body><main data-visitor-scope data-toolname="content" data-tooldescription="Content" data-tool-action="read">Public</main><div id="tovu-site-assistant-root"></div></body></html>' });
  const revision = /data-agent-publication="([^"]+)"/.exec(html)?.[1];
  assert.ok(revision);
  const publication = readVisitorPagePublication({ revision, workspaceId });
  assert.ok(publication);
  const target = publication.elements[0];
  assert.ok(target);
  const deps = { workspaceId, postRepo: new InMemoryPostRepo({}), listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const calls: string[] = [];
  const page: VisitorPageTools = { publication, listPages: async () => [{ id: 'about', path: '/about', label: 'About' }],
    registrations: ['page.screenshot', 'page.highlight'].map(id => ({
      descriptor: { id }, policy: { authorize: () => 'allow' },
      handler: async () => { calls.push(id); return { ok: true }; },
    })) };
  const policy = parseVisitorToolPolicy({ value: { version: 1, tools: { 'page.highlight': { mode: 'auto' }, 'page.scroll_to': { mode: 'auto' } } } });
  const visitorExecution: VisitorExecutionPorts = { workspaceId, initialPolicy: policy, readPolicy: async () => policy,
    budgets: { charge: async () => true }, ip: 'ip', runId: 'turn', clock: { nowMs: () => 0, nowIso: () => '1970-01-01T00:00:00.000Z' },
    ids: { newId: () => 'attempt' }, sink: { append: async () => {} }, reportError: ({ error }) => { throw error; } };
  const registry = createSiteCapabilityRegistry(deps, { visitorExecution, page });
  const invoke = (name: string) => registry.invoke({ name, caller: 'anonymous-visitor', input: { handle: target.handle } });
  return { calls, invoke, schemas: registry.schemas, capabilities: createVisitorPageCapabilities({ deps, page }) };
}

for (const name of ['page.screenshot', 'page.scroll_to']) {
  test(`visitor turn excludes and refuses ${name} without dispatch`, async () => {
    const { calls, invoke, schemas, capabilities } = pageTurn();
    assert.equal(capabilities.some(tool => tool.name === name), false);
    assert.equal(schemas.some(schema => schema.name === name), false);
    assert.equal((await invoke(name)).kind, 'refused');
    assert.deepEqual(calls, []);
  });
}

test('a bound reviewed action executes on a live public target in Auto mode', async () => {
  const { calls, invoke, schemas } = pageTurn();
  assert.ok(schemas.some(schema => schema.name === 'page.highlight'));
  assert.equal((await invoke('page.highlight')).kind, 'ok');
  assert.deepEqual(calls, ['page.highlight']);
});
