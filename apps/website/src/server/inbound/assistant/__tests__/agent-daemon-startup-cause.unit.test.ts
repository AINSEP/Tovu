import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRecordedIncidentId, createRouteIncidentReporter } from '#src/server/__tests__/helpers/route-incident-reporter';
import { createInMemoryEventLog, createRunLifecycle } from '@jini-ai/daemon';
import { failRunBeforeStart } from '@jini-ai/daemon/session-coordination';
import { captureDaemonRun } from './helpers/daemon-source.js';

test('onStarted sends a reference for a pre-spawn rejection and keeps its cause in the incident', async () => {
  const incidents = createRouteIncidentReporter();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  await lifecycle.rehydrate({});
  await lifecycle.start({ contextRef: 'startup-cause' }, { runId: 'daemon-test-run' });
  const events: { kind: string; payload: unknown }[] = [];
  const attachmentFault = new Error('attachment store unavailable; password=private-value');
  await lifecycle.stream({ runId: 'daemon-test-run', onEvent: event => { events.push(event); } });
  await assert.rejects(captureDaemonRun({ prompt: 'Continue' }, {
    lifecycle, terminalFailure: true,
    bindings: {
      failRunBeforeStart,
      reporter: incidents.reporter,
      console: { error() {}, warn() {}, log() {} },
      runOwners: { record() {}, forget() {} }, runCredentials: { revoke() {} }, RUN_OWNER_RETENTION_MS: 0,
      attachmentStore: undefined,
      setTimeout: () => ({ unref() { return this; } }),
      resolveAttachmentRunFields: async () => { throw attachmentFault; },
    },
  }), /onStarted failed the run before executor dispatch/);
  const error = events.find(event => event.kind === 'error');
  assert.ok(error);
  const message = (error.payload as { message: string }).message;
  assert.equal(incidents.reports.length, 1);
  assert.strictEqual(incidents.reports[0]?.error, attachmentFault);
  const id = assertRecordedIncidentId({ report: incidents.reports[0] });
  assert.match(message, new RegExp(`Reference ${id}[.]`));
  assert.doesNotMatch(message, /attachment store unavailable/);
  assert.ok(!message.includes('private-value'));
  assert.ok(Buffer.byteLength(message) <= 2048);
});
