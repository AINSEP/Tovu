import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

const script = 'development/scripts/check-route-coverage-diff.ts';
const route = 'apps/website/src/server/inbound/public-http/routes/fixture.ts';

function routePorts({ changed, unit, integration }: { changed: string; unit?: number; integration?: number }, _options = {}) {
  return `
cp.execFileSync = (command, args, options) => {
  assert.equal(command, 'git'); assert.deepEqual(options, { cwd: repo, encoding: 'utf8' });
  if (args[0] === 'merge-base') { assert.deepEqual(args, ['merge-base', 'fixture-base', 'HEAD']); return 'fixture-merge\\n'; }
  assert.deepEqual(args, ['diff', '--name-only', '--diff-filter=ACMR', 'fixture-merge', 'HEAD', '--',
    'apps/website/src/server/routes/', 'apps/website/src/server/inbound/admin-http/routes/', 'apps/website/src/server/inbound/public-http/routes/']);
  return ${JSON.stringify(changed)};
};
const read = fs.readFileSync, exists = fs.existsSync;
const records = new Map([
  [path.join(repo, 'development/coverage/lcov.unit.info'), ${JSON.stringify(unit === undefined ? '' : `SF:${route}\nBRF:100\nBRH:${unit}\nend_of_record\n`)}],
  [path.join(repo, 'development/coverage/lcov.integration.info'), ${JSON.stringify(integration === undefined ? '' : `SF:${route}\nBRF:100\nBRH:${integration}\nend_of_record\n`)}]
]);
fs.existsSync = file => records.has(file) || exists(file);
fs.readFileSync = (file, ...args) => records.has(file) ? records.get(file) : read(file, ...args);
`;
}

test('route CLI exits successfully without loading artifacts when only non-measurable files changed', (t) => {
  const result = runCli({ t, script, preload: routePorts({ changed: '\nREADME.md\napps/website/src/server/routes/types.ts\n' }) },
    { env: { ROUTE_COVERAGE_DIFF_BASE: 'fixture-base' } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no measurable .* file changed vs fixture-base\. OK/);
});

for (const metrics of [
  { unit: 99, integration: 95, status: 0, detail: 'unit 99.00% branch, integration 95.00% branch' },
  { unit: 98, integration: 94, status: 1, detail: 'unit 98.00% branch, integration 94.00% branch' },
  { unit: undefined, integration: undefined, status: 1, detail: 'no coverage record on either tier (never loaded by any src/server test)' },
]) {
  test(`route CLI reports each tier and exits ${metrics.status} for ${metrics.detail}`, (t) => {
    const result = runCli({ t, script, preload: routePorts({ changed: `  ${route}  \n\nREADME.md\n`, ...metrics }) },
      { env: { ROUTE_COVERAGE_DIFF_BASE: 'fixture-base' } });
    assert.equal(result.error, undefined);
    assert.equal(result.status, metrics.status, result.stderr);
    assert.equal(result.stdout.includes(`${route}: ${metrics.detail}`), true);
    if (metrics.status === 1) {
      assert.match(result.stderr, /unit .* < 99%/);
      assert.match(result.stderr, /integration .* < 95%/);
    } else assert.match(result.stdout, /check:route-coverage-diff — OK/);
  });
}

test('route CLI explains an unavailable merge base instead of treating it as an empty diff', (t) => {
  const result = runCli({ t, script, preload: `
cp.execFileSync = (command, args) => {
  assert.equal(command, 'git'); assert.deepEqual(args, ['merge-base', 'fixture-base', 'HEAD']);
  throw new Error('fixture ref is missing');
};
` }, { env: { ROUTE_COVERAGE_DIFF_BASE: 'fixture-base' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not compute merge-base against 'fixture-base'.*fetch-depth: 0.*fixture ref is missing/);
  assert.equal(result.stdout, '');
});
