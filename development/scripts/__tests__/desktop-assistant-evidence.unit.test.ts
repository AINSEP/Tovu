import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ElectronApplication } from '@playwright/test';
import { acceptRuns, executionEvidence } from '../../e2e/desktop/_assistant-release-gate.js';

const noKey = { kind: 'error', payload: { message: 'No model key', error: { code: 'RELEASE_GATE_NO_MODEL_KEY' } } };
const startupError = { kind: 'error', payload: { message: 'Execution could not start', error: { code: 'STARTUP_FAILED', stage: 'CLI launch', cause: 'fixture launch refused' } } };

/** Run the actual serialized SSE reader against a finite authenticated-session response. */
async function readEvidence(frames: readonly unknown[]) {
  const state = globalThis as typeof globalThis & { __assistantGateSites?: unknown[] };
  const previous = state.__assistantGateSites;
  state.__assistantGateSites = [{ origin: 'http://127.0.0.1:1234', runId: 'run-1', session: {
    fetch: async () => new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')),
  } }];
  const app = { evaluate: async (fn: () => unknown) => fn() } as unknown as ElectronApplication;
  try { return await executionEvidence({ app }); }
  finally {
    if (previous === undefined) delete state.__assistantGateSites;
    else state.__assistantGateSites = previous;
  }
}

for (const ending of ['end frame', 'stream close'] as const) {
  test(`premature ${ending} reports the original startup error frame`, async () => {
    await assert.rejects(readEvidence([startupError, ...(ending === 'end frame' ? [{ kind: 'end', payload: {} }] : [])]), error => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(JSON.stringify(startupError)), error.message);
      assert.match(error.message, /Run ended before CLI scope evidence/);
      return true;
    });
  });
}

test('the expected refusal alone still cannot satisfy CLI evidence', async () => {
  await assert.rejects(readEvidence([noKey]), /Run ended before CLI scope evidence/);
});

test('a child, session and the expected refusal are all required', async () => {
  const [evidence] = await readEvidence([{ kind: 'status', payload: { type: 'status', childPid: 123, sessionId: 'gate:site:123' } }, noKey]);
  assert.equal(evidence?.childPid, 123);
  assert.equal(evidence?.sessionId, 'gate:site:123');
  assert.equal(evidence?.reason, 'No model key');
  await assert.rejects(readEvidence([{ kind: 'status', payload: { type: 'status', childPid: 123, sessionId: 'gate:site:123' } }, startupError]), /Run ended before CLI scope evidence/);
});

function streamFixture({ t, chunks, status = 200, bodyless = false }: {
  t: TestContext; chunks: readonly string[]; status?: number; bodyless?: boolean;
}, _optional = {}) {
  const state = globalThis as typeof globalThis & { __assistantGateSites?: unknown[] };
  const previous = state.__assistantGateSites;
  t.after(() => {
    if (previous === undefined) delete state.__assistantGateSites;
    else state.__assistantGateSites = previous;
  });
  const requests: { url: string; init: RequestInit }[] = [];
  state.__assistantGateSites = [{ origin: 'http://127.0.0.1:4321', runId: 'run /?#', session: {
    fetch: async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      const body = bodyless ? null : new ReadableStream<Uint8Array>({ start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      } });
      return new Response(body, { status });
    },
  } }];
  const app = { evaluate: async (fn: () => unknown) => fn() } as unknown as ElectronApplication;
  return { app, requests };
}

const statusFrame = { kind: 'status', payload: { type: 'status', childPid: 321, sessionId: 'gate:blue:321' } };
const completeStream = `data: ${JSON.stringify(statusFrame)}\n\ndata: ${JSON.stringify(noKey)}\n\n`;
const expectedEvidence = { childPid: 321, sessionId: 'gate:blue:321', reason: 'No model key', errorFrame: noKey };

test('SSE evidence authenticates an encoded run URL, handles fragmented frames and aborts after completion', async t => {
  const text = ': heartbeat\r\n\r\ndata: {}\r\n\r\n' + completeStream.replace(/\n/g, '\r\n');
  const f = streamFixture({ t, chunks: [text.slice(0, 9), text.slice(9, 43), text.slice(43)] });
  assert.deepEqual(await executionEvidence({ app: f.app }), [expectedEvidence]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0]!.url, 'http://127.0.0.1:4321/api/runs/run%20%2F%3F%23/events');
  assert.equal(f.requests[0]!.init.credentials, 'include');
  assert.equal(f.requests[0]!.init.signal!.aborted, true);
});

