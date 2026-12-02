import assert from 'node:assert/strict';
import test from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { startTestServer } from '#src/server/__tests__/helpers/http-test-server';
import { createTovuSiteConsentRegistration } from '../site-consent-http.js';

test('bound consent ports preserve raw body limits, collector-relative paths and readiness', async t => {
  const app = express();
  const registration = createTovuSiteConsentRegistration({ app });
  registration.mountReadiness({ handle: ({ response, next }) => { response.locals.ready = true; next(); } });
  registration.mountGet({ path: '/consent/client.js', handle: ({ response }) => { response.json({ ready: response.locals.ready }); } });
  registration.mountReceiptPost({ path: '/consent', bodyLimit: '4b', handle: ({ request, response }) => {
    response.json({ body: request.body.toString('utf8'), ready: response.locals.ready });
  } });
  registration.mountCollector({ path: '/consent/p', bodyLimit: '16b', handle: ({ request, response }) => {
    response.json({ path: request.path, body: request.body.toString('utf8'), ready: response.locals.ready });
  } });
  app.use((error: { status?: number }, _req: Request, res: Response, _next: NextFunction) => { res.status(error.status ?? 500).end(); });
  const base = await startTestServer(app, t);
  assert.deepEqual(await (await fetch(`${base}/consent/client.js`)).json(), { ready: true });
  const small = await fetch(`${base}/consent`, { method: 'POST', body: '1234' });
  assert.deepEqual(await small.json(), { body: '1234', ready: true });
  assert.equal((await fetch(`${base}/consent`, { method: 'POST', body: '12345' })).status, 413);
  const collector = await fetch(`${base}/consent/p/metrics/collect`, { method: 'POST', body: '12345' });
  assert.deepEqual(await collector.json(), { path: '/metrics/collect', body: '12345', ready: true });
  assert.equal((await fetch(`${base}/consent/p/metrics/collect`, { method: 'POST', body: 'x'.repeat(17) })).status, 413);
});
