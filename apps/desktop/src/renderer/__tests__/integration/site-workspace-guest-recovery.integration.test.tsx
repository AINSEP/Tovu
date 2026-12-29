import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { act, closeHost, dom, openFirstSite, renderApp, site } from '../../app-render-harness.js';
import { GUEST_RECOVERY_CHANNELS } from '../../../contracts/guest-recovery.js';

after(closeHost);

test('webview recovery events support typed listener registration and removal', () => {
  const guest = document.createElement('webview') as HTMLWebViewElement;
  const received: unknown[] = [];
  const onStart = (event: Event & { readonly isMainFrame: boolean }): void => {
    received.push(event.isMainFrame);
  };
  const onMessage = (event: Event & { readonly channel: string; readonly args: readonly unknown[] }): void => {
    received.push([event.channel, ...event.args]);
  };
  const start = Object.assign(new dom.window.Event('did-start-navigation'), { isMainFrame: true });
  const message = Object.assign(new dom.window.Event('ipc-message'), {
    channel: GUEST_RECOVERY_CHANNELS.failure,
    args: ['report'],
  });

  guest.addEventListener('did-start-navigation', onStart);
  guest.addEventListener('ipc-message', onMessage);
  guest.dispatchEvent(start);
  guest.dispatchEvent(message);
  guest.removeEventListener('did-start-navigation', onStart);
  guest.removeEventListener('ipc-message', onMessage);
  guest.dispatchEvent(start);
  guest.dispatchEvent(message);

  assert.deepEqual(received, [true, [GUEST_RECOVERY_CHANNELS.failure, 'report']]);
});

test('an already loaded desktop guest shows the recorded reference and drops messages from a prior navigation', async t => {
  const project = site({ id: 'loaded' }, { fields: { status: 'running', port: 4100 } });
  const app = await renderApp(t, { listSites: async () => [project] });
  await openFirstSite(app);
  const guest = app.container.querySelector('webview')!;
  const keys: string[] = [];
  Object.assign(guest, { send: async (channel: string, key: string) => {
    assert.equal(channel, GUEST_RECOVERY_CHANNELS.scope);
    keys.push(key);
  } });
  const emit = async (type: string, detail: object = {}) => {
    await act(async () => { guest.dispatchEvent(Object.assign(new dom.window.Event(type), detail)); });
  };
  const errorId = 'ERR-0000-0000-0000-0001';
  const failure = { code: 'ADMIN_RENDER_FAILED', errorId };
  await emit('did-finish-load');
  assert.equal(keys.length, 1);
  await emit('ipc-message', { channel: GUEST_RECOVERY_CHANNELS.failure, args: [{ ...failure, navigation: keys[0] }] });
  assert.match(app.container.querySelector('[role="alert"]')?.textContent ?? '', new RegExp(errorId));
  assert.ok(app.byText({ text: 'Open in browser' }));
  assert.ok(app.byText({ text: 'Reload admin' }));

  await emit('did-start-navigation', { isMainFrame: true, isInPlace: false });
  await emit('did-finish-load');
  assert.equal(keys.length, 2);
  await emit('ipc-message', { channel: GUEST_RECOVERY_CHANNELS.failure, args: [{ ...failure, navigation: keys[0] }] });
  assert.doesNotMatch(app.text(), new RegExp(errorId));
  assert.ok(app.byText({ text: 'Open in browser' }));
});

test('a guest recovery scope failure logs the reason', async t => {
  const project = site({ id: 'loaded' }, { fields: { status: 'running', port: 4100 } });
  const app = await renderApp(t, { listSites: async () => [project] });
  await openFirstSite(app);
  const guest = app.container.querySelector('webview')!;
  const logs = t.mock.method(console, 'debug', () => {});
  Object.assign(guest, { send: async () => { throw new Error('Guest IPC disconnected'); } });

  await act(async () => { guest.dispatchEvent(new dom.window.Event('did-finish-load')); });

  assert.match(JSON.stringify(logs.mock.calls.map(call => call.arguments)), /Guest IPC disconnected/);
});