for (const invalid of [
  { kind: 'status', payload: { type: 'progress', childPid: 321, sessionId: 'gate:blue:321' } },
  { kind: 'status', payload: { type: 'status', childPid: '321', sessionId: 'gate:blue:321' } },
  { kind: 'status', payload: { type: 'status', sessionId: 'gate:blue:321' } },
  { kind: 'status', payload: { type: 'status', childPid: 321 } },
  { kind: 'status', payload: { type: 'status', childPid: 0, sessionId: 'gate:blue:321' } },
]) {
  test(`incomplete status cannot satisfy scope evidence: ${JSON.stringify(invalid.payload)}`, async () => {
    await assert.rejects(readEvidence([invalid, noKey]), { name: 'Error', message: /Run ended before CLI scope evidence:/ });
  });
}

test('later status can add the session needed for completion', async () => {
  assert.deepEqual(await readEvidence([
    { kind: 'status', payload: { type: 'status', childPid: 321 } }, noKey, statusFrame,
  ]), [expectedEvidence]);
});

test('an unrelated error without a release-gate code never completes scope evidence', async () => {
  await assert.rejects(readEvidence([statusFrame, { kind: 'error', payload: { message: 'No model key' } }]), {
    name: 'Error', message: /Run ended before CLI scope evidence:/,
  });
});

for (const response of [{ status: 503, bodyless: false }, { status: 200, bodyless: true }]) {
  test(`SSE evidence rejects HTTP ${response.status} with bodyless=${response.bodyless}`, async t => {
    const f = streamFixture({ t, chunks: [], ...response });
    await assert.rejects(executionEvidence({ app: f.app }), {
      name: 'Error', message: `Run events returned HTTP ${response.status}. Inspect the desktop trace.`,
    });
    assert.equal(f.requests[0]!.init.signal!.aborted, true);
  });
}

test('SSE evidence refuses malformed JSON and releases its request', async t => {
  const f = streamFixture({ t, chunks: ['data: {not-json}\n\n'] });
  await assert.rejects(executionEvidence({ app: f.app }), SyntaxError);
  assert.equal(f.requests[0]!.init.signal!.aborted, true);
});

test('SSE evidence accepts exactly 256 KiB', async t => {
  const padding = ': ' + 'x'.repeat(262_144 - new TextEncoder().encode(completeStream).length - 4) + '\n\n';
  const f = streamFixture({ t, chunks: [padding + completeStream] });
  assert.deepEqual(await executionEvidence({ app: f.app }), [expectedEvidence]);
});

test('SSE evidence refuses one byte over 256 KiB', async t => {
  const tooLarge = streamFixture({ t, chunks: ['x'.repeat(262_145)] });
  await assert.rejects(executionEvidence({ app: tooLarge.app }), {
    name: 'Error', message: 'Run evidence exceeded 256 KiB. Inspect the desktop trace.',
  });
  assert.equal(tooLarge.requests[0]!.init.signal!.aborted, true);
});

test('SSE evidence aborts a stalled request at 90 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = streamFixture({ t, chunks: [] });
  const state = globalThis as typeof globalThis & { __assistantGateSites: { session: { fetch: (url: string, init: RequestInit) => Promise<Response> } }[] };
  let requestSignal: AbortSignal | undefined;
  state.__assistantGateSites[0]!.session.fetch = async (_url, init) => {
    requestSignal = init.signal as AbortSignal;
    return new Promise((_resolve, reject) => requestSignal!.addEventListener('abort', () => reject(requestSignal!.reason), { once: true }));
  };
  const pending = executionEvidence({ app: f.app });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  t.mock.timers.tick(89_999);
  assert.equal(requestSignal!.aborted, false);
  t.mock.timers.tick(1);
  await rejected;
  assert.equal(requestSignal!.aborted, true);
});

// Regression: TCP can split the CR and LF of any SSE line delimiter.
test('SSE evidence accepts CRLF delimiters split across transport chunks', async t => {
  const text = completeStream.replace(/\n/g, '\r\n');
  const split = text.indexOf('\r\n\r\n') + 3;
  const f = streamFixture({ t, chunks: [text.slice(0, split), text.slice(split)] });
  assert.deepEqual(await executionEvidence({ app: f.app }), [expectedEvidence]);
});

