import test from 'node:test';
import assert from 'node:assert/strict';

type Factory = typeof import('@jini-ai/mcp').createMcpHttpToolServerRuntime;
type Runtime = ReturnType<Factory>;

// Keep this dependency-boundary fixture in its own file so the adapter loads at its
// canonical URL after the dependency replacement, without a query-string re-import.
test('the default Jini host receives desktop tools and forwards diagnostics and lifecycle arguments', async t => {
  const mcp = await import('@jini-ai/mcp');
  const factoryCalls: Parameters<Factory>[] = [];
  const capabilityCalls: Parameters<Runtime['capability']>[] = [];
  const closeCalls: Parameters<Runtime['close']>[] = [];
  const capability = { url: 'http://127.0.0.1:4199/mcp', token: 'b'.repeat(64) };
  t.mock.module('@jini-ai/mcp', { namedExports: { ...mcp,
    createMcpHttpToolServerRuntime: (...args: Parameters<Factory>): Runtime => {
      factoryCalls.push(args);
      return {
        capability: async (...input: Parameters<Runtime['capability']>) => {
          capabilityCalls.push(input);
          return capability;
        },
        subscribe: () => assert.fail('environment lookup must not subscribe a site'),
        close: async (...input: Parameters<Runtime['close']>) => { closeCalls.push(input); },
      };
    },
  } });
  const { createDesktopMcpHttpRuntime } = await import('./desktop-mcp-http.ts');
  const warnings: { message: string }[] = [];
  const context = { beforeAddedRows: () => {}, projectsPath: '/unused/projects.json', revealPath: async () => {} };
  const runtime = createDesktopMcpHttpRuntime({ context, warn: input => warnings.push(input) });
  t.after(() => runtime.close({}));
  const required = {};
  const optional = {};
  const environment = await runtime.environment(required, optional);
  assert.equal(factoryCalls.length, 1);
  const [registration, options] = factoryCalls[0]!;
  assert.equal(registration.name, 'tovu-desktop');
  assert.equal(registration.version, '1');
  assert.deepEqual(registration.tools.map(tool => tool.name), ['list_sites', 'add_site_pointer', 'reveal_site_folder']);
  assert.equal(await registration.resolveBaseUrl(), '');
  assert.equal(Object.hasOwn(options!, 'start'), false, 'Jini owns the default listener factory');
  assert.deepEqual(warnings, []);
  options!.warn!('MCP HTTP listener unavailable; retrying automatically');
  assert.deepEqual(warnings, [{ message: 'MCP HTTP listener unavailable; retrying automatically' }]);
  assert.match(environment.TOVU_DESKTOP_MCP_HANDOFF_TOKEN!, /^[a-f0-9]{64}$/);
  assert.deepEqual(environment, { TOVU_DESKTOP_MCP_HANDOFF_TOKEN: environment.TOVU_DESKTOP_MCP_HANDOFF_TOKEN,
    TOVU_DESKTOP_MCP_URL: capability.url, TOVU_DESKTOP_MCP_TOKEN: capability.token });
  assert.equal(capabilityCalls.length, 1);
  assert.equal(capabilityCalls[0]![0], required);
  assert.equal(capabilityCalls[0]![1], optional);
  await runtime.close(required, optional);
  assert.equal(closeCalls.length, 1);
  assert.equal(closeCalls[0]![0], required);
  assert.equal(closeCalls[0]![1], optional);
  assert.deepEqual(await runtime.environment({}), {});
});
