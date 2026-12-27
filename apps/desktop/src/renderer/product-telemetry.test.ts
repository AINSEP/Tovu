import assert from 'node:assert/strict';
import test from 'node:test';
import { reportShellTelemetry, installShellErrorReporting } from './product-telemetry.js';
import { installDom } from './dom-hook-harness.js';
import { assertIncidentCopy, assertIncidentLog } from './shell-incident.test-support.js';
import type { ShellTelemetryPayload } from '../contracts/product-telemetry.js';

test('with no window and no injected bridge, reporting is a silent no-op (runs before any DOM is installed)', () => {
  assert.equal(typeof globalThis.window, 'undefined', 'precondition: this test must run before installDom');
  assert.doesNotThrow(() => reportShellTelemetry({ payload: { kind: 'action', id: 'open_admin' } }));
});

test('shell actions send only the explicit payload and a broken bridge cannot break the action', () => {
  const sent: unknown[] = [];
  reportShellTelemetry({ payload: { kind: 'action', id: 'open_admin' } }, { bridge: { report: ({ payload }, _options = {}) => { sent.push(payload); } } });
  assert.deepEqual(sent, [{ kind: 'action', id: 'open_admin' }]);
  assert.doesNotThrow(() => reportShellTelemetry({ payload: { kind: 'screen', id: 'projects' } }, { bridge: { report() { throw new Error('FAKE_IPC_ERROR'); } } }));
});

test('window errors and rejections reach the bridge as shell error payloads; teardown stops both', (t) => {
  // Caps, fallbacks and default handling are covered beside `installGlobalErrorReporting` in @jini-ai/observability.
  const log = t.mock.method(console, 'error', () => {});
  const target = new EventTarget(), sent: ShellTelemetryPayload[] = [];
  const dispose = installShellErrorReporting({ target }, { report: input => { sent.push(input.payload); } });
  const failure = new Error('fake failure'); failure.stack = 'Error: fake failure\nfake stack';
  const event = Object.assign(new Event('error', { cancelable: true }), { error: failure, message: 'fallback' });
  const reject = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason: 'fake rejection' });
  assert.equal(target.dispatchEvent(event), false);
  assert.equal(target.dispatchEvent(reject), false);
  const [windowError, rejection] = sent;
  assert.ok(windowError?.kind === 'error' && rejection?.kind === 'error');
  assert.equal(windowError.stack, '');
  assert.equal(rejection.stack, '');
  const errorId = assertIncidentCopy({ copy: windowError.message, message: 'The app encountered an unexpected error.' });
  const rejectionId = assertIncidentCopy({ copy: rejection.message, message: 'An app operation failed.' });
  assert.equal(assertIncidentLog({ args: log.mock.calls[0]?.arguments,
    message: '[tovu-desktop] [incident] Handle window error failed', cause: 'fake stack' }).id, errorId);
  assert.equal(assertIncidentLog({ args: log.mock.calls[1]?.arguments,
    message: '[tovu-desktop] [incident] Handle unhandled promise rejection failed', cause: 'fake rejection' }).id, rejectionId);
  dispose(); target.dispatchEvent(event);
  target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'after dispose' }));
  assert.equal(sent.length, 2);
  assert.equal(log.mock.callCount(), 2);
});

test('the default error reporter sends the shell payload through the actual preload lookup and detaches', (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const window = installDom();
  const previous = window.tovuTelemetry;
  const received: { payload: ShellTelemetryPayload }[] = [];
  window.tovuTelemetry = { report: (input) => received.push(input) };
  t.after(() => { window.tovuTelemetry = previous; });
  const dispose = installShellErrorReporting({ target: window });
  try {
    const failure = new Error('renderer load failed');
    failure.stack = 'pinned stack';
    const error = new window.ErrorEvent('error', { error: failure, message: 'fallback', cancelable: true });
    assert.equal(window.dispatchEvent(error), false, 'the browser must not log the private exception again');
    const id = assertIncidentLog({ args: log.mock.calls[0]?.arguments,
      message: '[tovu-desktop] [incident] Handle window error failed', cause: 'pinned stack' }).id;
    const meta = log.mock.calls[0]?.arguments[1] as Record<string, unknown>;
    assert.equal(Object.hasOwn(meta, 'appVersion'), false, 'the renderer does not know the app version');
    assert.equal(Object.hasOwn(meta, 'jiniVersion'), false, 'the renderer does not know the Jini version');
    assert.deepEqual(received, [{ payload: { kind: 'error',
      message: `The app encountered an unexpected error. (error ${id})`, stack: '' } }]);
  } finally {
    dispose();
  }
  window.dispatchEvent(new window.ErrorEvent('error', { message: 'after teardown' }));
  assert.equal(received.length, 1);
  assert.equal(log.mock.callCount(), 1);
});
