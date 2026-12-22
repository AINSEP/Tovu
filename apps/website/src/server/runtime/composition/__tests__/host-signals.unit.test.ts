import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CORE_HOST_SIGNAL_FALLBACK } from '@tovu/contracts/host-signals';
import { createContributionRegistry, type ToolContributor, type DerivedToolContributor } from '@jini-ai/core';
import type { AssistantSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import type { AssistantToolRegistryDeps } from '#src/assistant/tool-registrations';
import { portFake } from '#src/server/__tests__/helpers/port-fake';
import { resolveHostSignals } from '#src/features/agent-plugins/host-signals';
import { installFirstPartyToolContributors } from '../tool-catalog-manifest.js';

test('composition resolves process.env at call time when no env is injected', async t => {
  const before = process.env.FLY_APP_NAME;
  t.after(() => { if (before === undefined) delete process.env.FLY_APP_NAME; else process.env.FLY_APP_NAME = before; });
  delete process.env.FLY_APP_NAME;
  assert.equal(resolveHostSignals().hosted, false);
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const contributor = contributions.contributors.list({}).find(candidate => candidate.domain === 'plugins-install');
  assert.ok(contributor);
  let previews = 0;
  const [registration] = contributor.build(portFake<AssistantToolRegistryDeps>({
    workspaceId: 'ws-1', authorize: async () => ({ allowed: true, reason: 'matched' }),
    pluginInstaller: {
      preview: async () => { previews++; throw new Error('hosted installs must refuse before preview'); },
      install: async () => { throw new Error('hosted installs must refuse before installation'); },
    },
  }), portFake<AssistantSurfaceDeps>({}));
  assert.ok(registration);
  process.env.FLY_APP_NAME = 'hosted-site';
  assert.equal(resolveHostSignals().hosted, true);
  const result = await registration.handler({ executionId: 'e1', principal: { id: 'principal-1' }, run: { id: 'r1' },
    input: { source: { kind: 'folder', path: '/tmp/faq-blocks' } }, signal: new AbortController().signal,
  }, {}) as { reason: string };
  assert.equal(result.reason, 'PLUGIN_LOCAL_INSTALL_DISABLED');
  assert.equal(previews, 0);
});

test('an injected bundled root and environment determine current host signals without using the ambient environment', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'composition-host-signals-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packageRoot = path.join(root, 'coverage-host');
  mkdirSync(packageRoot);
  // Core declarations remain mandatory; the extra signal proves the supplied root was actually read.
  writeFileSync(path.join(packageRoot, 'plugin.json'), JSON.stringify({ extensions: { jini: {
    hostSignals: [...CORE_HOST_SIGNAL_FALLBACK.signals, { env: 'COVERAGE_HOST_APP', facts: {
      hosted: true, nativeToolsRestricted: true, trustProxyHops: 2,
    }, label: 'Coverage host' }], deploymentAdvice: 'Use this fixture host configuration.',
  } } }));
  const env = { TOVU_BUNDLED_AGENT_PLUGINS_DIR: root, COVERAGE_HOST_APP: 'private-app-name' };

  assert.deepEqual(resolveHostSignals({ env }), { hosted: true, nativeToolsRestricted: true, trustProxyHops: 2,
    labels: ['Coverage host'], deploymentAdvice: 'Use this fixture host configuration.' });
  assert.deepEqual(resolveHostSignals({ env: { TOVU_BUNDLED_AGENT_PLUGINS_DIR: root } }), {
    hosted: false, nativeToolsRestricted: false, trustProxyHops: undefined, labels: [],
    deploymentAdvice: 'Use this fixture host configuration.',
  });
});

test('a missing injected bundled root keeps hosted restrictions through the core fallback', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'composition-host-signals-missing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const signals = resolveHostSignals({ env: { TOVU_BUNDLED_AGENT_PLUGINS_DIR: path.join(root, 'absent'), FLY_APP_NAME: 'private-app-name' } });

  assert.equal(signals.hosted, true);
  assert.equal(signals.nativeToolsRestricted, true);
  assert.equal(signals.trustProxyHops, 1);
  assert.equal(JSON.stringify(signals).includes('private-app-name'), false);
});
