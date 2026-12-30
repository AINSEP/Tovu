import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryPostRepo } from '#src/features/post/index';
import { buildPostRecord } from '#src/features/post/__tests__/post-record.fixture';
import { registerRedirectsPhaseHandlers } from '@jini-ai/cms/redirects/site/phase-handler';
import { entryPublicPath, getNamedRoute, getSlugChangeCapture, isActive, postPublicPath, registerNamedRoute,
  registerResolvePhase, registerSlugChangeCapture, resetRoutingRegistrationsForTests, resolve,
  runPostContentPhase, runPreContentPhase, unregisterResolvePhaseOwner, urlFor } from '../adapter.js';
import { runPreContentPhase as runPublicPreContentPhase } from '../index.js';

const ctx = { workspaceId: 'workspace-rt', originOverride: 'https://rt.example/' };
test.beforeEach(() => resetRoutingRegistrationsForTests({}));
test.afterEach(() => resetRoutingRegistrationsForTests({}));

test('Tovu binds its existing publication, scheduling and Trash policy to Jini routing', async () => {
  const published = buildPostRecord({ id: 'post-rt', workspaceId: ctx.workspaceId, slug: 'hello', status: 'published' });
  const cases = [
    { post: published, expected: { path: '/hello', canonicalUrl: 'https://rt.example/hello' } },
    { post: { ...published, slug: '/' }, expected: { path: '/', canonicalUrl: 'https://rt.example/' } },
    { post: { ...published, status: 'draft' as const }, expected: null },
    { post: { ...published, deletedAt: '2026-10-09T00:00:00.000Z' }, expected: null },
    { post: { ...published, publishAt: '2999-01-01T00:00:00.000Z' }, expected: null },
    { post: { ...published, publishAt: '2000-01-01T00:00:00.000Z' }, expected: { path: '/hello', canonicalUrl: 'https://rt.example/hello' } },
  ];
  for (const { post, expected } of cases) {
    assert.deepEqual(entryPublicPath({ post, ctx }), expected);
    const repo = new InMemoryPostRepo({}, { initialRows: [post] });
    assert.deepEqual(await urlFor({ deps: { postRepo: repo }, target: { kind: 'entryRef', entryId: post.id }, ctx }), expected);
    assert.equal(await urlFor({ deps: { postRepo: repo }, target: { kind: 'entryRef', entryId: post.id }, ctx: { workspaceId: 'other' } }), null);
  }
  assert.equal(getNamedRoute({ name: 'home' }), '/');
  assert.equal(getNamedRoute({ name: 'search' }), '/search');
});

test('redirect registration and site phase readers use the same Jini instance; stale teardown preserves its replacement', async () => {
  const register = (location: string) => registerRedirectsPhaseHandlers({ registerResolvePhase, resolver: {
    resolve: async ({ phase }) => ({ matched: true, location: `${location}/${phase}`, statusCode: 301, redirectId: 'rule-rt', matchType: 'exact' }),
  } });
  const stale = register('/stale');
  const current = register('/current');
  stale();
  assert.deepEqual(await runPreContentPhase({ path: '/old', ctx }), { kind: 'redirect', location: '/current/pre_content', statusCode: 301 });
  assert.deepEqual(await runPostContentPhase({ path: '/old', ctx }), { kind: 'redirect', location: '/current/post_content', statusCode: 301 });
  current();
  assert.equal(await runPreContentPhase({ path: '/old', ctx }), null);
  assert.equal(await runPostContentPhase({ path: '/old', ctx }), null);
});

test('Tovu shares the Jini capture slot and stale disposers cannot unbind a newer capture', () => {
  const staleCapture = { onSlugChange: async () => {} };
  const currentCapture = { onSlugChange: async () => {} };
  const stale = registerSlugChangeCapture({ impl: staleCapture });
  const current = registerSlugChangeCapture({ impl: currentCapture });
  stale();
  assert.equal(getSlugChangeCapture({}), currentCapture);
  current();
  assert.equal(getSlugChangeCapture({}), undefined);
});

test('an optional resolver failure logs a safe operator diagnostic and the public route still reaches its next resolver', async t => {
  const log = t.mock.method(console, 'error', () => {});
  registerResolvePhase({ phase: 'pre_content', resolver: async () => { throw new TypeError('private resolver diagnostic'); } }, { onError: 'skip' });
  registerResolvePhase({ phase: 'pre_content', resolver: async (path, context) => {
    assert.equal(path, '/notes');
    assert.deepEqual(context, ctx);
    return { kind: 'redirect', location: '/field-notes', statusCode: 302 };
  } });
  assert.deepEqual(await runPublicPreContentPhase({ path: '/notes', ctx }), {
    kind: 'redirect', location: '/field-notes', statusCode: 302,
  });
  // One JSON line per record; the exact record keeps the thrown message out of the log.
  assert.deepEqual(log.mock.calls.map(call => call.arguments.map(line => JSON.parse(String(line)) as unknown)), [[{
    level: 'error', event: 'site.routing', errorCode: null,
    message: '[routing] a pre_content resolver failed for /notes — skipping it', error: 'TypeError',
  }]]);
});

