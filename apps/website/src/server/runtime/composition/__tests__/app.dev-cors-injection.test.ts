import '../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Express } from 'express';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createTracker } from '@jini-ai/observability/node';
import { startTestServer } from '#src/server/__tests__/helpers/http-test-server';
import { createApp, createRouteDeps } from '../app.js';

/**
 * @file The dev-CORS policy is a composition input, not a hard import of `createApp`'s public middleware:
 * a host (or a test) hands in its own policy and the real one stays the default.
 */

test('createApp installs the injected dev-CORS policy on its own express app, once, before routes', async () => {
  const seen: Express[] = [];
  const work: Promise<void>[] = [];
  const app = createApp(createRouteDeps(), { applyDevCors: (injected) => { seen.push(injected); }, onBootWork: ({ work: pending }) => { work.push(pending); } });
  await Promise.all(work);

  assert.equal(seen.length, 1);
  assert.equal(seen[0], app);
});

test('an early CORS response is traced without recording its URL or a share transfer', async t => {
  const requests: unknown[] = [];
  const deps = createRouteDeps();
  deps.tracker = createTracker({ observability: { ...createNoopObservabilityPort({}),
    trackRequest(input) { return { end: outcome => requests.push({ input, outcome }) }; },
  } });
  const work: Promise<void>[] = [];
  const app = createApp(deps, {
    applyDevCors: injected => { injected.options('/preflight', (_req, res) => { res.status(204).end(); }); },
    onBootWork: ({ work: pending }) => { work.push(pending); },
  });
  await Promise.all(work);
  const base = await startTestServer(app, t);
  assert.equal((await fetch(`${base}/preflight?key=sample-query`, { method: 'OPTIONS' })).status, 204);
  const share = await fetch(`${base}/_share/sample-share/sample-file`);
  await share.text();
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests), /"statusCode":204/);
  assert.doesNotMatch(JSON.stringify(requests), /sample-query|sample-share|sample-file/);
});
