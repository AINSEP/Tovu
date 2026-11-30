import assert from 'node:assert/strict';
import test from 'node:test';
import { trackedCoverageInventory } from '../coverage-report-inventory.js';

test('tracked census covers every T32 scope and asks discovery only for those roots', () => {
  const expected = [
    'apps/website/src/never.ts', 'apps/admin/src/never.tsx', 'apps/desktop/src/main/never.ts',
    'apps/desktop/bin/tovu.mjs', 'apps/site-chat/src/never.tsx', 'packages/contracts/src/never.ts',
    'packages/sdk/src/never.ts', 'development/scripts/never.mjs',
    'development/eslint-rules/never.ts', 'scripts/never.cjs',
    'content/agent-plugins/demo/main.mjs', 'content/agent-plugin-overlays/demo/main.mjs',
  ];
  const result = trackedCoverageInventory({ repo: '/checkout' }, {
    listTrackedFiles: ({ repo, roots }) => {
      assert.equal(repo, '/checkout');
      assert.deepEqual(roots, [
        'apps/website/src', 'apps/admin/src', 'apps/desktop/src', 'apps/desktop/bin',
        'apps/site-chat/src', 'packages/contracts/src', 'packages/sdk/src',
        'development/scripts', 'development/eslint-rules', 'scripts',
        'content/agent-plugins', 'content/agent-plugin-overlays',
      ]);
      return [...expected, expected[0]!, 'apps/website/src-copy/outside.ts', 'unrelated/outside.ts'];
    },
  });
  assert.deepEqual(result.files, [...expected].sort());
  assert.deepEqual(result.excluded, []);
});

test('census records exclusions by path without hiding runtime test-connection, barrels or generated source', () => {
  const kept = ['test-connection.ts', 'types.ts', 'index.ts', 'schema.generated.ts', 'generated/runtime.ts'];
  const omitted = [
    ['x.test.ts', 'test or fixture'], ['x.spec.cts', 'test or fixture'],
    ['__tests__/helper.ts', 'test or fixture'], ['__fixtures__/row.ts', 'test or fixture'],
    ['__mocks__/port.ts', 'test or fixture'], ['__measurements__/heap.ts', 'test or fixture'],
    ['fixtures/row.ts', 'test or fixture'], ['test-fixtures/row.ts', 'test or fixture'],
    ['testdata/row.ts', 'test or fixture'], ['e2e/row.ts', 'test or fixture'],
    ['x.test-helper.ts', 'test or fixture'], ['x.typecheck.ts', 'test or fixture'],
    ['x.fixture.ts', 'test or fixture'], ['x.d.mts', 'type declaration'],
    ['x.d.cts', 'type declaration'], ['x.d.ts', 'type declaration'],
    ['vendor/engine.js', 'vendor source'], ['node_modules/pkg/main.js', 'dependency or build output'],
    ['dist/main.js', 'dependency or build output'], ['build/main.js', 'dependency or build output'],
    ['coverage/summary.js', 'dependency or build output'],
    ['inventory.py', 'requires a non-LCOV runner'], ['inventory.sh', 'requires a non-LCOV runner'],
  ];
  const prefix = 'development/scripts/';
  const result = trackedCoverageInventory({ repo: '/checkout' }, {
    listTrackedFiles: () => [...kept, ...omitted.map(([file]) => file!), 'README.md', 'baseline.json'].map(file => prefix + file),
  });
  assert.deepEqual(result.files, kept.map(file => prefix + file).sort());
  assert.deepEqual(result.excluded, omitted.map(([file, reason]) => ({ file: prefix + file, reason }))
    .sort((a, b) => a.file.localeCompare(b.file)));
});

test('Git discovery failure propagates instead of falling back to a loaded-files denominator', () => {
  assert.throws(() => trackedCoverageInventory({ repo: '/checkout' }, {
    listTrackedFiles: () => { throw new Error('tracked source discovery unavailable'); },
  }), /tracked source discovery unavailable/);
});
