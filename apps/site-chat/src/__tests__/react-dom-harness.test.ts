import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom } from './react-dom-harness';

test('DOM teardown restores accessors and deletes globals absent before installation', () => {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const computedStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  const priorNavigator = { language: 'fixture-before-install' };
  const priorDescriptor = { configurable: true, enumerable: false, get: () => priorNavigator, set: undefined };
  Object.defineProperty(globalThis, 'navigator', priorDescriptor);
  delete (globalThis as Record<string, unknown>).getComputedStyle;
  let installed: ReturnType<typeof installDom> | undefined;
  try {
    installed = installDom({}, { url: 'https://fixture.test/' });
    assert.equal(globalThis.navigator, installed.dom.window.navigator);
    assert.equal(globalThis.document.URL, 'https://fixture.test/');
    assert.equal(typeof globalThis.getComputedStyle, 'function');
    installed.restore();
    installed = undefined;
    assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'navigator'), priorDescriptor);
    assert.equal(Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle'), undefined);
  } finally {
    installed?.restore();
    if (navigator) Object.defineProperty(globalThis, 'navigator', navigator);
    else delete (globalThis as Record<string, unknown>).navigator;
    if (computedStyle) Object.defineProperty(globalThis, 'getComputedStyle', computedStyle);
    else delete (globalThis as Record<string, unknown>).getComputedStyle;
  }
});

test('installed global event methods deliver and remove listeners on their own window', () => {
  const installed = installDom();
  const events: string[] = [];
  const listener = (event: Event) => { events.push(event.type); };
  try {
    globalThis.addEventListener('resize', listener);
    installed.dom.window.dispatchEvent(new installed.dom.window.Event('resize'));
    assert.deepEqual(events, ['resize']);
    globalThis.removeEventListener('resize', listener);
    installed.dom.window.dispatchEvent(new installed.dom.window.Event('resize'));
    assert.deepEqual(events, ['resize']);
  } finally { installed.restore(); }
});
