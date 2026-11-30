import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RunHandlers } from '@jini-ai/chat/react';
import { createSiteAssistantTransport } from '../site-assistant-transport';
import type { VisitorChatDiagnostic } from '../site-assistant-diagnostics';

const frame = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;
const history = [{ id: 'visitor-message', role: 'user' as const, content: 'PRIVATE_PROMPT' }];

function responseFor({ init, mode }: { init?: RequestInit; mode: string }, _optional = {}): Response {
  const { threadId, runId } = JSON.parse(String(init?.body)) as { threadId: string; runId: string };
  const start = frame({ type: 'RUN_STARTED', threadId, runId });
  const text = frame({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'PRIVATE_ANSWER' });
  if (mode === 'refusal') return Response.json({ error: 'PRIVATE_ERROR', errorId: 'incident-42', token: 'PRIVATE_TOKEN' }, { status: 503 });
  if (mode === 'html') return new Response('<html>PRIVATE_PROXY_BODY</html>', { status: 502 });
  if (mode === 'malformed') return new Response(start + 'data: {PRIVATE_BAD_FRAME}\n\n');
  if (mode === 'server-error') return new Response(start + text + frame({ type: 'RUN_ERROR', message: 'PRIVATE_ERROR (error incident-43)', code: 'provider_error' }));
  if (mode === 'truncated') return new Response(start + text);
  if (mode === 'empty') return new Response(start + frame({ type: 'RUN_FINISHED', threadId, runId }));
  const reason = mode === 'tool-limit' ? 'max_tool_turns' : mode === 'unknown-reason' ? 'PRIVATE_FINISH_REASON' : 'stop';
  return new Response(start + text.repeat(100) + frame({ type: 'RUN_FINISHED', threadId, runId, result: { reason } }));
}

async function capture({ mode, onDiagnostic }: { mode: string; onDiagnostic?: (entry: VisitorChatDiagnostic) => void }, _optional = {}) {
  const reports: VisitorChatDiagnostic[] = [];
  const errors: Error[] = [];
  let calls = 0;
  let done!: () => void;
  const completed = new Promise<void>(resolve => { done = resolve; });
  const handlers: RunHandlers = { onEvent: () => {}, onError: error => { errors.push(error); }, onDone: () => done() };
  const transport = createSiteAssistantTransport({}, {
    fetch: async (_input, init) => {
      calls += 1;
      if (mode === 'network') throw new TypeError('Failed to fetch PRIVATE_NETWORK');
      return responseFor({ init, mode });
    },
    onDiagnostic: entry => { reports.push(entry); onDiagnostic?.(entry); },
  });
  await transport.startRun({ history, signal: new AbortController().signal }, handlers);
  await completed;
  return { reports, errors, calls };
}

