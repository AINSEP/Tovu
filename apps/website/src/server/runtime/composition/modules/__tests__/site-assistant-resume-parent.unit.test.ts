import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createVisitorAgUiResume } from '#src/assistant/site/visitor-ag-ui-resume';
import { startTestServer } from '#src/server/__tests__/helpers/http-test-server';
import { handleVisitorAgUiResume, type VisitorResumePorts, type VisitorSegment } from '../site-assistant-ag-ui-approval.js';
import { createVisitorAgUiSegmentWriter } from '../site-assistant-turn.js';

test('a claimed visitor resume carries its parent run through the route into RUN_STARTED', async t => {
  const owner = { workspaceId: 'ws-1', principalId: 'guest-1', tabId: 'tab-1' };
  const resume = createVisitorAgUiResume<VisitorSegment>({ nowMs: () => 1_000,
    scheduler: { schedule: () => () => {} }, confirm: async () => true, reportError: () => {} });
  resume.parkVisitorApproval({ owner, threadId: 'thread-1', runId: 'run-1', interruptId: 'a'.repeat(22),
    abandonAtMs: 61_000, held: { quotaKey: 'ip-1', cleanup: () => {}, attach: ({ segment }) => {
      segment.writer.text({ delta: 'Approved.' });
      segment.writer.finish({ outcome: { kind: 'ok', reason: 'stop' } });
      segment.res.end();
    } } });
  const ports: VisitorResumePorts = { enabled: async () => true, allowsOrigin: async () => true,
    limiter: { check: async () => ({ allowed: true }) }, resolveApprovalOwner: async () => owner, resume,
    openSegment: ({ res, threadId, runId, parentRunId }) => {
      const writer = createVisitorAgUiSegmentWriter({ res, deps: { idGen: { newId: () => 'message-1' } }, wireIds: { threadId, runId } }, { parentRunId });
      writer.start();
      return { res, writer, runId };
    } };
  const app = express();
  app.use(express.json());
  app.post('/chat', (req, res) => { void handleVisitorAgUiResume({ req, res, ports }); });
  const baseUrl = await startTestServer(app, t);
  const response = await fetch(`${baseUrl}/chat`, { method: 'POST', headers: {
    'content-type': 'application/json', origin: baseUrl, 'sec-fetch-site': 'same-origin',
  }, body: JSON.stringify({ threadId: 'thread-1', runId: 'run-2', parentRunId: 'run-1', messages: [],
    resume: [{ interruptId: 'a'.repeat(22), status: 'resolved', payload: 'allow' }] }) });
  assert.equal(response.status, 200);
  const events = (await response.text()).split('\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
  assert.deepEqual(events[0], { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-2', parentRunId: 'run-1' });
  assert.equal(events.at(-1)?.type, 'RUN_FINISHED');
});
