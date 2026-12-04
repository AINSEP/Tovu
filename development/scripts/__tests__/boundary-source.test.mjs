import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectBoundarySource } from '../boundary-source.mjs';

const scan = (text, policy = {}) => inspectBoundarySource({ file: 'apps/website/src/fixture.ts', text, policy }).map(finding => finding.rule);

test('Express inventory finds alias constructors, missing ownership and unobserved request callbacks', () => {
  assert.deepEqual(scan(`
    import express, { Router as createRouter } from 'express';
    const application = express();
    const uncovered = createRouter();
    application.get('/', async (req, res) => await serve(req, res));
  `).sort(), ['express-async', 'http-ownership', 'http-ownership']);
});

test('closing compositions require the expected parser and terminal placements', () => {
  const policy = { http: { app: { closing: ['respondToOversizedBody', 'createClosingResponder'], after: ['app.get'] } } };
  const setup = 'import express from "express"; const app = express();';
  const routes = `
    app.get('/first', asyncRoute({handler: async () => await work()}));
    app.get('/second', async (req, res, next) => { try { await work(); } catch (error) { next(error); } });
    mountJiniRoutes({ app, routes });
  `;
  const close = 'app.use(respondToOversizedBody); app.use(createClosingResponder({ reporter }));';
  assert.deepEqual(scan(setup + routes + close, policy), []);
  assert.deepEqual(scan(setup + close + routes, policy), ['http-order']);
  assert.deepEqual(scan(setup + routes, policy), ['http-order']);
});

test('an approved native import is exact and type-only imports do not occupy an adapter slot', () => {
  const policy = { native: ['node:http#createServer'] };
  assert.deepEqual(scan(`
    import { createServer as listen, request, type RequestListener } from 'node:http';
    import type { DatabaseSync } from 'node:sqlite';
    const db = require('node:sqlite');
    electron.net.fetch('/admin');
  `, policy).sort(), ['native-observability', 'native-observability', 'native-observability']);
});

test('a named async handler cannot bypass the Express 4 dispatcher', () => {
  const policy = { http: { app: { delegate: 'Parent application' } } };
  assert.deepEqual(scan(`
    import express from 'express';
    const app = express();
    async function handler() { await serve(); }
    const alias = handler;
    app.get('/broken', alias);
    app.get('/observed', asyncRoute({ handler: alias }));
  `, policy), ['express-async']);
});
