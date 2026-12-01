import assert from 'node:assert/strict';
import test from 'node:test';

// Isolate dependency setup in its own process, then load the real adapter at its canonical URL.
test('capability subscription failure warns without exposing its cause and closes the host', { timeout: 2000 }, async t => {
  const mcp = await import('@jini-ai/mcp');
  let closes = 0;
  t.mock.module('@jini-ai/mcp', { namedExports: { ...mcp, createMcpHttpToolServerRuntime: () => ({
    capability: async () => ({ url: 'http://127.0.0.1:4100/mcp', token: 'a'.repeat(64) }),
    subscribe: () => { throw new Error('subscriber /Users/private password=SUBSCRIPTION_CANARY'); },
    close: async () => { closes++; },
  }) } });
  const { createDesktopMcpHttpRuntime } = await import('./desktop-mcp-http.ts');
  const warnings: string[] = [];
  const requests: string[] = [];
  let receivedWarning!: () => void;
  const reported = new Promise<void>(resolve => { receivedWarning = resolve; });
  const runtime = createDesktopMcpHttpRuntime({
    context: { beforeAddedRows: () => {}, projectsPath: '/unused/projects.json', revealPath: async () => {} },
    warn: ({ message }) => { warnings.push(message); receivedWarning(); },
  }, { fetch: async url => { requests.push(String(url)); return new Response(null, { status: 204 }); } });
  try {
    let exited!: () => void;
    runtime.connectSite({ adminUrl: 'http://127.0.0.1:4102/admin/', onExit: ({ listener }) => { exited = listener; } });
    await reported;
    assert.deepEqual(warnings, ['tovu-desktop: desktop capability recovery unavailable for this application release.']);
    assert.deepEqual(requests, []);
    exited();
  } finally { await runtime.close({}); }
  assert.equal(closes, 1);
  assert.deepEqual(await runtime.environment({}), {});
});
