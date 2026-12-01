import assert from 'node:assert/strict';
import test from 'node:test';
import { forbidAdminImports } from '../../vite-public-guard';
import lazyConfig from '../../vite.lazy.config';

// Drive the actual loader hook used by the lazy build, rather than matching source strings.
test('lazy bundle uses the resolved-path admin import guard', () => {
  const plugins = lazyConfig.plugins as typeof forbidAdminImports[];
  const guard = plugins.find(plugin => plugin === forbidAdminImports);
  assert.ok(guard);
  const hook = guard.load;
  assert.equal(typeof hook, 'function');
  const load = hook as (id: string) => unknown;
  assert.throws(() => load('/repo/apps/admin/src/private.ts'), /must not ship admin internals/);
  assert.equal(load('/repo/apps/site-chat/src/loader-entry.ts'), null);
});

test('lazy library keeps the loader filename used by published site embeds', () => {
  const library = lazyConfig.build?.lib;
  assert.ok(library, 'the lazy build declares a library entry');
  assert.equal(library.name, 'TovuSiteChatLoader');
  assert.deepEqual(library.formats, ['iife']);
  assert.match(String(library.entry), /[/\\]src[/\\]loader-entry\.ts$/);
  const fileName = library.fileName;
  assert.equal(typeof fileName, 'function');
  assert.equal((fileName as (format: string, entryName: string) => string)('iife', 'loader-entry'), 'site-assistant-loader.js');
  assert.equal(lazyConfig.build?.emptyOutDir, false, 'building the loader preserves the main widget bundle');
  assert.equal(lazyConfig.build?.copyPublicDir, false);
});
