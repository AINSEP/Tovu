/**
 * @file The renderer's hand-rolled test harness must preserve state slots, apply functional updates,
 * replace and clean up effects, and fail loudly when a hook never settles. These tests pin the
 * harness's own contracts; renderer behavior is tested through real React roots elsewhere.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';

import { elements, hookHarness } from './source-test-harness.js';

test('elements walks function components and nested arrays while ignoring non-elements', () => {
  const Child = ({ label }: { label: string }) => React.createElement('button', { id: label }, label);
  const tree = React.createElement('section', { id: 'root' }, [
    React.createElement(Child, { key: 'child', label: 'save' }),
    null, false, 'text', [React.createElement('span', { key: 'nested', id: 'status' }, 'Ready')],
  ]);
  assert.deepEqual(elements({ node: tree }).map(element => [element.type, element.props.id]),
    [['section', 'root'], ['button', 'save'], ['span', 'status']]);
  assert.deepEqual(elements({ node: 17 }), []);
});

test('hookHarness.render refuses a hook that never settles', () => {
  const harness = hookHarness();
  let renders = 0;
  const useRunaway = () => {
    const [count, setCount] = harness.bindings.useState(0);
    renders++;
    setCount(count + 1);
    return count;
  };
  assert.throws(() => harness.render({ run: useRunaway }), /hook did not settle/);
  assert.equal(renders, 20, 'it gives up after a bounded number of renders');
});

test('hookHarness.render returns once a state update stops changing anything', () => {
  const harness = hookHarness();
  const useOnce = () => {
    const [value, setValue] = harness.bindings.useState(() => 'initial');
    setValue('settled');
    return value;
  };
  assert.equal(harness.render({ run: useOnce }), 'settled');
});

test('the source harness replaces an effect only when its dependencies change, and cleans it up', () => {
  const harness = hookHarness();
  const attached = new Set<string>();
  const events: string[] = [];
  let site = 'catalog';
  const run = () => {
    const id = site;
    harness.bindings.useEffect(() => {
      attached.add(id);
      events.push(`attach:${id}`);
      return () => { attached.delete(id); events.push(`detach:${id}`); };
    }, [id]);
    return id;
  };
  assert.equal(harness.render({ run }), 'catalog');
  assert.equal(harness.render({ run }), 'catalog');
  assert.deepEqual([...attached], ['catalog']);
  assert.deepEqual(events, ['attach:catalog']);
  site = 'orders';
  assert.equal(harness.render({ run }), 'orders');
  assert.deepEqual([...attached], ['orders']);
  harness.cleanup();
  assert.deepEqual([...attached], []);
  assert.deepEqual(events, ['attach:catalog', 'detach:catalog', 'attach:orders', 'detach:orders']);
});

test('hookHarness keeps independent state slots across callbacks and applies functional updates to the latest value', () => {
  const harness = hookHarness();
  let initializations = 0;
  const run = () => {
    const [count, setCount] = harness.bindings.useState(() => { initializations++; return 7; });
    const increment = harness.bindings.useCallback(() => setCount((previous: number) => previous + 2));
    const [label, setLabel] = harness.bindings.useState('catalog');
    return { count, label, increment, setLabel };
  };
  const first = harness.render({ run });
  assert.deepEqual([first.count, first.label], [7, 'catalog']);
  first.increment();
  first.increment();
  first.setLabel((previous: string) => `${previous}-edited`);
  const updated = harness.render({ run });
  assert.deepEqual([updated.count, updated.label], [11, 'catalog-edited']);
  assert.equal(initializations, 1, 'rerendering must not reset either state slot');
  // An older callback must still update the current state, rather than its captured render value.
  first.increment();
  const latest = harness.render({ run });
  assert.deepEqual([latest.count, latest.label], [13, 'catalog-edited']);
});

test('hookHarness reruns effects when dependency length changes and supports effects without cleanup', () => {
  const harness = hookHarness();
  const events: string[] = [];
  let dependencies: readonly unknown[] = ['catalog'];
  const run = () => {
    harness.bindings.useState('a slot with no effect');
    harness.bindings.useEffect(() => {
      const length = dependencies.length;
      events.push(`run:${length}`);
      if (length === 2) return () => { events.push('cleanup:2'); };
    }, dependencies);
    return 'rendered';
  };
  assert.equal(harness.render({ run }), 'rendered');
  dependencies = ['catalog', 'orders'];
  assert.equal(harness.render({ run }), 'rendered');
  dependencies = ['catalog', 'orders'];
  assert.equal(harness.render({ run }), 'rendered');
  assert.deepEqual(events, ['run:1', 'run:2'], 'equal dependency values do not rerun the effect');
  dependencies = ['catalog'];
  assert.equal(harness.render({ run }), 'rendered');
  assert.deepEqual(events, ['run:1', 'run:2', 'cleanup:2', 'run:1']);
  harness.cleanup();
  assert.deepEqual(events, ['run:1', 'run:2', 'cleanup:2', 'run:1'], 'a cleanup-free effect needs no teardown');
});
