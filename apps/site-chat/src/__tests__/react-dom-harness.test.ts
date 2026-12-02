import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom } from './react-dom-harness';

test('restore preserves an existing navigator getter and its property flags', () => {
  // The harness bootstrap installs this property before the test runs.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
  const navigatorBefore = { userAgent: 'host navigator' };
  const readNavigator = () => navigatorBefore;
  const descriptor = { configurable: true, enumerable: false, get: readNavigator, set: undefined };
  Object.defineProperty(globalThis, 'navigator', descriptor);
  try {
    const installed = installDom();
    try {
      assert.equal(globalThis.navigator, installed.dom.window.navigator);
      assert.notEqual(globalThis.navigator, navigatorBefore);
    } finally {
      installed.restore();
    }
    assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'navigator'), descriptor);
    assert.equal(globalThis.navigator, navigatorBefore);
  } finally {
    Object.defineProperty(globalThis, 'navigator', original);
  }
});

test('restore removes an act-environment global that did not exist before installation', () => {
  const key = 'IS_REACT_ACT_ENVIRONMENT';
  const original = Object.getOwnPropertyDescriptor(globalThis, key)!;
  Reflect.deleteProperty(globalThis, key);
  try {
    assert.equal(Object.hasOwn(globalThis, key), false);
    const installed = installDom();
    try {
      assert.equal(Reflect.get(globalThis, key), true);
      assert.equal(Object.hasOwn(globalThis, key), true);
    } finally {
      installed.restore();
    }
    assert.equal(Object.hasOwn(globalThis, key), false);
  } finally {
    Object.defineProperty(globalThis, key, original);
  }
});

test('nested DOM installations restore the previous window and its document state', () => {
  const hostWindow = globalThis.window;
  const hostDocument = globalThis.document;
  const outer = installDom({ html: '<p id="message">Outer page</p>' }, { url: 'https://outer.test/docs' });
  try {
    assert.equal(globalThis.window, outer.dom.window);
    assert.equal(globalThis.document.URL, 'https://outer.test/docs');
    const inner = installDom({ html: '<p id="message">Inner page</p>' }, { url: 'https://inner.test/chat' });
    try {
      assert.equal(globalThis.window, inner.dom.window);
      assert.equal(globalThis.document, inner.dom.window.document);
      assert.equal(globalThis.document.URL, 'https://inner.test/chat');
      assert.equal(globalThis.document.getElementById('message')?.textContent, 'Inner page');
      assert.equal(outer.dom.window.document.getElementById('message')?.textContent, 'Outer page');
    } finally {
      inner.restore();
    }
    assert.equal(globalThis.window, outer.dom.window);
    assert.equal(globalThis.document, outer.dom.window.document);
    assert.equal(globalThis.document.getElementById('message')?.textContent, 'Outer page');
    assert.equal(globalThis.document.URL, 'https://outer.test/docs');
  } finally {
    outer.restore();
  }
  assert.equal(globalThis.window, hostWindow);
  assert.equal(globalThis.document, hostDocument);
});

test('detached global event methods deliver window events and remove only the requested listener', () => {
  const installed = installDom();
  try {
    const { window } = installed.dom;
    const add = globalThis.addEventListener;
    const remove = globalThis.removeEventListener;
    const delivered: string[] = [];
    const receivers: (EventTarget | null)[] = [];
    const first = (event: Event) => {
      delivered.push(`first:${event.type}`);
      receivers.push(event.currentTarget);
    };
    const second = (event: Event) => {
      delivered.push(`second:${event.type}`);
      receivers.push(event.currentTarget);
    };
    add('resize', first);
    add('resize', second);
    window.dispatchEvent(new window.Event('scroll'));
    assert.deepEqual(delivered, []);
    window.dispatchEvent(new window.Event('resize'));
    assert.deepEqual(delivered, ['first:resize', 'second:resize']);
    remove('resize', first);
    window.dispatchEvent(new window.Event('resize'));
    assert.deepEqual(delivered, ['first:resize', 'second:resize', 'second:resize']);
    remove('resize', second);
    window.dispatchEvent(new window.Event('resize'));
    assert.deepEqual(delivered, ['first:resize', 'second:resize', 'second:resize']);
    assert.equal(receivers.length, 3);
    assert.equal(receivers.every(receiver => receiver === window), true);
  } finally {
    installed.restore();
  }
});
