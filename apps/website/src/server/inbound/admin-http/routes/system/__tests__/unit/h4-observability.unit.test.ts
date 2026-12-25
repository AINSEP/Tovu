import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { createCapturingResponse, extractRouteHandler } from '#src/server/__tests__/helpers/http-test-server';
import { portFake } from '#src/server/__tests__/helpers/port-fake';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { registerAdminObservabilityStatusRoute, type AdminObservabilityStatusDeps } from '#src/server/runtime/composition/http-app/mount-admin-system';
import { registerAdminBrowserTelemetryRoute } from '#src/server/runtime/composition/modules/system-telemetry';

const ROOT = '/api/admin/v1/workspaces/:workspaceId/system';

for (const failure of [new Error('private exporter failure'), 'opaque exporter failure']) {
  test(`observability self-test sanitizes ${typeof failure} failure and reports it to the tracker`, async () => {
    const incidents = createRouteIncidentReporter();
    const app = express();
    registerAdminObservabilityStatusRoute({ errors: incidents.errors, app, deps: portFake<AdminObservabilityStatusDeps>({
      workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'owner' }),
      runSelfTest: async () => { throw failure; },
      tracker: { error: () => assert.fail('the route binding reports through the reporter, not the deps tracker') },
    }) });
    const { res, capture } = createCapturingResponse();
    res.locals.principal = { id: 'owner' };
    await extractRouteHandler(app, 'post', `${ROOT}/observability/self-test`)({ params: { workspaceId: 'ws' } }, res);
    assertAdminResponse({ actual: capture, expected: { statusCode: 500, jsonBody: { error: 'internal error', code: 'INTERNAL_ERROR' } } }, { failure: {"message":"The system setting operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"system setting operation"} });
    const [recordedId] = assertIncidentDiagnostics({ incidents, step: 'routes/system/observability-status', diagnostics: [new RegExp(String(failure instanceof Error ? failure.message : failure))] });
    assert.equal(incidents.reports.length, 1);
    assert.equal((capture.jsonBody as { errorId: string }).errorId, recordedId);
  });
}

test('observability self-test without a bound sender is unavailable after authorization', async () => {
  const app = express();
  const permissions: string[] = [];
  registerAdminObservabilityStatusRoute({ errors: createRouteIncidentReporter().errors, app, deps: portFake<AdminObservabilityStatusDeps>({
    workspaceId: 'ws', authorize: async ({ permission }) => { permissions.push(permission); return { allowed: true, reason: 'owner' }; },
  }) });
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: 'owner' };
  await extractRouteHandler(app, 'post', `${ROOT}/observability/self-test`)({ params: { workspaceId: 'ws' } }, res);
  assert.deepEqual(capture, { statusCode: 503, jsonBody: { error: 'observability self-test is unavailable' } });
  assert.deepEqual(permissions, ['system.write']);
});

test('observability read can succeed while self-test permission is denied', async () => {
  const app = express();
  registerAdminObservabilityStatusRoute({ errors: createRouteIncidentReporter().errors, app, deps: portFake<AdminObservabilityStatusDeps>({
    workspaceId: 'ws', observability: createNoopObservabilityPort({}),
    authorize: async ({ permission }) => ({ allowed: permission === 'system.read', reason: 'read-only' }),
    runSelfTest: async () => assert.fail('a status read must never send a diagnostic'),
  }) });
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: 'reader' };
  await extractRouteHandler(app, 'get', `${ROOT}/observability-status`)({ params: { workspaceId: 'ws' } }, res);
  assert.deepEqual(capture, { statusCode: 200, jsonBody: { enabled: false, serviceName: null, canRunSelfTest: false } });
});

test('browser telemetry answers a fixed 500 if its limiter rejects, without forwarding', async t => {
  const routeErrors = createRouteIncidentReporter().errors;
  t.mock.method(console, 'error', () => {});
  const app = express();
  registerAdminBrowserTelemetryRoute({ errors: routeErrors, app, deps: {
    clock: { nowMs: () => 0, nowIso: () => '2026-10-28T00:00:00.000Z' },
    tracker: portFake<Tracker>({ capture: () => assert.fail('must not capture'), error: () => assert.fail('must not report') }),
  } }, { limiter: { check: async () => { throw new Error('private limiter failure'); } } });
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: 'owner' };
  res.locals.authCredentialKind = 'session';
  await extractRouteHandler(app, 'post', '/api/admin/v1/telemetry')({ headers: {}, body: { type: 'pageview', route: '/admin' } }, res);
  assertAdminResponse({ actual: capture, expected: { statusCode: 500, jsonBody: { error: 'internal error', code: 'INTERNAL_ERROR' } } }, { failure: {"message":"The system setting operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"system setting operation"} });
});
