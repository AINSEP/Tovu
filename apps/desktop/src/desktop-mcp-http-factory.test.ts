import test from 'node:test';
import assert from 'node:assert/strict';

// Its own file so the module under test loads once, after the mock, at its real path: a
// `?query` re-import would run the same code under a URL that coverage does not attribute.
const context = { beforeAddedRows: () => {}, projectsPath: '/unused/projects.json', revealPath: async () => {} };

test('a runtime factory rejection records redacted cause, preserves degraded boot, and still quits cleanly', async t => {
  const mcp = await import('@jini-ai/mcp');
  t.mock.module('@jini-ai/mcp', { namedExports: { ...mcp, createMcpHttpToolServerRuntime: () => { throw new Error('factory context password=MCP_BOOT_CANARY'); } } });
  const { createDesktopMcpHttpRuntime: create } = await import('./desktop-mcp-http.ts');
  const warnings: string[] = [];
  const runtime = create({ context, warn: ({ message }: { message: string }) => warnings.push(message) });
  const environment = await runtime.environment({});
  assert.equal(environment.TOVU_DESKTOP_MCP_URL, undefined);
  assert.match(environment.TOVU_DESKTOP_MCP_HANDOFF_TOKEN!, /^[a-f0-9]{64}$/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /^tovu-desktop: desktop tools host unavailable for this application release\. .*factory context/);
  assert.doesNotMatch(warnings[0]!, /MCP_BOOT_CANARY/);
  assert.equal(await runtime.close({}), undefined, 'quit with no runtime to close still resolves');
  assert.deepEqual(await runtime.environment({}), {}, 'a quit runtime hands out nothing');
});
