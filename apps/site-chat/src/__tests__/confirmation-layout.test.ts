import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const cases = [
  {
    stylesheet: '../widget.css',
    host: 'tovu-site-assistant',
    strip: 'tovu-site-assistant__proposal',
    label: 'tovu-site-assistant__proposal-label',
    button: 'tovu-site-assistant__proposal-go',
  },
  {
    stylesheet: '../vanilla-theme.css',
    host: 'jini-chat-vanilla',
    strip: 'jini-chat-vanilla__tool-confirmation',
    label: '',
    button: 'jini-chat-vanilla__button',
  },
];

for (const { stylesheet, host, strip, label, button } of cases) {
  test(`${stylesheet} gives long confirmation summaries their own wrapping row`, () => {
    const url = new URL(stylesheet, import.meta.url);
    const css = readFileSync(url, 'utf8');
    const dom = new JSDOM(`<style>${css}</style>
      <div class="${host}">
        <div class="${strip}" role="group" aria-label="Confirm action">
          <span class="${label}">Confirm ${'a'.repeat(300)}</span>
          <button class="${button}">Allow</button><button class="${button}">Cancel</button>
        </div>
      </div>`, { url: url.href });
    try {
      const group = dom.window.document.querySelector('[role="group"]')!;
      const text = group.querySelector('span')!;
      assert.equal(dom.window.getComputedStyle(group).flexWrap, 'wrap');
      assert.equal(dom.window.getComputedStyle(text).flexBasis, '100%');
      assert.equal(dom.window.getComputedStyle(text).overflowWrap, 'anywhere');
      for (const action of group.querySelectorAll('button')) {
        assert.equal(dom.window.getComputedStyle(action).flexShrink, '0');
      }
    } finally {
      dom.window.close();
    }
  });
}
