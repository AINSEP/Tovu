import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import express, { type Response as ExpressResponse } from 'express';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import { answerSurface } from '../surface-answer.js';

for (const writableFinished of [false, true]) {
  test(`close during surface production aborts only an unfinished response: finished=${writableFinished}`, async () => {
    // EventEmitter preserves all listeners and their event names, including the caller's listener.
    const res = Object.assign(new EventEmitter(), { writableFinished });
    let callerCloses = 0;
    res.on('close', () => { callerCloses++; });
    let signal!: AbortSignal;
    const handled = await answerSurface({ res: res as unknown as ExpressResponse, produce: async input => {
      signal = input.signal;
      assert.equal(signal.aborted, false);
      assert.equal(res.listenerCount('close'), 2);
      res.emit('close');
      assert.equal(signal.aborted, !writableFinished);
      return undefined;
    } });
    assert.equal(handled, false);
    assert.equal(callerCloses, 1);
    assert.equal(res.listenerCount('close'), 1);
    res.emit('close');
    assert.equal(callerCloses, 2);
    assert.equal(signal.aborted, !writableFinished);
  });
}

test('surface production failures preserve the error and remove the close listener', async () => {
  const res = Object.assign(new EventEmitter(), { writableFinished: false });
  const failure = new Error('restore unavailable');
  let signal!: AbortSignal;
  await assert.rejects(answerSurface({ res: res as unknown as ExpressResponse, produce: async input => {
    signal = input.signal;
    throw failure;
  } }), error => error === failure);
  assert.equal(res.listenerCount('close'), 0);
  res.emit('close');
  assert.equal(signal.aborted, false);
});

test('a surface response without Content-Type streams its exact bytes and status', async () => {
  const app = express();
  app.get('/surface', async (_req, res, next) => {
    try {
      await answerSurface({ res, produce: async () => new Response(new TextEncoder().encode('restored card\n'), { status: 202 }) });
    } catch (error) { next(error); }
  });
  const response = await dispatchHttpRequest({ app, method: 'GET', url: '/surface' });
  assert.equal(response.status, 202);
  assert.equal(response.body, 'restored card\n');
  assert.equal(response.headers['content-type'], undefined);
});
