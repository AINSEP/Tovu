import assert from 'node:assert/strict';
import test from 'node:test';
import { lowerAssistantToolAccess } from '../assistant-tool-access-lowering.js';
import { ToolAccessLoweringError } from '@jini-ai/core/tool-access-change';

test('lowering uses the configured site daemon origin when no URL port is supplied', async t => {
  const previous = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = 'http://127.0.0.1:43127/s/site-lowering';
  t.after(() => { if (previous === undefined) delete process.env.JINI_AGENT_DAEMON_URL; else process.env.JINI_AGENT_DAEMON_URL = previous; });
  const requests: unknown[] = [];
  await lowerAssistantToolAccess({ serverIds: ['calendar'] }, {
    isReady: () => true, token: () => 'site-capability', send: async (url, init) => {
      requests.push([String(url), init?.method, init?.headers, init?.body]);
      return Response.json({ ok: true });
    },
  });
  assert.deepEqual(requests, [['http://127.0.0.1:43127/s/site-lowering/api/tool-access/lower', 'POST',
    { authorization: 'Bearer site-capability', 'content-type': 'application/json' }, '{"serverIds":["calendar"]}']]);
});

test('a successful HTTP status cannot certify lowering when its JSON response is malformed', async () => {
  let sends = 0;
  await assert.rejects(lowerAssistantToolAccess({ agentIds: ['claude'] }, {
    isReady: () => true, token: () => 'capability', daemonUrl: () => 'http://daemon',
    send: async () => { sends++; return new Response('not JSON'); },
  }), error => error instanceof ToolAccessLoweringError
    && error.code === 'TOOL_ACCESS_STOP_FAILED'
    && error.message === 'Tool access changed, but affected answers could not be confirmed stopped.');
  assert.equal(sends, 1, 'a failed cleanup acknowledgement is never retried');
});

test('tool lowering is cold-safe and sends the site capability without caller identity fields', async () => {
  let calls = 0;
  await lowerAssistantToolAccess({ agentIds: ['claude'] }, { isReady: () => false, send: async () => { calls++; throw new Error(); } });
  assert.equal(calls, 0);
  await lowerAssistantToolAccess({ serverIds: ['mail'] }, { isReady: () => true, token: () => 'test-capability', daemonUrl: () => 'http://daemon/s/site', send: async (url, options) => {
    calls++; assert.equal(url, 'http://daemon/s/site/api/tool-access/lower');
    assert.equal((options?.headers as Record<string,string>).authorization, 'Bearer test-capability');
    assert.deepEqual(JSON.parse(options?.body as string), { serverIds: ['mail'] });
    return Response.json({ ok: true });
  } });
  assert.equal(calls, 1);
});

test('failed cleanup or unreachable control remains a visible error without secret details', async () => {
  for (const send of [async () => Response.json({ ok: false }, { status: 503 }), async () => { throw new Error('sentinel-token'); }]) {
    await assert.rejects(lowerAssistantToolAccess({ agentIds: ['claude'] }, { isReady: () => true, token: () => 'secret', send }), error => error instanceof ToolAccessLoweringError && !error.message.includes('sentinel'));
  }
});

test('with no injected ports a cold site resolves its own readiness and never contacts a daemon', async () => {
  assert.equal(await lowerAssistantToolAccess({ agentIds: ['claude'] }), undefined);
});

test('an oversized change, a missing credential and a non-true ok answer are refused before or after the single send', async () => {
  const sent: string[] = [];
  const send = async (url: string | URL | Request) => { sent.push(String(url)); return Response.json({ ok: 'yes' }); };
  const isRefusal = (error: unknown) => error instanceof ToolAccessLoweringError;
  await assert.rejects(lowerAssistantToolAccess({ agentIds: ['a'.repeat(1100)] }, { isReady: () => true, token: () => 'tok-a', daemonUrl: () => 'http://d', send }), isRefusal);
  await assert.rejects(lowerAssistantToolAccess({ agentIds: ['claude'] }, { isReady: () => true, token: () => undefined, daemonUrl: () => 'http://d', send }), isRefusal);
  assert.deepEqual(sent, []);
  await assert.rejects(lowerAssistantToolAccess({ agentIds: ['claude'] }, { isReady: () => true, token: () => 'tok-a', daemonUrl: () => 'http://d', send }), isRefusal);
  assert.deepEqual(sent, ['http://d/api/tool-access/lower']);
});

