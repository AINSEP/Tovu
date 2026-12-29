import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

const lifecycle = await import('@jini-ai/agent-plugins/lifecycle');
let calls = 0;
mock.module('@jini-ai/agent-plugins/lifecycle', { namedExports: { ...lifecycle, createAutomaticAgentPluginUse: () => ({
  prepare: async () => { if (calls++ === 0) return ''; throw Object.assign(new Error('boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET'), { code: 'EIO' }); },
}) } });
const { createAutomaticPluginRuns } = await import('../../automatic-agent-plugins.js');
const { bindProcessIncidentReporter } = await import('#src/platform/observability/process-incident-reporter');
const { assertReporterDiagnostics, recordingComposedReporter } = await import('#src/server/__tests__/helpers/composed-reporter-probe');

test('tool guidance failure leaves the run usable and logs a redacted cause', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => undefined);
  const { reporter, records } = recordingComposedReporter();
  t.after(() => { bindProcessIncidentReporter({ reporter: undefined }); });
  bindProcessIncidentReporter({ reporter });
  const deps = { agentPluginLayout: { forWorkspace: () => ({ root: '/ws', packages: '/ws/packages' }) }, workspaceId: 'ws', siteTitleReady: Promise.resolve(), preferences: { mode: async () => 'auto' } };
  const runs = createAutomaticPluginRuns({ deps, surfaces: {}, askAgentPluginChoice: async () => { throw new Error('unexpected prompt'); } } as unknown as Parameters<typeof createAutomaticPluginRuns>[0]);
  const signal = new AbortController().signal;
  const context = { principal: { id: 'owner' }, conversationId: 'chat', state: { decision: null, excluded: [] }, query: 'question', pinned: [], signal,
    emitSurface: async () => {}, publish: async () => {} };
  await runs.start({ runId: 'run', context });
  const prepare = runs.prepareGuidance;
  const result = await prepare({ run: { id: 'run' }, tool: {}, signal } as unknown as Parameters<typeof prepare>[0]);
  assert.equal(result, '');
  assert.equal(warnings.mock.calls[0]?.arguments[0], '[agent-plugins] automatic tool guidance unavailable');
  // Why: Jini 0.7.43 logs the fixed sentence plus an error id; the failure (message and stack) goes to the incident record with the key redacted.
  assert.match(String(warnings.mock.calls[0]?.arguments[1]), /^Could not prepare plugin guidance\. The tool call can proceed\. \(error ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}\)$/);
  assert.doesNotMatch(JSON.stringify([warnings.mock.calls, records]), /SECRETSECRETSECRETSECRET/);
  assertReporterDiagnostics({ records, operation: 'Prepare plugin guidance', diagnostics: [/boom/] });
  runs.forget({ runId: 'run' });
});
