import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

for (const apply of [false, true]) {
  test(`sites mover CLI forwards selected sites and labels each ${apply ? 'applied' : 'planned'} move`, (t) => {
    const result = runCli({ t, script: 'development/scripts/sites-move-home.ts',
      args: [...(apply ? ['--apply'] : []), '--site', 'alpha', '--site', 'beta'], preload: `
const { pathToFileURL } = await import('node:url');
const url = pathToFileURL(path.join(repo, 'apps/website/src/platform/site-dir/move-sites-home.ts')).href;
const mover = await import(url);
mock.module(url, { namedExports: { ...mover, async moveSitesHome(required, options) {
  assert.deepEqual(required, { repoRoot: repo });
  assert.equal(options.apply, ${apply}); assert.deepEqual(options.sites, ['alpha', 'beta']);
  options.onSkipped({ dir: '/fixture/stray' });
  return [{ from: '/old/alpha', to: '/new/alpha' }, { from: '/old/beta', to: '/new/beta' }];
} } });
` });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '/fixture/stray: skipped (not a site)\n' +
      `${apply ? 'Moved' : 'Would move'}: /old/alpha -> /new/alpha\n` +
      `${apply ? 'Moved' : 'Would move'}: /old/beta -> /new/beta\n` +
      (apply ? '' : 'Dry run only. Stop every site (including npm run dev) first; --apply refuses running sites and keeps database backups.\n'));
  });
}

test('sites mover CLI help never invokes the mover', (t) => {
  const result = runCli({ t, script: 'development/scripts/sites-move-home.ts', args: ['-h'], preload: `
const { pathToFileURL } = await import('node:url');
const url = pathToFileURL(path.join(repo, 'apps/website/src/platform/site-dir/move-sites-home.ts')).href;
const mover = await import(url);
mock.module(url, { namedExports: { ...mover, moveSitesHome() { assert.fail('help must not discover or move sites'); } } });
` });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: npm run sites:move-home/);
  assert.match(result.stdout, /Default: all sites, dry run only/);
  assert.doesNotMatch(result.stdout, /Would move:|Moved:/);
});
