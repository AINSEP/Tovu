import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryPostRepo } from '#src/features/post/index';
import { buildPostRecord } from '#src/features/post/__tests__/post-record.fixture';
import { registerRedirectsPhaseHandlers } from '@jini-ai/cms/redirects/site/phase-handler';
import { entryPublicPath, getNamedRoute, getSlugChangeCapture, isActive, registerNamedRoute, registerResolvePhase, registerSlugChangeCapture,
  resetRoutingRegistrationsForTests, resolve, runPostContentPhase, runPreContentPhase, unregisterResolvePhaseOwner, urlFor } from '../adapter.js';
import { runPreContentPhase as runPublicPreContentPhase } from '../index.js';
import * as publicRouting from '../index.js';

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
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ['[routing] a pre_content resolver failed for /notes — skipping it', 'TypeError'],
  ]);
});

test('public routing resolves adapter registrations and content paths, and active links reflect registration replacements', async () => {
  const post = buildPostRecord({ id: 'public-path', workspaceId: ctx.workspaceId, slug: 'field-notes', status: 'published' });
  const deps = { postRepo: new InMemoryPostRepo({}, { initialRows: [post] }) };
  const target = { kind: 'route' as const, route: 'notes' };
  registerNamedRoute({ name: 'notes', path: '/field-notes' });
  assert.equal(getNamedRoute({ name: 'notes' }), '/field-notes');
  assert.deepEqual(await publicRouting.urlFor({ deps, target, ctx }), { path: '/field-notes', canonicalUrl: 'https://rt.example/field-notes' });
  assert.equal(publicRouting.postPublicPath({ slug: '/' }), '/');
  assert.equal(publicRouting.postPublicPath({ slug: 'field-notes' }), '/field-notes');
  assert.deepEqual(publicRouting.entryPublicPath({ post, ctx }), { path: '/field-notes', canonicalUrl: 'https://rt.example/field-notes' });
  assert.equal(await isActive({ deps, target, currentPath: '/field-notes/?page=2#top', ctx }), true);

  registerNamedRoute({ name: 'notes', path: '/new-notes' });
  assert.deepEqual(await publicRouting.urlFor({ deps, target, ctx }), { path: '/new-notes', canonicalUrl: 'https://rt.example/new-notes' });
  assert.equal(await isActive({ deps, target, currentPath: '/field-notes', ctx }), false);
  resetRoutingRegistrationsForTests({});
  assert.equal(getNamedRoute({ name: 'notes' }), null);
  assert.equal(await publicRouting.urlFor({ deps, target, ctx }), null);
  assert.equal(await isActive({ deps, target, currentPath: '/new-notes', ctx }), false);
});

test('owner teardown revokes both public routing phases while preserving another owner', async () => {
  const owner = {};
  const otherOwner = {};
  const seen: unknown[] = [];
  publicRouting.registerResolvePhase({ phase: 'pre_content', resolver: async (path, context) => {
    seen.push({ path, context });
    return { kind: 'redirect', location: '/before', statusCode: 301 };
  } }, { owner });
  publicRouting.registerResolvePhase({ phase: 'post_content', resolver: async () => ({ kind: 'redirect', location: '/after', statusCode: 302 }) }, { owner });
  publicRouting.registerResolvePhase({ phase: 'post_content', resolver: async () => ({ kind: 'resolved', path: '/kept' }) }, { owner: otherOwner });

  assert.deepEqual(await resolve({ input: { path: 'old/?q=1#top', ctx } }), {
    matched: true, phase: 'pre_content', outcome: { kind: 'redirect', location: '/before', statusCode: 301 },
  });
  assert.deepEqual(seen, [{ path: '/old', context: ctx }]);
  assert.deepEqual(await publicRouting.runPostContentPhase({ path: '/old', ctx }), { kind: 'redirect', location: '/after', statusCode: 302 });
  unregisterResolvePhaseOwner({ owner });
  assert.equal(await publicRouting.runPreContentPhase({ path: '/old', ctx }), null);
  assert.deepEqual(await publicRouting.runPostContentPhase({ path: '/old', ctx }), { kind: 'resolved', path: '/kept' });
  assert.deepEqual(await resolve({ input: { path: '/old', ctx } }), { matched: true, phase: 'post_content', outcome: { kind: 'resolved', path: '/kept' } });
  unregisterResolvePhaseOwner({ owner: otherOwner });
  assert.deepEqual(await resolve({ input: { path: '/old', ctx } }), { matched: false });
});

for (const phase of ['pre_content', 'post_content'] as const) {
  test(`the public ${phase} runner propagates a mandatory resolver failure before a later resolver can answer`, async () => {
    const failure = new Error('mandatory route policy unavailable');
    let laterCalls = 0;
    publicRouting.registerResolvePhase({ phase, resolver: async () => { throw failure; } });
    publicRouting.registerResolvePhase({ phase, resolver: async () => { laterCalls += 1; return { kind: 'resolved', path: '/unsafe' }; } });
    const run = phase === 'pre_content' ? publicRouting.runPreContentPhase : publicRouting.runPostContentPhase;
    await assert.rejects(run({ path: '/protected', ctx }), error => error === failure);
    assert.equal(laterCalls, 0);
  });
}
