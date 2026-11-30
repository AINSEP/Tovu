import assert from 'node:assert/strict';
import test from 'node:test';
import { productAdminScreen, projectProductEvent } from '../product-events.js';

test('admin screen projection retains the root and removes private path, query and fragment data', () => {
  const cases = [
    ['/admin', '/admin'],
    ['/admin/', '/admin'],
    ['/admin?token=private', '/admin'],
    ['/admin#private', '/admin'],
    ['/admin/posts/private-slug?secret=value#private', '/admin/posts'],
    ['/admin/pages#private?secret=value', '/admin/pages'],
  ] as const;
  for (const [route, expected] of cases) assert.equal(productAdminScreen({ route }), expected, route);
});

test('admin screen projection refuses non-strings and paths outside the exact admin segment', () => {
  for (const route of [undefined, null, [], {}, 0, Number.NaN, Infinity, true, '', '  ',
    '/', '/administrator/posts', '/administer', '/Admin/posts', '/site/admin/posts', 'admin/posts']) {
    assert.equal(productAdminScreen({ route }), undefined, String(route));
  }
});

test('admin pageviews without an approved route are dropped instead of emitting a screen', () => {
  for (const properties of [undefined, {}, { route: null }, { route: 7 }, { route: '/private/site' }]) {
    assert.equal(projectProductEvent({ installationId: 'installation-7',
      event: { name: 'admin_pageview', userId: 'private-principal', properties } }), undefined);
  }
  assert.deepEqual(projectProductEvent({ installationId: 'installation-7', event: {
    name: 'admin_pageview', userId: 'private-principal', properties: { route: '/admin?secret=private', email: 'private@example.test' },
  } }), { name: 'admin_screen_viewed', userId: 'installation-7', properties: { screen: '/admin' } });
});

test('product events require an installation identity even when the event and route are approved', () => {
  for (const installationId of [null, '']) {
    for (const event of [
      { name: 'app_started', userId: 'private-principal', properties: { launchMode: 'fresh' } },
      { name: 'admin_pageview', userId: 'private-principal', properties: { route: '/admin/posts' } },
    ]) assert.equal(projectProductEvent({ event, installationId }), undefined);
  }
  assert.deepEqual(projectProductEvent({ installationId: 'installation-7', event: {
    name: 'app_started', userId: 'private-principal', properties: { launchMode: 'fresh' },
  } }), { name: 'app_started', userId: 'installation-7', properties: { launchMode: 'fresh' } });
});
