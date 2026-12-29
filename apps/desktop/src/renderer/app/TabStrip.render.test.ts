/**
 * @file `TabStrip` rendered from its own module with the real `useTabStrip`: the permanent "All"
 * tab, one select/close pair per open site, and scroll arrows only while the strip overflows.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { createElement } from 'react';
import { act, dom, mount, site, type TestContext } from './component-harness.js';
import { closeHost } from '../app-render-harness.js';
import { TabStrip } from './TabStrip.js';
import type { SiteRecord } from '../../contracts/project.js';

after(closeHost);

function renderStrip(t: TestContext, { projects, activeTab, importSelected }: { projects: readonly SiteRecord[]; activeTab: string | null; importSelected?: boolean }) {
  const calls: string[] = [];
  const view = mount({ t, element: createElement(TabStrip, {
    projects, activeTab,
    importTab: importSelected === undefined ? undefined
      : { selected: importSelected, onSelect: () => { calls.push('import'); }, onClose: () => { calls.push('close-import'); } },
    onSelectSitesHome: () => { calls.push('home'); },
    onSelectTab: (id) => { calls.push(`select:${id}`); },
    onCloseTab: (id) => { calls.push(`close:${id}`); },
  }) });
  return { ...view, calls, tabs: () => view.all({ selector: '[role="tab"]' }) };
}

test('TabStrip: with no site selected the All tab is the selected one and the only tab stop', (t) => {
  const view = renderStrip(t, { projects: [site({ id: 'a' }), site({ id: 'b' })], activeTab: null });
  const [all, a, b] = view.tabs();
  assert.equal(all?.textContent, 'All');
  assert.ok(all?.classList.contains('tab--sites-home'));
  assert.ok(all?.classList.contains('is-active'));
  assert.deepEqual([all, a, b].map((tab) => tab?.getAttribute('aria-selected')), ['true', 'false', 'false']);
  assert.deepEqual([all, a, b].map((tab) => tab?.getAttribute('tabindex')), ['0', '-1', '-1']);
});

test('TabStrip: a selected site tab is marked, carries its status dot and full-name tooltip', (t) => {
  const name = 'A very long website name that will not fit';
  const view = renderStrip(t, { projects: [site({ id: 'a' }, { fields: { status: 'running', displayName: name } }), site({ id: 'b' })], activeTab: 'a' });
  const [all, a] = view.tabs();
  assert.equal(all?.getAttribute('aria-selected'), 'false');
  assert.equal(all?.classList.contains('is-active'), false);
  assert.equal(a?.getAttribute('aria-selected'), 'true');
  assert.ok(a?.parentElement?.classList.contains('is-active'));
  assert.ok(a?.querySelector('.tab__dot.is-running'));
  assert.equal(a?.querySelector('.tab__label')?.getAttribute('title'), name);
  assert.ok(view.byLabel({ label: `Close ${name}` }), 'each site tab has its own named close button');
});

test('TabStrip: All, a site tab and a close button each report their own action', async (t) => {
  const view = renderStrip(t, { projects: [site({ id: 'a' }), site({ id: 'b' })], activeTab: 'a' });
  await view.click({ el: view.tabs()[0] });
  await view.click({ el: view.tabs()[2] });
  await view.click({ el: view.byLabel({ label: 'Close Site a' }) });
  assert.deepEqual(view.calls, ['home', 'select:b', 'close:a']);
});

test('TabStrip: no arrows until the strip overflows, then each is disabled on its exhausted side', async (t) => {
  const view = renderStrip(t, { projects: [site({ id: 'a' }), site({ id: 'b' })], activeTab: null });
  assert.equal(view.all({ selector: '.tabstrip-arrow' }).length, 0);
  const strip = view.container.querySelector<HTMLElement>('[role="tablist"]')!;
  const scrolled: number[] = [];
  Object.defineProperties(strip, {
    scrollWidth: { value: 900, configurable: true }, clientWidth: { value: 300, configurable: true },
    scrollLeft: { value: 0, configurable: true, writable: true },
  });
  strip.scrollBy = ((options: ScrollToOptions) => { scrolled.push(options.left ?? 0); }) as typeof strip.scrollBy;
  await act(async () => { strip.dispatchEvent(new dom.window.Event('scroll')); });
  assert.equal(view.byLabel({ label: 'Scroll tabs left' })?.hasAttribute('disabled'), true, 'already at the left edge');
  assert.equal(view.byLabel({ label: 'Scroll tabs right' })?.hasAttribute('disabled'), false);
  await view.click({ el: view.byLabel({ label: 'Scroll tabs right' }) });
  strip.scrollLeft = 600;
  await act(async () => { strip.dispatchEvent(new dom.window.Event('scroll')); });
  assert.equal(view.byLabel({ label: 'Scroll tabs left' })?.hasAttribute('disabled'), false);
  assert.equal(view.byLabel({ label: 'Scroll tabs right' })?.hasAttribute('disabled'), true, 'now at the right edge');
  await view.click({ el: view.byLabel({ label: 'Scroll tabs left' }) });
  assert.deepEqual(scrolled, [200, -200]);
});

test('TabStrip: a selected tab that is no longer open leaves All as the one tab stop', (t) => {
  const view = renderStrip(t, { projects: [site({ id: 'a' }), site({ id: 'b' })], activeTab: 'closed' });
  assert.deepEqual(view.tabs().map((tab) => tab.getAttribute('tabindex')), ['0', '-1', '-1']);
});

test('TabStrip: arrow keys on a tab move focus and selection to the next tab, wrapping at the ends', async (t) => {
  const view = renderStrip(t, { projects: [site({ id: 'a' }), site({ id: 'b' })], activeTab: null });
  const [all, a, b] = view.tabs();
  const press = (tab: HTMLElement | undefined, key: string) => act(async () => {
    tab!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
  });
  await press(all, 'ArrowRight');
  assert.equal(dom.window.document.activeElement, a);
  await press(all, 'ArrowLeft');
  assert.equal(dom.window.document.activeElement, b, 'left from the first tab wraps to the last');
  assert.deepEqual(view.calls, ['select:a', 'select:b']);
});

test('TabStrip: an open import is its own closable tab right after All, selected instead of All while in front', async (t) => {
  const view = renderStrip(t, { projects: [site({ id: 'a' })], activeTab: null, importSelected: true });
  const [all, importing, a] = view.tabs();
  assert.equal(importing?.textContent, 'Import');
  assert.deepEqual([all, importing, a].map((tab) => tab?.getAttribute('aria-selected')), ['false', 'true', 'false']);
  assert.deepEqual([all, importing, a].map((tab) => tab?.getAttribute('tabindex')), ['-1', '0', '-1']);
  assert.ok(importing?.parentElement?.classList.contains('is-active'));
  await view.click({ el: all });
  await view.click({ el: importing });
  await view.click({ el: view.byLabel({ label: 'Close Import' }) });
  assert.deepEqual(view.calls, ['home', 'import', 'close-import']);
  const behind = renderStrip(t, { projects: [], activeTab: null, importSelected: false });
  assert.deepEqual(behind.tabs().map((tab) => tab.getAttribute('aria-selected')), ['true', 'false'], 'behind All, All is the selected one');
  assert.equal(renderStrip(t, { projects: [], activeTab: null }).byLabel({ label: 'Close Import' }), null, 'no import, no tab');
});

test('coarse pointers have 44px targets for tabs and the sites toolbar', (t) => {
  const view = renderStrip(t, { projects: [site({ id: 'a' })], activeTab: null, importSelected: true });
  const style = dom.window.document.createElement('style');
  style.textContent = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
  dom.window.document.head.append(style);
  t.after(() => style.remove());

  // The DOM harness has no layout. Read the media rule against the actual control markup.
  const rules: CSSRuleList = style.sheet!.cssRules;
  const coarse = Array.from(rules).find(
    (rule): rule is CSSMediaRule => rule.type === dom.window.CSSRule.MEDIA_RULE &&
      (rule as CSSMediaRule).media.mediaText === '(pointer: coarse)',
  );
  assert.ok(coarse, 'the size floor must apply to coarse pointers at any viewport width');
  const targets = coarse.cssRules[0] as CSSStyleRule;
  assert.equal(targets.style.getPropertyValue('min-width'), '44px');
  assert.equal(targets.style.getPropertyValue('min-height'), '44px');
  const tabControls = view.all({ selector: '[role="tab"], .tab__close' });
  assert.equal(tabControls.length, 5);
  assert.ok(tabControls.every(button => button.matches(targets.selectorText)));
  const toolbar = dom.window.document.createElement('div');
  toolbar.className = 'main__tools';
  toolbar.innerHTML = '<button class="button">Import</button>';
  assert.ok(toolbar.firstElementChild?.matches(targets.selectorText));
});
