import assert from 'node:assert/strict';
import test from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { startTestServer } from '#src/server/__tests__/helpers/http-test-server';
import { setRequestRenderTheme } from '@jini-ai/cms/public-http/middleware/render-theme-override';
import { applyRenderThemeOverride } from '#src/server/inbound/public-http/middleware/render-theme-override';
import { createTovuSiteConsentHost, createTovuSiteConsentRegistration } from '../site-consent-http.js';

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

// Regression (open-bugs b111, owner order #17): the theme preview switcher stamps the render-theme
// override on every visitor request. Consent read that flag as "loopback screenshot app" and hid the
// banner, the Cookie settings link and gated scripts site-wide.
test('a preview-switcher theme choice is not a consent preview; only the loopback render app is', async t => {
  const app = express();
  const host = createTovuSiteConsentHost({});
  app.get('/switcher', (request, response) => {
    setRequestRenderTheme({ response, themeId: 'studio-copy' });
    response.json({ preview: host.request({ request }).preview });
  });
  const loopback = express();
  applyRenderThemeOverride({ app: loopback, themeId: 'studio-copy' });
  loopback.get('/shot', (request, response) => { response.json({ preview: host.request({ request }).preview }); });
  app.use(loopback);
  const base = await startTestServer(app, t);
  assert.deepEqual(await (await fetch(`${base}/switcher`)).json(), { preview: false });
  assert.deepEqual(await (await fetch(`${base}/shot`)).json(), { preview: true });
});

// Regression: publishing pins the theme it exports, so its pages come from the same loopback app a
// screenshot uses. Counting that as a preview published every pinned-theme site without its banner.
test('a static export of a chosen theme is a published copy, not a consent preview', async t => {
  const host = createTovuSiteConsentHost({});
  const app = express();
  applyRenderThemeOverride({ app, themeId: 'studio-copy' });
  app.get('/page', (request, response) => {
    const { preview, exporting } = host.request({ request });
    response.json({ preview, exporting });
  });
  const base = await startTestServer(app, t);
  const exported = await fetch(`${base}/page`, { headers: { 'x-tovu-static-export': '1' } });
  assert.deepEqual(await exported.json(), { preview: false, exporting: true });
  assert.deepEqual(await (await fetch(`${base}/page`)).json(), { preview: true, exporting: false });
});
