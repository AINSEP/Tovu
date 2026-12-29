import assert from 'node:assert/strict';
import test from 'node:test';
import {
  daemonConnection, daemonControlRequest, daemonEndpoint, daemonSiteRegistration, desktopControlRequest,
  localMcpConnection, siteIdleStopReply,
} from '../daemon-connection.js';

/**
 * @file Pins the grammar of the desktop's inherited-IPC daemon control channel. Both ends parse with
 * these schemas, so an unknown key or operation must be refused rather than ignored: a looser schema
 * would let one side send a field the other silently drops.
 */

const registration = { operation: 'register', siteId: 's1', env: {}, token: 't' };

test('a control request with an unknown operation is refused', () => {
  assert.equal(daemonControlRequest.safeParse({ operation: 'reboot' }).success, false);
});

test('a control request with an extra key is refused for every strict operation', () => {
  for (const request of [{ operation: 'ready' }, { operation: 'stopIfIdle' }, { operation: 'withdraw', siteId: 's1' },
    { operation: 'parking', pid: 1 }, { operation: 'unavailable', pid: 1 }, registration]) {
    assert.equal(daemonControlRequest.safeParse(request).success, true, `${request.operation} parses as sent`);
    assert.equal(daemonControlRequest.safeParse({ ...request, extra: true }).success, false, `${request.operation} refuses an extra key`);
  }
});

test('only a strict boolean idle reply can acknowledge a guarded shutdown', () => {
  assert.equal(siteIdleStopReply.safeParse({ idle: true }).success, true);
  assert.equal(siteIdleStopReply.safeParse({ idle: 'yes' }).success, false);
  assert.equal(siteIdleStopReply.safeParse({ idle: true, extra: 1 }).success, false);
});

test('a site registration refuses an unknown key, and a connection needs its token', () => {
  assert.equal(daemonSiteRegistration.safeParse({ siteId: 's1', env: {}, token: 't', extra: 1 }).success, false);
  assert.equal(daemonEndpoint.safeParse({ url: 'http://127.0.0.1:1/s/a', pid: 1 }).success, true);
  assert.equal(daemonConnection.safeParse({ url: 'http://127.0.0.1:1/s/a', pid: 1 }).success, false);
});

test('local access controls preserve the requested mode on the owning channel', () => {
  for (const operation of ['localAccess.apply', 'localAccess.set']) {
    for (const localAccess of ['open', 'locked']) {
      const request = { operation, localAccess };
      assert.deepEqual(desktopControlRequest.parse(request), request);
      assert.equal(daemonControlRequest.safeParse(request).success, false);
    }
    assert.equal(desktopControlRequest.safeParse({ operation }).success, false);
    assert.equal(desktopControlRequest.safeParse({ operation, localAccess: 'unknown' }).success, false);
  }
  const request = { operation: 'localAccess.connection' };
  assert.deepEqual(desktopControlRequest.parse(request), request);
  assert.equal(daemonControlRequest.safeParse(request).success, false);
  assert.equal(desktopControlRequest.safeParse({ ...request, localAccess: 'open' }).success, false);
});

test('a local connection reply needs a valid URL and a nonempty token', () => {
  const reply = { url: 'http://127.0.0.1:4321', token: 'fixture' };
  assert.deepEqual(localMcpConnection.parse(reply), reply);
  assert.equal(localMcpConnection.safeParse({ ...reply, url: 'invalid' }).success, false);
  assert.equal(localMcpConnection.safeParse({ ...reply, token: '' }).success, false);
  assert.equal(localMcpConnection.safeParse({ ...reply, extra: true }).success, false);
});

test('idle control preserves a zero quiet window and rejects invalid durations or counts', () => {
  const request = { operation: 'stopIfIdle', inspectOnly: true, rssQuietMs: 0 };
  assert.deepEqual(daemonControlRequest.parse(request), request);
  assert.equal(daemonControlRequest.safeParse({ ...request, inspectOnly: 'true' }).success, false);

  const reply = { idle: false, activeRuns: 0 };
  assert.deepEqual(siteIdleStopReply.parse(reply), reply);
  for (const invalid of [-1, 1.5, '1']) {
    assert.equal(daemonControlRequest.safeParse({ ...request, rssQuietMs: invalid }).success, false);
    assert.equal(siteIdleStopReply.safeParse({ ...reply, activeRuns: invalid }).success, false);
  }
});