test('named routes, active navigation and public paths share the Tovu routing registry', async () => {
  const deps = { postRepo: new InMemoryPostRepo({}) };
  const target = { kind: 'route' as const, route: 'catalog' };
  assert.equal(getNamedRoute({ name: 'catalog' }), null);
  assert.equal(await urlFor({ deps, target, ctx }), null);
  assert.equal(await isActive({ deps, target, currentPath: '/catalog', ctx }), false);
  registerNamedRoute({ name: 'catalog', path: '/catalog' });
  assert.equal(getNamedRoute({ name: 'catalog' }), '/catalog');
  assert.deepEqual(await urlFor({ deps, target, ctx }), { path: '/catalog', canonicalUrl: 'https://rt.example/catalog' });
  assert.equal(await isActive({ deps, target, currentPath: 'catalog/?page=2#top', ctx }), true);
  assert.equal(await isActive({ deps, target, currentPath: '/catalog/item', ctx }), false);
  registerNamedRoute({ name: 'catalog', path: '/library' });
  assert.deepEqual(await urlFor({ deps, target, ctx }), { path: '/library', canonicalUrl: 'https://rt.example/library' });
  assert.equal(postPublicPath({ slug: '/' }), '/');
  assert.equal(postPublicPath({ slug: 'field-notes' }), '/field-notes');
  resetRoutingRegistrationsForTests({});
  assert.equal(getNamedRoute({ name: 'catalog' }), null);
  assert.equal(getNamedRoute({ name: 'home' }), '/');
  assert.equal(getNamedRoute({ name: 'search' }), '/search');
});

test('forward resolution normalizes paths and owner teardown revokes both phases without removing other owners', async () => {
  const owner = {};
  const calls: string[] = [];
  const pre = registerResolvePhase({ phase: 'pre_content', resolver: async (path, context) => {
    assert.deepEqual(context, ctx);
    calls.push(`pre:${path}`);
    return path === '/old' ? { kind: 'redirect', location: '/new', statusCode: 301 } : null;
  } }, { owner });
  registerResolvePhase({ phase: 'post_content', resolver: async (path, context) => {
    assert.deepEqual(context, ctx);
    calls.push(`post:${path}`);
    return { kind: 'resolved', path: '/archive' };
  } }, { owner });
  assert.deepEqual(await resolve({ input: { path: 'old/?q=1#top', ctx } }), {
    matched: true, phase: 'pre_content', outcome: { kind: 'redirect', location: '/new', statusCode: 301 },
  });
  assert.deepEqual(calls, ['pre:/old']);
  assert.deepEqual(await resolve({ input: { path: '/missing/', ctx } }), {
    matched: true, phase: 'post_content', outcome: { kind: 'resolved', path: '/archive' },
  });
  assert.deepEqual(calls, ['pre:/old', 'pre:/missing', 'post:/missing']);
  const other = registerResolvePhase({ phase: 'post_content', resolver: async () => ({ kind: 'not_found' }) }, { owner: 'other' });
  unregisterResolvePhaseOwner({ owner });
  pre();
  assert.deepEqual(await resolve({ input: { path: '/old', ctx } }), {
    matched: true, phase: 'post_content', outcome: { kind: 'not_found' },
  });
  assert.deepEqual(calls, ['pre:/old', 'pre:/missing', 'post:/missing']);
  other();
  assert.deepEqual(await resolve({ input: { path: '/old', ctx } }), { matched: false });
});

for (const phase of ['pre_content', 'post_content'] as const) {
  test(`the ${phase} default failure policy preserves the error and stops later resolvers`, async () => {
    const failure = new Error('routing guard unavailable');
    const calls: string[] = [];
    const dispose = registerResolvePhase({ phase, resolver: async () => {
      calls.push('guard');
      throw failure;
    } });
    registerResolvePhase({ phase, resolver: async () => {
      calls.push('fallback');
      return { kind: 'redirect', location: '/safe', statusCode: 302 };
    } });
    await assert.rejects(resolve({ input: { path: '/private', ctx } }), error => error === failure);
    assert.deepEqual(calls, ['guard']);
    dispose();
    assert.deepEqual(await resolve({ input: { path: '/private', ctx } }), {
      matched: true, phase, outcome: { kind: 'redirect', location: '/safe', statusCode: 302 },
    });
    assert.deepEqual(calls, ['guard', 'fallback']);
  });
}
