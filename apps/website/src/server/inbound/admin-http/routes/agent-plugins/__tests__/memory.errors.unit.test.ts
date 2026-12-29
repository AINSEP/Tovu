import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { Express, Request, Response } from 'express';

const lifecycle = await import('#src/features/agent-plugins/lifecycle');
mock.module('#src/features/agent-plugins/lifecycle', { namedExports: { ...lifecycle, listInstalledPlugins: async () => [{ pluginId: 'example' }] } });
let writeFailure: Error = new Error('invalid note');
mock.module('#src/features/agent-plugins/memory', { namedExports: { pluginMemory: () => ({
  writeNote: async () => { throw writeFailure; }, list: async () => [],
}) } });
const { registerAgentPluginMemoryRoutes } = await import('#src/server/runtime/composition/modules/agent-plugin-memory-routes');

test('note validation is a refusal while filesystem errors report a redacted incident', async (t) => {
  const recorded = recordingComposedReporter();
  const routeErrors = { ...createRouteIncidentReporter().errors, reporter: recorded.reporter };
  const consoleError = t.mock.method(console, 'error', () => {});
  let put: ((req: Request, res: Response) => Promise<void>) | undefined;
  const app = { get() {}, put: (_path: string, handler: typeof put) => { put = handler; } } as unknown as Express;
  const deps = { workspaceId: 'ws', authorize: async () => ({ allowed: true }), agentPluginLayout: { forWorkspace: () => ({ root: '/tmp/plugins' }) } };
  registerAgentPluginMemoryRoutes({ errors: routeErrors, app, deps: deps as unknown as Parameters<typeof registerAgentPluginMemoryRoutes>[0]["deps"] });
  assert.ok(put, 'the note route is registered');
  const handler = put;
  const req = { params: { workspaceId: 'ws', pluginId: 'example' }, body: { entryPath: 'note.md', text: 'PRIVATE_NOTE_BODY' } } as unknown as Request;
  async function attempt(error: Error) {
    writeFailure = error;
    let status = 200; let body: unknown;
    // `statusCode` mirrors Express: the admin error policy reads the answer's status from it.
    const res = { locals: { principal: { id: 'owner' } }, statusCode: 200, status(code: number) { status = code; res.statusCode = code; return res; }, json(value: unknown) { body = value; return res; } };
    await handler(req, res as unknown as Response);
    return { status, body };
  }
  const refusal = await attempt(new Error('invalid note'));
  assert.equal(refusal.status, 422);
  assert.deepEqual(refusal.body, { error: 'note path, text or size is invalid', code: 'PLUGIN_MEMORY_INVALID' });
  assert.equal(recorded.records.length, 0);
  assert.equal(recorded.reports.length, 0);
  const failure = await attempt(Object.assign(new Error('boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET'), { code: 'EACCES' }));
  assert.equal(failure.status, 500);
  assert.ok(failure.body && typeof failure.body === 'object' && 'errorId' in failure.body && 'error' in failure.body);
  assert.match(String(failure.body.error), /The note could not be saved/);
  assert.equal(recorded.records.length, 1);
  assert.equal(recorded.reports.length, 1);
  const detail = (recorded.records[0]![1] as { meta: { errorId: string; step: string; diagnostic: string } }).meta;
  assert.equal(detail.step, 'agent-plugins:write-note');
  const { context } = recorded.reports[0]![1] as { context: { operation: string; attributes: { incidentId: string } } };
  assert.equal(context.operation, 'agent-plugins:write-note');
  assert.equal(context.attributes.incidentId, detail.errorId);
  assert.equal(detail.errorId, failure.body.errorId);
  assert.match(detail.diagnostic, /boom/);
  assert.match(detail.diagnostic, /memory\.errors\.unit\.test\.ts/);
  assert.doesNotMatch(JSON.stringify({ body: failure.body, logs: recorded.records, console: consoleError.mock.calls.map(call => call.arguments) }), /SECRETSECRETSECRETSECRET|PRIVATE_NOTE_BODY/);
});