function admissionFixture({ t }: { t: TestContext }, {
  chatStatus = 201, chatBody = { conversation: { id: 'chat-blue' } } as object,
  readyStatus = 204, runStatus = 201, runBody = { run: { id: 'run-blue' } } as object,
} = {}) {
  const state = globalThis as typeof globalThis & { __assistantGateSites?: unknown[] };
  const previous = state.__assistantGateSites;
  t.after(() => {
    if (previous === undefined) delete state.__assistantGateSites; else state.__assistantGateSites = previous;
  });
  t.mock.method(globalThis.crypto, 'randomUUID', () => '12345678-1234-4234-8234-123456789abc');
  t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    assert.equal(milliseconds, 90_000); return new AbortController().signal;
  });
  const calls: { url: string; init: RequestInit }[] = [];
  const site = { origin: 'http://127.0.0.1:4567', runId: undefined as string | undefined, session: {
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      assert.equal(init.method, 'POST');
      assert.equal(init.credentials, 'include');
      assert.equal(init.signal?.aborted, false);
      switch (url) {
        case 'http://127.0.0.1:4567/api/frontend-sessions/activate': return new Response(null, { status: readyStatus });
        case 'http://127.0.0.1:4567/api/assistant/chats':
          assert.deepEqual(init.headers, { 'content-type': 'application/json' });
          assert.deepEqual(JSON.parse(String(init.body)), { firstMessage: 'Release scope check.' });
          return Response.json(chatBody, { status: chatStatus });
        case 'http://127.0.0.1:4567/api/runs':
          assert.deepEqual(init.headers, { 'content-type': 'application/json' });
          assert.deepEqual(JSON.parse(String(init.body)), { agentId: 'claude', contextRef: JSON.stringify({
            prompt: 'Release scope check.', conversationId: 'chat-blue', assistantMessageId: '12345678-1234-4234-8234-123456789abc',
          }) });
          return Response.json(runBody, { status: runStatus });
        default: assert.fail(`unexpected release-gate request ${url}`);
      }
    },
  } };
  state.__assistantGateSites = [site];
  const app = { evaluate: async (fn: () => unknown) => fn() } as unknown as ElectronApplication;
  return { app, calls, site };
}

test('run admission binds the durable chat before requesting a run and retains its accepted ID', async t => {
  const f = admissionFixture({ t });
  assert.deepEqual(await acceptRuns({ app: f.app, count: 1 }), [{
    origin: 'http://127.0.0.1:4567', ready: 204, status: 201, runId: 'run-blue',
  }]);
  assert.equal(f.site.runId, 'run-blue');
  assert.deepEqual(f.calls.map(call => call.url), [
    'http://127.0.0.1:4567/api/frontend-sessions/activate',
    'http://127.0.0.1:4567/api/assistant/chats', 'http://127.0.0.1:4567/api/runs',
  ]);
});

for (const options of [{ chatStatus: 400 }, { chatStatus: 201, chatBody: {} }, { chatStatus: 201, chatBody: { conversation: {} } }]) {
  test(`run admission refuses an unusable chat: ${JSON.stringify(options)}`, async t => {
    const f = admissionFixture({ t }, options);
    await assert.rejects(acceptRuns({ app: f.app, count: 1 }), {
      name: 'Error', message: `Chat creation returned HTTP ${options.chatStatus}. Inspect the desktop trace.`,
    });
    assert.equal(f.site.runId, undefined);
    assert.equal(f.calls.length, 2, 'no run may be requested without a durable chat');
  });
}

test('run admission refuses unsuccessful activation', async t => {
  const f = admissionFixture({ t }, { readyStatus: 300 });
  await assert.rejects(acceptRuns({ app: f.app, count: 1 }), /toBeLessThan/);
});

test('run admission refuses unsuccessful acceptance even if a run ID is returned', async t => {
  const f = admissionFixture({ t }, { runStatus: 202 });
  await assert.rejects(acceptRuns({ app: f.app, count: 1 }), /toBe\(expected\)/);
});

for (const runBody of [{}, { run: {} }]) {
  test(`run admission refuses HTTP 201 without a run ID: ${JSON.stringify(runBody)}`, async t => {
    const f = admissionFixture({ t }, { runBody });
    await assert.rejects(acceptRuns({ app: f.app, count: 1 }), /toBeTruthy/);
    assert.equal(f.site.runId, undefined);
  });
}

test('no retained sites produces an empty admission and evidence result', async t => {
  const state = globalThis as typeof globalThis & { __assistantGateSites?: unknown[] };
  const previous = state.__assistantGateSites;
  delete state.__assistantGateSites;
  t.after(() => { if (previous === undefined) delete state.__assistantGateSites; else state.__assistantGateSites = previous; });
  const app = { evaluate: async (fn: () => unknown) => fn() } as unknown as ElectronApplication;
  assert.deepEqual(await acceptRuns({ app, count: 0 }), []);
  assert.deepEqual(await executionEvidence({ app }), []);
});
