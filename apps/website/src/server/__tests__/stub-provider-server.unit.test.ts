import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { startStubProviderServer, type StubProviderRequest } from './helpers/stub-provider-server.js';

test('provider stub preserves raw replies and numbers empty and JSON requests in arrival order', async t => {
  const calls: Array<{ count: number; body: Record<string, unknown>; request: StubProviderRequest }> = [];
  const baseUrl = await startStubProviderServer(t, (count, body, request) => {
    calls.push({ count, body, request });
    return { status: count === 1 ? 201 : 429, body: count === 1 ? 'data: first\n\n' : '{"error":"slow down"}' };
  });
  const first = await fetch(`${baseUrl}/models?stream=1`);
  assert.equal(first.status, 201);
  assert.equal(first.headers.get('content-type'), 'text/event-stream');
  assert.equal(await first.text(), 'data: first\n\n');
  const second = await fetch(`${baseUrl}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test': 'provider' }, body: '{"model":"small"}' });
  assert.equal(second.status, 429);
  assert.equal(await second.text(), '{"error":"slow down"}');
  assert.deepEqual(calls.map(({ count, body, request }) => ({ count, body, method: request.method, url: request.url })), [
    { count: 1, body: {}, method: 'GET', url: '/models?stream=1' },
    { count: 2, body: { model: 'small' }, method: 'POST', url: '/v1/messages' },
  ]);
  assert.equal(calls[1]!.request.headers['x-test'], 'provider');
});

test('provider assertion failures answer every request and retain only the first teardown failure', async t => {
  // Capture hooks so their intentional failure can be asserted without failing this test context.
  const hooks: Array<(context: TestContext) => unknown> = [];
  const after = t.mock.method(t, 'after', (hook: (context: TestContext) => unknown) => { hooks.push(hook); });
  const logging = t.mock.method(console, 'error', () => {});
  const firstError = new Error('first request failed');
  const secondError = new Error('second request failed');
  let count = 0;
  const results: PromiseSettledResult<unknown>[] = [];
  try {
    const baseUrl = await startStubProviderServer(t, () => { throw ++count === 1 ? firstError : secondError; });
    for (let i = 0; i < 2; i++) {
      const response = await fetch(baseUrl);
      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), { error: { message: 'stub provider respond() threw' } });
    }
    assert.equal(count, 2);
    assert.deepEqual(logging.mock.calls.map(call => call.arguments), [
      ['stub provider respond() threw:', firstError], ['stub provider respond() threw:', secondError],
    ]);
  } finally {
    after.mock.restore();
    // Run every captured hook, including resource cleanup, even if one rejects.
    for (const hook of hooks) results.push(...await Promise.allSettled([Promise.resolve().then(() => hook(t))]));
  }
  assert.equal(hooks.length, 2, 'one cleanup hook and one retained assertion failure');
  assert.deepEqual(results.filter(result => result.status === 'rejected'), [{ status: 'rejected', reason: firstError }]);
});
