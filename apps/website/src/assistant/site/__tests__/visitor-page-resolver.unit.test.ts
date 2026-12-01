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

test('entity navigation and empty queries resolve only listed targets and pass the resolved path to the owner', async () => {
  const deps = { postRepo: new InMemoryPostRepo({}), workspaceId: 'ws', listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const pages = [
    { id: 'other', label: 'Other', path: '/other' },
    { id: 'contact', label: 'Contact', path: '/contact' },
  ];
  const checked: unknown[] = [];
  for (const type of ['post', 'page', 'entry']) {
    const target = await resolveVisitorPageTarget({ deps, input: { entity: { type, id: 'contact' }, page: 'other', query: {} } },
      { pages, assertPath: async args => { checked.push(args); } });
    assert.deepEqual(target, { id: 'contact', label: 'Contact', path: '/contact' });
  }
  assert.deepEqual(checked, [{ path: '/contact' }, { path: '/contact' }, { path: '/contact' }]);
  await assert.rejects(resolveVisitorPageTarget({ deps, input: { entity: { type: 'member', id: 'contact' } } }, { pages }),
    { name: 'Error', message: 'Unpublished entity type' });
  await assert.rejects(resolveVisitorPageTarget({ deps, input: { page: 'missing' } }, { pages }),
    { name: 'Error', message: 'Unpublished page' });
});

test('navigation refuses query and fragment paths even when the server lists the target', async () => {
  const deps = { postRepo: new InMemoryPostRepo({}), workspaceId: 'ws', listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const checked: unknown[] = [];
  for (const path of ['/contact?redirect=/admin', '/contact#private', '/%61dmin/settings']) {
    await assert.rejects(resolveVisitorPageTarget({ deps, input: { page: 'contact' } }, {
      pages: [{ id: 'contact', label: 'Contact', path }], assertPath: async args => { checked.push(args); },
    }), { name: 'Error', message: 'Reserved page' });
  }
  assert.deepEqual(checked, [], 'unsafe paths must be rejected before the owner path check');
});

test('the live path owner can veto a listed navigation target', async () => {
  const deps = { postRepo: new InMemoryPostRepo({}), workspaceId: 'ws', listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const failure = new Error('Public route removed');
  const checked: unknown[] = [];
  await assert.rejects(resolveVisitorPageTarget({ deps, input: { slug: 'contact' } }, {
    pages: [{ id: 'contact', label: 'Contact', path: '/contact' }],
    assertPath: async args => { checked.push(args); throw failure; },
  }), error => error === failure);
  assert.deepEqual(checked, [{ path: '/contact' }]);
});
