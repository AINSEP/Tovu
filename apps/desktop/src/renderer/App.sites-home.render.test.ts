/**
 * @file The Websites home's cards inside the whole `App` (`app-render-harness.ts`: the real default
 * hooks over a recording desktop bridge on `window.tovuRunner`). What only the whole app can show:
 * that main's refreshed records reach a card through `App` → `MainArea` → `MainContent` →
 * `ProjectsBody` → `SiteGrid`, that a card's Start opens through the same path a card click does,
 * and that the sites-home feedback stays on the sites home. Replaced the `sourceFunction(App…)` and
 * App-source-text cases of `site-card-actions-wiring.test.ts` and `site-error-feedback.test.ts`.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { act, closeHost, dom, openFirstSite, renderApp, settle, site } from './app-render-harness.js';

// jsdom's visual clock keeps the process alive after the last test unless the window is closed.
after(closeHost);

test('App: a card\'s Stop applies main\'s returned record at once, not on the next 4 s poll', async (t) => {
  // The unwired-call-site check for main's record: `useApplySiteRecord` could be correct and simply
  // never handed to the grid, and the only symptom would be a card four seconds stale. Every
  // `listSites` here still says running, so only the applied record can make the card read Stopped.
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })],
    stopSite: async ({ id }: { id: string }, _options = {}) => site({ id }, { fields: { status: 'stopped' } }),
  });
  const card = () => app.container.querySelector('article.card')!;
  assert.match(card().className, /\bis-running\b/);
  await app.click({ el: app.byLabel({ label: 'Stop Site a' }) });
  assert.match(card().className, /\bis-stopped\b/);
  assert.ok(app.byLabel({ label: 'Start Site a' }), 'the card offers Start again');
});

test('App: Start on a card opens the site\'s tab through the same path a card click uses', async (t) => {
  const app = await renderApp(t, { listSites: async () => [site({ id: 'a' })] });
  await app.click({ el: app.byLabel({ label: 'Start Site a' }) });
  assert.deepEqual(app.calls, ['start:a']);
  assert.ok(app.all({ selector: '[role="tab"]' }).some((tab) => tab.textContent?.includes('Site a') && tab.getAttribute('aria-selected') === 'true'),
    'a Start that comes back running opens the site');
});

test('App: Locate replaces a missing-folder card with the found site at once', async (t) => {
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'gone' }, { fields: { folderMissing: true } })],
    locateSite: async () => site({ id: 'found' }),
  });
  assert.match(app.text(), /Folder moved or not a site/);
  await app.click({ el: app.byLabel({ label: 'Locate the folder for Site gone' }) });
  assert.deepEqual(app.all({ selector: 'article.card' }).map((card) => card.querySelector('.jini-site-card__name')?.textContent), ['Site found']);
  assert.doesNotMatch(app.text(), /Folder moved or not a site/);
});

test('App: each missing-folder card names its own Remove, so no two cards share an accessible name', async (t) => {
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'gone' }, { fields: { folderMissing: true } }), site({ id: 'lost' }, { fields: { folderMissing: true } })],
  });
  const removes = app.all({ selector: 'article.card button' }).filter((button) => button.textContent === 'Remove');
  assert.deepEqual(removes.map((button) => button.getAttribute('aria-label')).sort(), ['Remove Site gone', 'Remove Site lost']);
});

test('App: a refused folder stays on the Import page with its words, and reopening the page starts clean', async (t) => {
  // D-24: the refusal names the fix and keeps the person on the page; it must not follow them to
  // the grid or into a site, and must not greet them again next time the page opens.
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' })],
    addSite: () => Promise.reject(new Error('That folder is not a Tovu site.')),
  });
  await app.click({ el: app.byText({ text: 'Import' }) });
  await app.click({ el: app.byText({ text: 'Choose folder…' }) });
  assert.match(app.container.querySelector('[role="alert"]')?.textContent ?? '', /not a Tovu site/);
  assert.equal(app.container.querySelector('.projects-feedback'), null, 'not on the grid');
  await app.click({ el: app.byLabel({ label: 'Close Import' }) });
  await app.click({ el: app.byText({ text: 'Import' }) });
  assert.equal(app.container.querySelector('[role="alert"]'), null, 'a reopened page has no stale refusal');
});

test('App: a running card\'s ⏻ wears the header\'s own "Create website" class', async (t) => {
  // The owner's requirement was to REUSE the class, not eyeball a matching colour; that the class
  // resolves to a token is asserted on `app.css` in `site-card-actions-wiring.test.ts`.
  const app = await renderApp(t, { listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })] });
  const create = app.all({ selector: '.main__tools button' }).find((button) => button.textContent?.includes('Create website'));
  assert.ok(create?.classList.contains('button--create'), 'the header button is the source of the style');
  assert.ok(app.byLabel({ label: 'Stop Site a' })?.classList.contains('button--create'), 'the running ⏻ carries the same class');
});

test('dropping an existing website uses its native path and opens its own running tab', async (t) => {
  const file = new dom.window.File([], 'catalog');
  const folder = '/sites/existing/catalog';
  const record = site({ id: 'catalog' }, { fields: { displayName: 'Supplier catalog' } });
  const calls: unknown[][] = [];
  const app = await renderApp(t, {
    getPathForFile: (value) => { calls.push(['path', value]); return value === file ? folder : ''; },
    addSite: async () => { calls.push(['picker']); return null; },
    addDroppedSite: async (input) => { calls.push(['drop', input]); return record; },
    startSite: async (input) => {
      calls.push(['start', input]);
      return { ...record, status: 'running', port: 4317 };
    },
  });
  await app.click({ el: app.byText({ text: 'Import' }) });
  const page = app.byLabel({ label: 'Import a website' });
  assert.ok(page);
  const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: {
    files: [file], items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }],
  } });
  await act(async () => { page.dispatchEvent(drop); });
  await settle();
  assert.equal(drop.defaultPrevented, true);
  assert.deepEqual(calls, [['path', file], ['drop', { folder }], ['start', { id: 'catalog' }]]);
  const tab = app.all({ selector: '[role="tab"]' }).find((node) => node.textContent?.trim() === 'Supplier catalog');
  assert.equal(tab?.getAttribute('aria-selected'), 'true');
  assert.equal(app.byLabel({ label: 'Import a website' }), null);
  assert.equal(app.container.querySelector('webview[partition="persist:catalog"]')?.getAttribute('src'), 'http://127.0.0.1:4317/admin/');
});
