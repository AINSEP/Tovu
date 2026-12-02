import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveVisitorPageTarget } from '../visitor-page-tools.js';
import { anonymousMemberAccess } from './member-access.fixture.js';
import { InMemoryPostRepo, listPublishedPosts } from '#src/features/post/index';
import { buildPostRecord } from '#src/features/post/__tests__/post-record.fixture';

test('visitor navigation requires published public IDs and rejects encoded reserved paths and queries', async () => {
  const posts = [
    buildPostRecord({ id: 'public', workspaceId: 'ws', slug: 'about', status: 'published' }),
    buildPostRecord({ id: 'draft', workspaceId: 'ws', slug: 'draft', status: 'draft' }),
    buildPostRecord({ id: 'reserved', workspaceId: 'ws', slug: '%61dmin/settings', status: 'published' }),
  ];
  const deps = { postRepo: new InMemoryPostRepo({}, { initialRows: posts }), workspaceId: 'ws', listPublishedPosts, memberAccess: anonymousMemberAccess() };
  assert.equal((await resolveVisitorPageTarget({ deps, input: { page: 'public' } })).path, '/about');
  for (const input of [{ page: 'draft' }, { page: 'reserved' }, { page: '/admin' }, { page: 'public', query: { redirect: '/admin' } }, { page: 'public', entity: { type: 'user', id: 'public' } }]) {
    await assert.rejects(resolveVisitorPageTarget({ deps, input }));
  }
});

test('published entity aliases and an empty query resolve the same server-owned target', async () => {
  const deps = { postRepo: new InMemoryPostRepo({}), workspaceId: 'ws', listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const pages = [{ id: 'page-9', label: 'Contact us', path: '/contact' }];
  const checked: unknown[] = [];
  for (const type of ['post', 'page', 'entry']) {
    assert.deepEqual(await resolveVisitorPageTarget({ deps, input: { entity: { type, id: 'page-9' }, page: 'wrong-id', query: {} } }, {
      pages, assertPath: async args => { checked.push(args); },
    }), { id: 'page-9', label: 'Contact us', path: '/contact' });
  }
  assert.deepEqual(checked, [{ path: '/contact' }, { path: '/contact' }, { path: '/contact' }]);
});

for (const path of ['/contact?redirect=/admin', '/contact#private', '/%61dmin/settings']) {
  test(`a listed page with unsafe path ${path} is refused before the host path check`, async () => {
    const deps = { postRepo: new InMemoryPostRepo({}), workspaceId: 'ws', listPublishedPosts, memberAccess: anonymousMemberAccess() };
    const checked: unknown[] = [];
    await assert.rejects(resolveVisitorPageTarget({ deps, input: { page: 'p' } }, {
      pages: [{ id: 'p', label: 'Unsafe', path }], assertPath: async args => { checked.push(args); },
    }), { name: 'Error', message: 'Reserved page' });
    assert.deepEqual(checked, []);
  });
}

test('a host path veto propagates unchanged instead of returning the published target', async () => {
  const deps = { postRepo: new InMemoryPostRepo({}), workspaceId: 'ws', listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const failure = new Error('Page access revoked');
  const checked: unknown[] = [];
  await assert.rejects(resolveVisitorPageTarget({ deps, input: { page: 'p' } }, {
    pages: [{ id: 'p', label: 'Contact', path: '/contact' }], assertPath: async args => { checked.push(args); throw failure; },
  }), error => error === failure);
  assert.deepEqual(checked, [{ path: '/contact' }]);
});
