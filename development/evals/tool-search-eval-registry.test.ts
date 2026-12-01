import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEvalToolRegistry, createEvalToolContributions, fakeEvalRouteDeps, MIN_EXPECTED_TOOL_COUNT } from './tool-search-eval-registry.js';
import type { DerivedToolContributor, ToolContributor } from '../../apps/website/src/assistant/tool-registrations.js';

test('eval contribution registries replace a domain within one catalog and isolate separate builds', () => {
  const first = createEvalToolContributions();
  const second = createEvalToolContributions();
  const original: ToolContributor = { domain: 'probe', risk: new Map(), build: () => [] };
  const replacement: ToolContributor = { domain: 'probe', risk: new Map([['probe', 'none']]), build: () => [] };
  const derived: DerivedToolContributor = { domain: 'probe', risk: new Map(), derive: () => [] };
  const replacementDerived: DerivedToolContributor = { ...derived, risk: new Map([['derived_probe', 'none']]) };
  first.contributors.register({ contribution: original });
  first.contributors.register({ contribution: replacement });
  first.derivedContributors.register({ contribution: derived });
  first.derivedContributors.register({ contribution: replacementDerived });
  assert.deepEqual(first.contributors.list({}), [replacement]);
  assert.deepEqual(first.derivedContributors.list({}), [replacementDerived]);
  assert.deepEqual(second.contributors.list({}), []);
  assert.deepEqual(second.derivedContributors.list({}), []);
});

test('eval dependencies pin identity and time and preserve transaction results and errors', async () => {
  const deps = fakeEvalRouteDeps();
  assert.equal(deps.workspaceId, 'ws-eval');
  assert.equal(new Date(deps.clock.nowMs()).toISOString(), '2026-08-05T00:00:00.000Z');
  assert.equal(deps.clock.nowIso(), '2026-08-05T00:00:00.000Z');
  assert.equal(deps.idGen.newId(), 'id-1');
  assert.deepEqual(await deps.authorize({ workspaceId: 'ws-eval', principalId: 'eval-principal', permission: 'admin.assistant.use' }),
    { allowed: true, reason: 'matched' });
  let calls = 0;
  assert.deepEqual(await deps.contentTypeRepo.transaction(async () => { calls++; return { key: 'eval-result' }; }), { key: 'eval-result' });
  const failure = new Error('fixture transaction failed');
  await assert.rejects(deps.contentTypeRepo.transaction(async () => { calls++; throw failure; }), error => error === failure);
  assert.equal(calls, 2);
});

test('eval registry installs contributed tools on every build without leaking registrations', () => {
  const first = buildEvalToolRegistry(fakeEvalRouteDeps());
  const second = buildEvalToolRegistry(fakeEvalRouteDeps(), undefined, { includeContentReadCollapse: false });
  assert.equal(MIN_EXPECTED_TOOL_COUNT, 100);
  const ids = first.list({}).map(tool => tool.id);
  assert.equal(ids.length >= 100, true);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['workspace_update', 'redirects_create', 'newsletter_cancel_campaign']) {
    assert.equal(ids.includes(id), true, `contributed tool ${id} must be discoverable`);
    assert.equal(second.list({}).some(tool => tool.id === id), true);
  }
});
