import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { invokeRouteDirectly } from './helpers/admin-route-failures.js';
import { expectJson, send } from './helpers/unrun-site-boot.js';
import { NO_INCIDENT_REPORTER, assertReporterDiagnostics, composedReporterProbe, recordingComposedReporter, secretBearingError } from './helpers/composed-reporter-probe.js';

test('direct invocation selects the last matching method handler and supplies the requested principal', async () => {
  const app = express();
  app.use((_req, _res, next) => next());
  app.get('/probe/:id', (_req, res) => res.json({ wrongMethod: true }));
  app.post('/other', (_req, res) => res.json({ wrongPath: true }));
  app.post('/probe/:id', (_req, _res, next) => next(), (req, res) => {
    assert.equal(res.set('x-test', 'one'), res);
    assert.equal(res.setHeader('x-test', 'two'), res);
    res.status(207).json({ principal: res.locals.principal.id, id: req.params.id });
  });
  assert.deepEqual(await invokeRouteDirectly({ app, method: 'POST', path: '/probe/42', req: { params: { id: 'explicit-id' } }, principalId: 'reviewer' }), {
    statusCode: 207, jsonBody: { principal: 'reviewer', id: 'explicit-id' },
  });
  await assert.rejects(invokeRouteDirectly({ app, method: 'DELETE', path: '/probe/42', req: {} }), {
    message: 'invokeRouteDirectly: no DELETE route registered for "/probe/42"',
  });
});

for (const body of [undefined, null, { title: 'changed' }]) {
  test(`site request helper frames ${JSON.stringify(body)} with the session cookie`, async t => {
    const requests: unknown[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      requests.push([url, init]);
      return new Response('{"saved":true}', { status: 202 });
    });
    const response = await send({ baseUrl: 'http://site.test', cookie: 'session=reader' }, 'PATCH', '/posts/p1', body);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { saved: true });
    assert.deepEqual(requests, [['http://site.test/posts/p1', body === undefined
      ? { method: 'PATCH', headers: { cookie: 'session=reader' } }
      : { method: 'PATCH', headers: { cookie: 'session=reader', 'content-type': 'application/json' }, body: JSON.stringify(body) }]]);
  });
}

test('JSON response helper handles empty bodies and reports mismatched statuses with response text', async () => {
  assert.equal(await expectJson(new Response(null, { status: 204 }), 204), undefined);
  assert.deepEqual(await expectJson(new Response('{"count":2}', { status: 200 }), 200), { count: 2 });
  await assert.rejects(expectJson(new Response('permission denied', { status: 403 }), 200), { message: 'expected HTTP 200, got 403: permission denied' });
});

test('typed refusal reporter fails if asked to record an incident', () => {
  assert.throws(() => NO_INCIDENT_REPORTER.record(), { name: 'AssertionError', code: 'ERR_ASSERTION', message: 'a typed refusal is not a server incident' });
});

test('composed reporter probe locates an incident without a reply ID and checks redaction', t => {
  const probe = composedReporterProbe({ t });
  const thrown = secretBearingError();
  const result = probe.reporter.record({ error: thrown, step: 'probe', operation: 'probe' });
  assert.match(result.errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  probe.assertOneIncident({ thrown });
});

test('reporter diagnostic assertion rejects a wrong step or diagnostic', () => {
  const records = [["incident", { meta: { errorId: 'ERR-AAAA-BBBB-CCCC-DDDD', step: 'save', diagnostic: 'storage offline' } }]];
  assertReporterDiagnostics({ records, operation: 'save', diagnostics: [/^storage offline$/] });
  assert.throws(() => assertReporterDiagnostics({ records, operation: 'load', diagnostics: [/^storage offline$/] }), { name: 'AssertionError', code: 'ERR_ASSERTION' });
  assert.throws(() => assertReporterDiagnostics({ records, operation: 'save', diagnostics: [/^other error$/] }), { name: 'AssertionError', code: 'ERR_ASSERTION' });
});

test('recording composed reporter retains a sanitized provider error and its host incident', () => {
  const { reporter, records, reports } = recordingComposedReporter();
  const thrown = secretBearingError();
  const { errorId } = reporter.record({ error: thrown, step: 'save', operation: 'save' });
  assert.equal(records.length, 1);
  assert.equal(reports.length, 1);
  assert.notEqual(reports[0]![0].error, thrown);
  assert.equal(reports[0]![0].error.cause, undefined);
  assert.equal('requestBody' in reports[0]![0].error, false);
  assert.match(JSON.stringify(records), new RegExp(errorId));
});