test('without an injected sender or token the default fetch carries the environment daemon token to the site-chosen url', async () => {
  const { createServer } = await import('node:http');
  const seen: Array<{ url?: string; auth?: string; body: string }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, body }); res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const previous = process.env.TOVU_AGENT_DAEMON_TOKEN;
  process.env.TOVU_AGENT_DAEMON_TOKEN = 'tok-env';
  try {
    const { port } = server.address() as { port: number };
    await lowerAssistantToolAccess({ serverIds: ['mail'] }, { isReady: () => true, daemonUrl: () => `http://127.0.0.1:${port}` });
    assert.deepEqual(seen, [{ url: '/api/tool-access/lower', auth: 'Bearer tok-env', body: '{"serverIds":["mail"]}' }]);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_DAEMON_TOKEN; else process.env.TOVU_AGENT_DAEMON_TOKEN = previous;
    await new Promise(resolve => server.close(resolve));
  }
});

test('a failed lowering keeps the status and reason as the cause and logs it once, JSON reply or not', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const [reply, reason] of [
    [() => new Response('<html>bad gateway</html>', { status: 502 }), 'tool access lowering refused (502)'],
    [() => Response.json({ error: { code: 'BUSY', message: 'cleanup still running' } }, { status: 503 }), 'tool access lowering refused (503): BUSY: cleanup still running'],
  ] as const) {
    warn.mock.resetCalls();
    await assert.rejects(lowerAssistantToolAccess({ agentIds: ['claude'] }, { isReady: () => true, token: () => 'tok-a', daemonUrl: () => 'http://d', send: async () => reply() }),
      error => error instanceof ToolAccessLoweringError && error.cause instanceof Error && error.cause.message === reason);
    assert.equal(warn.mock.callCount(), 1);
    assert.ok(String(warn.mock.calls[0]!.arguments[1]).startsWith(reason), "the warning retains the original access refusal reason");
  }
});

test('an unreadable refusal preserves the upstream status and body read failure', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const bodyFailure = new Error('connection closed during the response');
  const body = new ReadableStream({
    start(controller) { controller.error(bodyFailure); },
  });

  await assert.rejects(lowerAssistantToolAccess({ agentIds: ['claude'] }, {
    isReady: () => true, token: () => 'test-capability', daemonUrl: () => 'http://daemon',
    send: async () => new Response(body, { status: 503 }),
  }), error => error instanceof ToolAccessLoweringError
    && error.cause instanceof Error
    && error.cause.message.includes('503')
    && error.cause.cause === bodyFailure);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]!.arguments[1]), /503.*connection closed during the response/s);
});

test('a failed lowering redacts the exact site capability from the stream failure', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const token = 'sample-lowering-capability';
  await assert.rejects(lowerAssistantToolAccess({ agentIds: ['claude'] }, {
    isReady: () => true, token: () => token, daemonUrl: () => 'http://daemon',
    send: async () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error(`response reset for ${token}`)); },
    }), { status: 503 }),
  }), error => {
    assert.ok(error instanceof ToolAccessLoweringError && error.cause instanceof Error, "the access error keeps its original cause");
    assert.match(error.cause.message, /503.*response reset/);
    assert.doesNotMatch(error.cause.message, /sample-lowering-capability/);
    return true;
  });
  const line = warn.mock.calls.at(0)?.arguments.join(' ') ?? '';
  assert.match(line, /503.*response reset/);
  assert.doesNotMatch(line, /sample-lowering-capability/);
});
