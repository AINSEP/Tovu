import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

test('eval registry refuses to score a catalog when installation contributes no domains', (t) => {
  const result = runCli({ t, script: 'development/evals/tool-search-eval-registry.ts', preload: `
const { pathToFileURL } = await import('node:url');
const manifestUrl = pathToFileURL(path.join(repo, 'apps/website/src/server/runtime/composition/tool-catalog-manifest.ts')).href;
mock.module(manifestUrl, { namedExports: { installFirstPartyToolContributors({ contributions }) {
  assert.deepEqual(contributions.contributors.list({}), []);
  assert.deepEqual(contributions.derivedContributors.list({}), []);
} } });
// Import the real helper after registering the faulty installer; the helper itself stays real.
const evalUrl = pathToFileURL(path.join(repo, 'development/evals/tool-search-eval-registry.ts')).href;
const { buildEvalToolRegistry, fakeEvalRouteDeps } = await import(evalUrl);
assert.throws(() => buildEvalToolRegistry(fakeEvalRouteDeps()), error => {
  assert.equal(error instanceof Error, true);
  assert.match(error.message, /tool-search eval registry only has \\d+ tools \\(expected >= 100\\)/);
  assert.match(error.message, /installFirstPartyToolContributors\\(\\) did not run/);
  assert.match(error.message, /refusing to run/);
  return true;
});
console.log('VERIFIED undersized catalog refused');
` });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERIFIED undersized catalog refused/);
});

for (const size of [99, 100, 101]) {
  test(`eval registry accepts exactly the floor and refuses floor-minus-one: size=${size}`, (t) => {
    const result = runCli({ t, script: 'development/evals/tool-search-eval-registry.ts', preload: `
const { pathToFileURL } = await import('node:url');
const builderUrl = pathToFileURL(path.join(repo, 'apps/website/src/assistant/tool-registrations.ts')).href;
const builders = await import(builderUrl);
const surfaces = { surfaceExchanges: { fixture: true } };
mock.module(builderUrl, { namedExports: { ...builders, buildAssistantToolRegistrations(deps, options) {
  assert.equal(deps.workspaceId, 'ws-eval'); assert.equal(options.surfaces, surfaces);
  assert.equal(options.options.includeContentReadCollapse, false);
  assert.equal(options.options.contributions.contributors.list({}).length > 0, true);
  return Array.from({ length: ${size} }, (_, index) => ({
    descriptor: { id: 'fixture_' + index, description: 'fixture', inputSchema: { type: 'object', properties: {} } },
    policy: { authorize: () => 'allow' }, handler: async () => ({})
  }));
} } });
const evalUrl = pathToFileURL(path.join(repo, 'development/evals/tool-search-eval-registry.ts')).href;
const { buildEvalToolRegistry, fakeEvalRouteDeps } = await import(evalUrl);
${size === 99 ? "assert.throws(() => buildEvalToolRegistry(fakeEvalRouteDeps(), surfaces, { includeContentReadCollapse: false }), { message: 'tool-search eval registry only has 99 tools (expected >= 100). This almost always means installFirstPartyToolContributors() did not run or a contributor threw before registering — check for an import error or an exception swallowed upstream. Scoring against an undersized catalog silently produces near-zero results; refusing to run.' });"
  : `const registry = buildEvalToolRegistry(fakeEvalRouteDeps(), surfaces, { includeContentReadCollapse: false });
assert.equal(registry.list({}).length, ${size});
assert.equal(registry.list({}).some(tool => tool.id === 'fixture_${size - 1}'), true);`}
console.log('VERIFIED floor size=${size}');
` });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `VERIFIED floor size=${size}\n`);
  });
}