describe('visitor failure evidence', () => {
  for (const [mode, outcome, failure, status, errorId] of [
    ['refusal', 'failed', 'http-refusal', 503, 'incident-42'],
    ['html', 'failed', 'http-refusal', 502, null],
    ['network', 'failed', 'network', null, null],
    ['malformed', 'failed', 'stream', 200, null],
    ['server-error', 'failed', 'server-error', 200, 'incident-43'],
    ['truncated', 'failed', 'missing-terminal', 200, null],
    ['empty', 'no-reply', null, 200, null],
  ] as const) {
    it(`captures ${mode} before completion without retaining private content or retrying`, async () => {
      const { reports, errors, calls } = await capture({ mode });
      assert.equal(reports.length, 1, 'evidence is available when onDone fires');
      assert.equal(calls, 1, 'a diagnostic never retries a provider turn');
      assert.equal(errors.length, 1);
      const report = reports[0]!;
      assert.equal(report.outcome, outcome);
      assert.equal(report.failure, failure);
      assert.equal(report.responseStatus, status);
      assert.equal(report.errorId, errorId);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|token|cookie|authorization/i);
      assert.match(report.runId, /^[\da-f-]{36}$/);
      assert.equal(report.requestRunIds[0], report.runId);
      if (mode === 'truncated') {
        assert.equal(report.replyCharacters, 'PRIVATE_ANSWER'.length);
        assert.deepEqual(report.recentEvents, ['RUN_STARTED', 'TEXT_MESSAGE_CONTENT']);
      }
    });
  }

  it('bounds frame evidence while keeping totals and terminal state', async () => {
    const { reports, errors } = await capture({ mode: 'success' });
    assert.deepEqual(errors, []);
    assert.equal(reports[0]!.outcome, 'succeeded');
    assert.equal(reports[0]!.finishReason, 'stop');
    assert.equal(reports[0]!.eventCount, 102);
    assert.equal(reports[0]!.replyCharacters, 100 * 'PRIVATE_ANSWER'.length);
    assert.equal(reports[0]!.recentEvents.length, 24);
    assert.equal(reports[0]!.recentEvents.at(-1), 'RUN_FINISHED');
    assert.doesNotMatch(JSON.stringify(reports), /PRIVATE_/);
  });

  it('a diagnostic consumer that throws cannot prevent chat completion', async () => {
    const { errors, calls } = await capture({ mode: 'success', onDiagnostic: () => { throw new Error('collector offline'); } });
    assert.deepEqual(errors, []);
    assert.equal(calls, 1);
  });

  for (const [mode, reason] of [['tool-limit', 'max_tool_turns'], ['unknown-reason', 'other']] as const) {
    it(`retains an allowlisted terminal reason for ${mode}`, async () => {
      const { reports, errors } = await capture({ mode });
      assert.deepEqual(errors, [], 'diagnostics do not change terminal/retry policy');
      assert.equal(reports[0]!.finishReason, reason);
      assert.doesNotMatch(JSON.stringify(reports), /PRIVATE_/);
    });
  }

  it('an explicit retry preserves the first failure evidence and stable admission IDs', async () => {
    const reports: VisitorChatDiagnostic[] = [];
    let calls = 0;
    const transport = createSiteAssistantTransport({}, {
      onDiagnostic: entry => { reports.push(entry); },
      fetch: async (_input, init) => responseFor({ init, mode: ++calls === 1 ? 'refusal' : 'success' }),
    });
    const send = () => new Promise<void>((resolve, reject) => {
      void transport.startRun({ history, signal: new AbortController().signal }, {
        onEvent: () => {}, onError: () => {}, onDone: () => resolve(),
      }).catch(reject);
    });
    await send();
    assert.equal(reports.length, 1, 'the original failure is captured before retry');
    const original = JSON.stringify(reports[0]);
    await send();
    assert.equal(calls, 2);
    assert.equal(reports.length, 2);
    assert.equal(JSON.stringify(reports[0]), original);
    assert.equal(reports[0]!.responseStatus, 503);
    assert.equal(reports[1]!.responseStatus, 200);
    assert.equal(reports[0]!.turnId, reports[1]!.turnId);
    assert.equal(reports[0]!.threadId, reports[1]!.threadId);
    assert.notEqual(reports[0]!.runId, reports[1]!.runId);
  });

  for (const outcome of ['timeout', 'stopped'] as const) {
    it(`captures ${outcome} once while a request is pending`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const reports: VisitorChatDiagnostic[] = [];
      let ready!: () => void;
      let done!: () => void;
      const requested = new Promise<void>(resolve => { ready = resolve; });
      const completed = new Promise<void>(resolve => { done = resolve; });
      const controller = new AbortController();
      const transport = createSiteAssistantTransport({}, {
        idleTimeoutMs: 100,
        onDiagnostic: entry => { reports.push(entry); },
        fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new DOMException('PRIVATE_ABORT', 'AbortError')), { once: true });
          ready();
        }),
      });
      await transport.startRun({ history, signal: controller.signal }, {
        onEvent: () => {}, onError: () => {}, onDone: () => done(),
      });
      await requested;
      if (outcome === 'timeout') t.mock.timers.tick(100);
      else controller.abort();
      await completed;
      assert.equal(reports.length, 1);
      assert.equal(reports[0]!.outcome, outcome);
      assert.equal(reports[0]!.responseStatus, null);
      assert.doesNotMatch(JSON.stringify(reports), /PRIVATE_/);
    });
  }
});
