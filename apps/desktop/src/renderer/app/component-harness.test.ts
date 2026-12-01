import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createElement, useState, type ChangeEvent } from 'react';
import { dom, mount } from './component-harness.js';
import { closeHost } from '../app-render-harness.js';

after(closeHost);

test('the component harness types through React and scopes queries and rerenders to its own root', async t => {
  function Editor() {
    const [value, setValue] = useState('before');
    return createElement('div', {}, createElement('input', { 'aria-label': 'Draft', value,
      onChange: (event: ChangeEvent<HTMLInputElement>) => setValue(event.target.value) }),
    createElement('output', {}, value), createElement('button', { onClick: () => setValue('saved') }, ' Save '));
  }
  const view = mount({ t, element: createElement(Editor) });
  const input = view.byLabel({ label: 'Draft' });
  assert.ok(input instanceof dom.window.HTMLInputElement);
  assert.equal(view.byText({ text: 'missing' }), undefined);
  assert.equal(view.byText({ text: 'before' }, { selector: 'output' })?.textContent, 'before');
  await view.type({ input: input as HTMLInputElement, value: 'edited draft' });
  assert.equal(view.byText({ text: 'edited draft' }, { selector: 'output' })?.textContent, 'edited draft');
  await view.click({ el: view.byText({ text: 'Save' }) });
  assert.equal(view.byText({ text: 'saved' }, { selector: 'output' })?.textContent, 'saved');
  view.render({ next: createElement('p', {}, 'replacement') });
  assert.equal(view.text(), 'replacement');
  assert.deepEqual(view.all({ selector: 'input' }), []);
});

for (const missing of ['setter', 'descriptor'] as const) test(`the component harness fails explicitly for a missing input ${missing}`, async t => {
  const view = mount({ t, element: createElement('input', { 'aria-label': 'Draft', defaultValue: 'retained' }) });
  const input = view.byLabel({ label: 'Draft' }) as HTMLInputElement;
  const prototype = dom.window.HTMLInputElement.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, 'value');
  assert.ok(original);
  try {
    if (missing === 'setter') Object.defineProperty(prototype, 'value', { ...original, set: undefined });
    else Reflect.deleteProperty(prototype, 'value');
    await assert.rejects(view.type({ input, value: 'lost' }), {
      name: 'Error', message: 'test input value setter is missing from the DOM',
    });
  } finally { Object.defineProperty(prototype, 'value', original); }
  assert.equal(input.value, 'retained');
});
