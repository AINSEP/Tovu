/**
 * @file The tab close ask as rendered: a native modal dialog named by its title, its three answers
 * and where focus starts, the ways out (Escape, the backdrop), the failure line, the busy state, and
 * nothing at all with no site to ask about.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createElement } from 'react';
import { act, dom, mount, site, type TestContext } from './component-harness.js';
import { closeHost } from '../app-render-harness.js';
import { TabCloseAsk } from './TabCloseAsk.js';

after(closeHost);

type Over = { project?: ReturnType<typeof site> | null; stopping?: boolean; error?: string | null };

function element(calls: string[], over: Over = {}) {
  return createElement(TabCloseAsk, {
    project: site({ id: 'a' }, { fields: { displayName: 'Shop' } }), stopping: false, error: null,
    onStop: () => { calls.push('stop'); }, onKeepRunning: () => { calls.push('keep'); }, onCancel: () => { calls.push('cancel'); },
    ...over,
  });
}

function render(t: TestContext, over: Over = {}) {
  const calls: string[] = [];
  const view = mount({ t, element: element(calls, over) });
  const ask = view.container.querySelector('dialog');
  const buttons = [...(ask?.querySelectorAll('button') ?? [])];
  return { view, calls, ask, buttons };
}

/** The browser's Escape: a cancelable `cancel` event on the dialog. */
function pressEscape(ask: HTMLDialogElement | null) {
  const event = new dom.window.Event('cancel', { cancelable: true });
  act(() => { ask?.dispatchEvent(event); });
  return event;
}

test('opens as a modal dialog named by its title, with focus on Keep running', (t) => {
  const { ask, buttons } = render(t);
  assert.ok(ask, 'a dialog element is drawn');
  assert.equal(ask.open, true, 'showModal was called');
  assert.equal(ask.getAttribute('role'), null, 'a native dialog needs no role to be one');
  const title = dom.window.document.getElementById(ask.getAttribute('aria-labelledby') ?? '');
  assert.equal(title?.tagName, 'H2');
  assert.equal(title?.textContent, 'Stop Shop too?');
  assert.equal(ask.getAttribute('aria-describedby'), null, 'with no body text there is nothing to describe it');
  assert.deepEqual(buttons.map((button) => button.textContent), ['Cancel', 'Keep running', 'Stop']);
  assert.equal(dom.window.document.activeElement, buttons[1]);
  assert.equal(ask.querySelector('[role="alert"]'), null);
});

test('each answer reports itself', (t) => {
  const { buttons, calls } = render(t);
  for (const button of buttons) act(() => { button.click(); });
  assert.deepEqual(calls, ['cancel', 'keep', 'stop']);
});

test('Escape (the dialog\'s cancel event) answers Cancel and leaves closing to the app', (t) => {
  const { ask, calls } = render(t);
  const event = pressEscape(ask);
  assert.deepEqual(calls, ['cancel']);
  assert.equal(event.defaultPrevented, true, 'the browser must not close it before the app decides');
});

test('a click on the backdrop answers Cancel; a click inside the dialog does not', (t) => {
  const { ask, calls } = render(t);
  act(() => { ask?.querySelector<HTMLElement>('h2')?.click(); });
  act(() => { ask?.querySelector<HTMLElement>('.tab-close__panel')?.click(); });
  assert.deepEqual(calls, []);
  act(() => { ask?.click(); });
  assert.deepEqual(calls, ['cancel']);
});

test('while stopping every answer is disabled, Stop says so, and Escape and the backdrop do nothing', (t) => {
  const { ask, buttons, calls } = render(t, { stopping: true });
  assert.deepEqual(buttons.map((button) => button.disabled), [true, true, true]);
  assert.equal(buttons[2]?.textContent, 'Stopping…');
  assert.equal(pressEscape(ask).defaultPrevented, true, 'it still stays open');
  act(() => { ask?.click(); });
  assert.deepEqual(calls, []);
});

test('if the browser closes it anyway mid-stop it comes back; with no stop in flight a native close is left alone', (t) => {
  const close = (ask: HTMLDialogElement | null) => { assert.ok(ask); ask.open = false; act(() => { ask.dispatchEvent(new dom.window.Event('close')); }); };
  const stopping = render(t, { stopping: true });
  close(stopping.ask);
  assert.equal(stopping.ask?.open, true, 'showModal ran again');
  const idle = render(t);
  close(idle.ask);
  assert.equal(idle.ask?.open, false);
});

test('a failed stop shows the reason', (t) => {
  const { ask } = render(t, { error: 'the site did not stop in time' });
  assert.equal(ask?.querySelector('[role="alert"]')?.textContent, 'the site did not stop in time');
});

test('with no site to ask about nothing is drawn, and a shown ask closes its dialog when it goes', (t) => {
  assert.equal(render(t, { project: null }).ask, null);
  const { view, ask, calls } = render(t);
  assert.equal(ask?.open, true);
  view.render({ next: element(calls, { project: null }) });
  assert.equal(view.container.querySelector('dialog'), null);
  assert.equal(ask?.open, false, 'close() ran on the way out');
});

test('closing an externally running dev site names its command as code in the dialog', (t) => {
  const { ask, buttons, calls } = render(t, { project: site({ id: 'external' }, { fields: {
    displayName: 'Outside shop', status: 'running', externalUrl: 'http://localhost:4100/admin/', externalLauncher: 'npm-run-dev',
  } }) });
  assert.equal(ask?.querySelector('h2')?.textContent, 'Stop Outside shop too?');
  const body = dom.window.document.getElementById(ask?.getAttribute('aria-describedby') ?? '');
  assert.equal(body?.querySelector('code')?.textContent, 'npm run dev');
  assert.equal(body?.textContent, 'This stops npm run dev, including the admin dev server.');
  const keep = buttons.find((button) => button.textContent === 'Keep running');
  assert.equal(dom.window.document.activeElement, keep);
  keep?.click();
  assert.deepEqual(calls, ['keep']);
});
