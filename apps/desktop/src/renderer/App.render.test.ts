import type { DesktopIpcFailure } from "../contracts/desktop-ipc-failure.js";
/**
 * @file `App` rendered whole under jsdom, with the REAL default hooks for everything except the two
 * sites-settings seams (`useFolders`, `useSiteSettings`), against a hand-written desktop bridge set
 * on `window.tovuRunner` — the same preload surface Electron exposes. Every interaction is a real DOM
 * event on what the operator would see: the nav, the Settings menu, the tab strip, a site tab's bar,
 * its start panel, and the Projects header and body.
 *
 * Why those two seams are fakes: both defaults end in Jini's `useAsyncAction` / `SettingsDialogShell`,
 * and in this dev tree Jini is linked with its own React copy, so its hooks see a null dispatcher
 * under this file's React. The fakes keep the desktop's own `useSiteStorageSettings` real.
 *
 * Host stand-ins, not module mocks: `matchMedia` and `ResizeObserver` are absent from jsdom and get a
 * minimal recording version; `.css` imports (a Vite concern, `SitesFolders.tsx`'s dialog stylesheet)
 * load as empty modules through a `registerHooks` resolve hook, since Node cannot import CSS at all.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import type { CreatedSiteRecord, SiteRecord } from '../contracts/project.js';
import type { RunnerSectionId } from '../contracts/sections.js';
import { closeHost, act, dom, openFirstSite, renderApp, settle, site } from './app-render-harness.js';

// jsdom's visual clock keeps the process alive after the last test unless the window is closed.
after(closeHost);

test('Phase 3 actual shell screens and Create website button send only catalog IDs', async t => {
  const previous = window.tovuTelemetry;
  const payloads: unknown[] = [];
  window.tovuTelemetry = { report: ({ payload }, _options = {}) => { payloads.push(payload); } };
  t.after(() => { window.tovuTelemetry = previous; });
  const app = await renderApp(t);
  assert.deepEqual(payloads, [{ kind: 'screen', id: 'projects' }]);
  await app.click({ el: app.all({ selector: 'button' }).find(button => button.textContent?.includes('Create website')) });
  assert.deepEqual(payloads, [{ kind: 'screen', id: 'projects' }, { kind: 'action', id: 'create_website' }, { kind: 'screen', id: 'create_website' }]);
});

test('App: the header chip and running card display the same resource snapshot', async (t) => {
  const metrics = { rssBytes: 250_000_000, cpuPercent: null, memoryWarning: false, cpuWarning: false };
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })],
    getResources: async () => ({
      status: 'available', sampledAt: 1, pollIntervalMs: 60_000, totalMemoryBytes: 8_000_000_000, approximate: true,
      total: metrics, app: { ...metrics, siteId: null, processes: [] },
      sites: [{ ...metrics, siteId: 'a', processes: [] }],
    }),
  });
  const chip = app.container.querySelector('.topnav__tools .resources-chip');
  assert.equal(chip?.textContent, '~0.3 GB');
  assert.equal(chip?.getAttribute('data-tooltip'), 'Memory used by Tovu and running sites: ~0.3 GB');
  assert.equal(app.container.querySelector('article.card .card__resources')?.textContent, '~0.3 GB');
});

test('App: a stopped site\'s tab offers Start and shows the boot wait with the button disabled', async (t) => {
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }), site({ id: 'b' }, { fields: { status: 'blocked' } })],
    startSite: () => new Promise<SiteRecord>(() => {}),
  });
  await openFirstSite(app);
  assert.ok(app.container.querySelector('[role="tablist"]'), 'a tab strip appears with the first open tab');
  const panel = app.container.querySelector('.workspace:not(.is-hidden) .workspace__idle')!;
  assert.ok(panel, 'a stopped site shows the start panel');
  await app.click({ el: app.byText({ text: 'Start site' }) });
  assert.match(app.text(), /Starting the server\. This can take up to a minute\./);
  assert.ok(app.container.querySelector('.workspace__idle .jini-loading-spinner'));

  assert.equal(app.container.querySelector('.workspace__idle button')?.hasAttribute('disabled'), true, 'one start at a time');
});

test('App: an empty Projects screen explains the header actions, and the header buttons reach the bridge', async (t) => {
  const app = await renderApp(t);
  assert.match(app.text(), /No websites yet\. Use Create website/);
  assert.equal(app.container.querySelector('.topnav__version')?.textContent, '1.2.3');
  assert.ok(app.byText({ text: 'Import' }), 'Import is there with no site at all');
  await app.click({ el: app.byLabel({ label: 'Rescan' }) });
  await app.click({ el: app.byText({ text: 'Import' }) });
  assert.equal(app.container.querySelector('.main__title')?.textContent, 'Import a website');
  await app.click({ el: app.byText({ text: 'Choose folder…' }) });
  assert.deepEqual(app.calls, ['rescan', 'add']);
  assert.ok(app.all({ selector: '[role="tab"]' }).some((tab) => tab.getAttribute('aria-selected') === 'true' && tab.textContent !== 'Websites'), 'the added site opens in its own tab');
  await app.click({ el: app.byLabel({ label: 'Websites' }) });
  await app.click({ el: app.all({ selector: 'button' }).find((b) => b.textContent?.includes('Create website')) });
  assert.equal(app.container.querySelector('.main__title')?.textContent, 'Create a website');
  assert.equal(app.container.querySelector('.create-website-host')?.getAttribute('aria-hidden'), 'false');
  assert.equal(app.byLabel({ label: 'Rescan' }), null, 'the header tools give way to the form');
});

test('App: loading, a failed list, a failed rescan and a refused add each read as their own message', async (t) => {
  const pending = new Promise<readonly SiteRecord[]>(() => {});
  const loading = await renderApp(t, { listSites: () => pending });
  assert.match(loading.text(), /Loading projects…/);
  t.after(() => {});

  const failed = await renderApp(t, { listSites: () => Promise.reject(new Error('down')) });
  assert.match(failed.text(), /Couldn't load projects\./);

  const refused = await renderApp(t, {
    listSites: async () => [site({ id: 'a' })],
    rescanSites: () => Promise.reject(new Error('scan root unreadable')),
    addSite: () => Promise.reject(new Error('That folder is not a Tovu site.')),
  });
  await refused.click({ el: refused.byLabel({ label: 'Rescan' }) });
  assert.match(refused.text(), /scan root unreadable/);
  await refused.click({ el: refused.byText({ text: 'Import' }) });
  await refused.click({ el: refused.byText({ text: 'Choose folder…' }) });
  assert.match(refused.container.querySelector('.onboarding__error')?.textContent ?? '', /That folder is not a Tovu site\./);
  assert.ok(refused.byText({ text: 'Copy details' }), 'the details can be copied');
  assert.equal(refused.container.querySelector('.main__title')?.textContent, 'Import a website', 'the person stays on the page');
});

test('App: the nav badges running sites, inert links do nothing, and an agent navigate shows the unbuilt section', async (t) => {
  const app = await renderApp(t, { listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } }), site({ id: 'b' })] });
  const projectsLink = app.byLabel({ label: 'Websites' })!;
  assert.equal(projectsLink.querySelector('.topnav__count')?.textContent, '1');
  assert.equal(projectsLink.getAttribute('aria-current'), 'page');
  const inert = app.all({ selector: '.topnav__link--disabled' })[0]!;
  await app.click({ el: inert });
  assert.equal(projectsLink.getAttribute('aria-current'), 'page', 'a disabled section link is inert');
  await act(async () => { for (const listener of app.listeners.navigate) listener('agents' as RunnerSectionId); });
  await settle();
  assert.match(app.text(), /isn’t built yet/);
  assert.equal(app.byLabel({ label: 'Rescan' }), null, 'the Projects tools belong to Projects only');
  await app.click({ el: app.byLabel({ label: 'Websites' }) });
});

test('App: closing a running site\'s tab asks; Keep running leaves it running, Stop stops it, and a stopped site just closes', async (t) => {
  const stops: string[] = [];
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })],
    stopSite: async ({ id }: { id: string }, _options = {}) => { stops.push(id); return site({ id }, { fields: { status: 'stopped' } }); },
  });
  const ask = () => app.container.querySelector('dialog.tab-close');
  const button = (label: string) => [...(ask()?.querySelectorAll('button') ?? [])].find(item => item.textContent === label);

  await openFirstSite(app);
  await app.click({ el: app.byLabel({ label: 'Close Site a' }) });
  assert.equal(ask()?.querySelector('#tab-close-title')?.textContent, 'Stop Site a too?');
  assert.equal(ask()?.getAttribute('aria-labelledby'), 'tab-close-title');
  assert.equal(app.all({ selector: '[role="tab"]' }).length, 2, 'the tab waits for the answer');

  await app.click({ el: button('Cancel') });
  assert.equal(ask(), null);
  assert.equal(app.all({ selector: '[role="tab"]' }).length, 2, 'Cancel keeps the tab');

  await app.click({ el: app.byLabel({ label: 'Close Site a' }) });
  await app.click({ el: button('Keep running') });
  assert.equal(app.container.querySelector('[aria-label="Close Site a"]'), null, 'the tab is gone');
  assert.deepEqual(app.calls.filter(call => call.startsWith('keep-running:')), ['keep-running:a']);
  assert.deepEqual(stops, [], 'Keep running stops nothing');

  await openFirstSite(app);
  await app.click({ el: app.byLabel({ label: 'Close Site a' }) });
  await app.click({ el: button('Stop') });
  assert.deepEqual(stops, ['a']);
  assert.equal(app.container.querySelector('[aria-label="Close Site a"]'), null);

  await openFirstSite(app);
  await app.click({ el: app.byLabel({ label: 'Close Site a' }) });
  assert.equal(ask(), null, 'the stopped site has nothing to ask');
  assert.equal(app.container.querySelector('[aria-label="Close Site a"]'), null);
});

test('T3: navigating away from Websites and back preserves the open admin webview', async (t) => {
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })],
  });
  await openFirstSite(app);
  const guest = app.container.querySelector('webview');
  assert.ok(guest, 'the running site has an admin browsing context');

  await act(async () => { for (const listener of app.listeners.navigate) listener('agents' as RunnerSectionId); });
  await settle();
  const guestWhileAway = app.container.querySelector('webview');
  await app.click({ el: app.byLabel({ label: 'Websites' }) });
  await app.click({ el: app.all({ selector: '[role="tab"]' }).find(tab => tab.textContent?.includes('Site a')) });

  assert.equal(app.container.querySelector('webview'), guest,
    'returning to the site must reuse its browsing context, preserving routes and unsaved forms');
  assert.equal(guestWhileAway, guest, 'other sections hide the guest without unmounting it');
});

test('App: the Settings menu opens, moves with the arrows, picks a theme, opens Sites settings and Appearance', async (t) => {
  const app = await renderApp(t);
  const gear = app.byLabel({ label: 'Settings' })!;
  await app.click({ el: gear });
  const menu = app.container.querySelector('[role="menu"]')!;
  assert.ok(menu);
  assert.equal(document.activeElement?.textContent?.trim(), 'Sites settings…');
  app.key({ el: menu, init: { key: 'ArrowDown' } });
  assert.equal(document.activeElement?.textContent?.trim(), 'Appearance');
  const radios = app.all({ selector: '[role="menuitemradio"]' });
  assert.deepEqual(radios.map((r) => r.getAttribute('aria-label')), ['Light', 'System', 'Dark']);
  await app.click({ el: app.byLabel({ label: 'Dark' }) });
  assert.equal(app.container.querySelector('[role="menu"]'), null, 'choosing a theme closes the menu');
  assert.equal(localStorage.getItem([...Array(localStorage.length).keys()].map((i) => localStorage.key(i)!).find((k) => k.includes('theme')) ?? ''), 'dark');
  await app.click({ el: gear });
  assert.equal(app.byLabel({ label: 'Dark' })?.getAttribute('aria-checked'), 'true');
  await app.click({ el: app.byText({ text: 'Sites settings…' }) });
  assert.equal(app.settingsShown(), 1);
  assert.equal(app.container.querySelector('[role="menu"]'), null);
  await app.click({ el: gear });
  await app.click({ el: app.all({ selector: '[role="menuitem"]' }).find((b) => b.textContent?.includes('Appearance')) });
  assert.match(app.text(), /Nothing here yet beyond the theme toggle/);
  await app.click({ el: app.byText({ text: '← Back' }) });
  assert.match(app.text(), /No websites yet/);
});

test('App: Check for updates… reads Checking… until main answers, then closes', async (t) => {
  let answer!: () => void;
  let checks = 0;
  const app = await renderApp(t, { checkForUpdates: () => { checks++; return new Promise<void>((resolve) => { answer = resolve; }); } });
  const gear = app.byLabel({ label: 'Settings' })!;
  await app.click({ el: gear });
  const row = () => app.all({ selector: '[role="menuitem"]' }).find((b) => /updates…|Checking…/.test(b.textContent ?? ''));
  assert.equal(row()?.textContent?.trim(), 'Check for updates…');
  await app.click({ el: row() });
  assert.equal(row()?.textContent?.trim(), 'Checking…', 'the menu stays open while main checks');
  assert.equal(row()?.getAttribute('aria-disabled'), 'true');
  await app.click({ el: row() });
  assert.equal(checks, 1, 'a second click while checking starts no second check');
  await act(async () => { answer(); });
  await settle();
  assert.equal(app.container.querySelector('[role="menu"]'), null, 'main has shown its notice; the menu closes');
  await app.click({ el: gear });
  assert.equal(row()?.textContent?.trim(), 'Check for updates…');
});

test('App: without checkForUpdates on the bridge the Settings menu has no update row', async (t) => {
  const app = await renderApp(t, { checkForUpdates: undefined });
  await app.click({ el: app.byLabel({ label: 'Settings' }) });
  assert.equal(app.all({ selector: '[role="menuitem"]' }).some((b) => b.textContent?.includes('Check for updates')), false);
});

test('App: a created site\'s notice says it is ready with its token outcome, and Cancel returns to the grid', async (t) => {
  const results = [{ ...site({ id: 'n1' }) }, { ...site({ id: 'n2' }), agentPluginTokens: { status: 'saved', pluginIds: ['github'] } }] as CreatedSiteRecord[];
  const app = await renderApp(t, { createSite: async () => results.shift()! });
  const create = async () => {
    await app.click({ el: app.all({ selector: 'button' }).find((b) => b.textContent?.includes('Create website')) });
    const name = app.container.querySelector<HTMLInputElement>('.create-website-host input[type="text"], .create-website-host input:not([type])')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(name, 'New site');
      name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const form = app.container.querySelector('.create-website-host form')!;
    await act(async () => { form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
  };
  await create();
  const notice = () => app.container.querySelector('.creation-notice__text')?.textContent ?? '';
  assert.equal(notice(), 'Site n1 is ready — open it to start its own server.');
  await create();
  assert.match(notice(), /^Site n2 is ready — open it to start its own server\. \S/, 'the token outcome follows the sentence');
  await app.click({ el: app.all({ selector: 'button' }).find((b) => b.textContent?.includes('Create website')) });
  assert.equal(app.container.querySelector('.creation-notice'), null, 'opening the form again clears the notice');
  await app.click({ el: app.all({ selector: '.create-website-host button' }).find((b) => /^cancel$/i.test(b.textContent?.trim() ?? '')) });
  assert.equal(app.container.querySelector('.create-website-host')?.getAttribute('aria-hidden'), 'true');
});



test('App: a site tab\'s bar toggles views, opens the browser, expands the window, and Escape collapses it', async (t) => {
  const app = await renderApp(t, { listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })] });
  await openFirstSite(app);
  const bar = app.container.querySelector('.workspace:not(.is-hidden) .workspace__bar')!;
  assert.equal(app.byText({ text: 'Admin' })?.getAttribute('aria-pressed'), 'true');
  await app.click({ el: app.byText({ text: 'Site' }) });
  assert.equal(app.byText({ text: 'Site' })?.getAttribute('aria-pressed'), 'true');
  await app.click({ el: app.byText({ text: 'Open in browser' }) });
  assert.ok(app.calls.some((call) => call.startsWith('external:a')));
  const expand = bar.querySelector('[aria-label="Expand to full window"]')!;
  await app.click({ el: expand });
  assert.equal(app.container.querySelector('.topnav'), null, 'expanded mode hides the top nav');
  assert.ok(app.byLabel({ label: 'Exit full window' }));
  await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.ok(app.container.querySelector('.topnav'));
  for (const label of ['Back', 'Forward', 'Reload']) assert.ok(app.byLabel({ label }), `${label} is on the bar`);
  await app.click({ el: app.byLabel({ label: 'Reload' }) });
  await app.click({ el: app.all({ selector: '[role="tab"]' }).find((tab) => tab.textContent === 'All') });
  assert.equal(app.container.querySelector('.workspace:not(.is-hidden)'), null);
  await app.click({ el: app.all({ selector: '[role="tab"]' }).find((tab) => tab.textContent?.includes('Site a')) });
  assert.ok(app.container.querySelector('.workspace:not(.is-hidden)'), 'selecting the tab shows its workspace again');
});

test('App: a guest that fails to load is replaced by a retry panel, and a slow one gets an overlay after 8 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = await renderApp(t, { listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })] });
  await openFirstSite(app);
  act(() => t.mock.timers.tick(8000));
  await settle();
  assert.match(app.text(), /is taking longer than usual to answer on port 4100/);
  assert.doesNotMatch(app.text(), /Loading Site a…/, 'the stall overlay replaces the ordinary loading one');
  const guest = app.container.querySelector('webview')!;
  await act(async () => { guest.dispatchEvent(Object.assign(new dom.window.Event('did-fail-load'), { isMainFrame: true, errorCode: -102 })); });
  await settle();
  assert.equal(app.container.querySelector('webview'), null);
  assert.match(app.text(), /isn't answering on port 4100\. It may still be running, but stuck\./);
  await app.click({ el: app.byText({ text: 'Start site' }) });
  assert.ok(app.calls.includes('start:a'));
});

test('App: a site attached to another app\'s server says it is connecting, then shows why the attach failed', async (t) => {
  const starts: ((reason: unknown) => void)[] = [];
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }, { fields: { externalUrl: 'http://127.0.0.1:5173/admin/' } })],
    startSite: () => new Promise<SiteRecord>((_resolve, reject) => { starts.push(reject); }),
  });
  await openFirstSite(app);
  assert.match(app.text(), /Connecting to the server already running in the other app…/);
  await act(async () => { starts.shift()!(new Error('port 5173 is taken')); });
  await settle();
  assert.match(app.container.querySelector('.workspace__idle .empty__body')?.textContent ?? '', /port 5173 is taken/);
  await app.click({ el: app.byText({ text: 'Start site' }) });
  await act(async () => { for (const reject of starts.splice(0)) reject(new Error('port 5173 is taken')); });
  await settle();
  assert.ok(app.container.querySelector('.workspace__error'), 'a failed start explains itself under the button');
});

test('App: Find opens its bar, Enter and Shift+Enter step through matches, and Escape closes it', async (t) => {
  const finds: unknown[] = [];
  const app = await renderApp(t, { findInPage: async (input) => { finds.push(input); } });
  /** The find requests issued since the last call — so each interaction is checked on its own. */
  const issued = () => finds.splice(0);
  assert.equal(app.container.querySelector('.jini-findbar'), null);
  await act(async () => { for (const listener of app.listeners.find) listener(); });
  const input = app.container.querySelector<HTMLInputElement>('.jini-findbar__input')!;
  assert.ok(input);
  assert.equal(app.byLabel({ label: 'Next match' })?.hasAttribute('disabled'), true, 'nothing typed, nothing to step through');
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'tovu');
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  await settle();
  assert.equal(input.value, 'tovu');
  assert.deepEqual(issued(), [], 'a typed query waits for typing to settle');
  app.key({ el: input, init: { key: 'Enter' } });
  assert.deepEqual(issued(), [{ text: 'tovu', forward: true, findNext: true }], 'Enter runs the pending query as a new search');
  app.key({ el: input, init: { key: 'Enter', shiftKey: true } });
  assert.deepEqual(issued(), [{ text: 'tovu', forward: false, findNext: false }], 'Shift+Enter steps back within the search');
  app.key({ el: input, init: { key: 'Enter' } });
  assert.deepEqual(issued(), [{ text: 'tovu', forward: true, findNext: false }], 'a later Enter steps forward within the search');
  app.key({ el: input, init: { key: 'a' } });
  assert.deepEqual(issued(), [], 'any other key finds nothing');
  await app.click({ el: app.byLabel({ label: 'Next match' }) });
  assert.deepEqual(issued(), [{ text: 'tovu', forward: true, findNext: false }]);
  await app.click({ el: app.byLabel({ label: 'Previous match' }) });
  assert.deepEqual(issued(), [{ text: 'tovu', forward: false, findNext: false }]);
  app.key({ el: input, init: { key: 'Escape' } });
  await settle();
  assert.equal(app.container.querySelector('.jini-findbar'), null);
  await act(async () => { for (const listener of app.listeners.find) listener(); });
  await app.click({ el: app.byLabel({ label: 'Close find bar' }) });
  assert.equal(app.container.querySelector('.jini-findbar'), null);
});

test('App: re-adding a tracked site opens its tab with the notice, and an overflowing strip shows scroll arrows', async (t) => {
  const tracked = site({ id: 'a' });
  const app = await renderApp(t, { listSites: async () => [tracked, site({ id: 'b' })], addSite: async () => ({ ...tracked, alreadyTracked: true }) });
  await app.click({ el: app.byText({ text: 'Import' }) });
  await app.click({ el: app.byText({ text: 'Choose folder…' }) });
  assert.match(app.container.querySelector('main > .projects-feedback')?.textContent ?? '', /Site a is already in your list\./);
  const strip = app.container.querySelector<HTMLElement>('[role="tablist"]')!;
  const scrolled: number[] = [];
  Object.defineProperties(strip, {
    scrollWidth: { value: 900, configurable: true }, clientWidth: { value: 300, configurable: true }, scrollLeft: { value: 100, configurable: true, writable: true },
  });
  strip.scrollBy = ((options: ScrollToOptions) => { scrolled.push(options.left ?? 0); }) as typeof strip.scrollBy;
  await act(async () => { strip.dispatchEvent(new dom.window.Event('scroll')); });
  await app.click({ el: app.byLabel({ label: 'Scroll tabs left' }) });
  await app.click({ el: app.byLabel({ label: 'Scroll tabs right' }) });
  assert.deepEqual(scrolled, [-200, 200]);
  app.key({ el: strip, init: { key: 'ArrowRight' } });
});

test('App: Import never opens or starts a site, whether sites exist or not', async (t) => {
  const starts: string[] = [];
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } }), site({ id: 'b' })],
    startSite: async ({ id }: { id: string }, _options = {}) => { starts.push(id); return site({ id }, { fields: { status: 'running', port: 4101 } }); },
  });
  await app.click({ el: app.byText({ text: 'Import' }) });
  // Import is a temporary tab beside All (owner, 2026-11-10); no SITE tab opens until an import succeeds.
  assert.deepEqual(tabLabels(app), ['All', 'Import'], 'only All and the Import tab; no site tab was opened');
  assert.equal(app.container.querySelector('webview'), null, 'no site guest was loaded');
  assert.deepEqual(starts, [], 'no site was started');
});

/** Types into the Import page's address field the way a person does. */
async function typeAddress(app: Awaited<ReturnType<typeof renderApp>>, value: string) {
  const input = app.container.querySelector<HTMLInputElement>('input[inputmode="url"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  await settle();
}

test('App: an old address error does not hide the error of the folder just tried', async (t) => {
  const app = await renderApp(t, { addSite: () => Promise.reject(new Error('That folder is not a Tovu site.')) });
  await app.click({ el: app.byText({ text: 'Import' }) });
  await typeAddress(app, 'not an address');
  await app.click({ el: app.byText({ text: 'Import as a new site' }) });
  assert.match(app.container.querySelector('.onboarding__error')?.textContent ?? '', /full website address/);
  await app.click({ el: app.byText({ text: 'Choose folder…' }) });
  assert.match(app.container.querySelector('.onboarding__error')?.textContent ?? '', /That folder is not a Tovu site\./);
});

test('App: a chosen .tovu.zip opens the new site, starts it by itself, and shows the toast with the importer\'s notices', async (t) => {
  const asked: unknown[] = [];
  const started: string[] = [];
  const app = await renderApp(t, {
    importSiteArchive: async (source: unknown) => { asked.push(source); return { ...site({ id: 'new' }, { fields: { displayName: 'Portable' } }), warnings: ['Plugin kept switched off.'] }; },
    startSite: async ({ id }: { id: string }, _options = {}) => { started.push(id); return site({ id }, { fields: { displayName: 'Portable', status: 'running', port: 4100 } }); },
  } as never);
  await app.click({ el: app.byText({ text: 'Import' }) });
  await app.click({ el: app.byText({ text: 'Choose file…' }) });
  assert.deepEqual(asked, [{ pick: true }]);
  assert.ok(app.all({ selector: '[role="tab"]' }).some((tab) => tab.getAttribute('aria-selected') === 'true' && /Portable/.test(tab.textContent ?? '')), 'the new site opens in its own tab');
  assert.match(app.text(), /New website created: Portable/);
  assert.match(app.text(), /Plugin kept switched off\./);
  assert.deepEqual(started, ['new'], 'the import starts the site; the person never presses Start site');
});

test('App: a refused archive says why in plain words, makes no tab and stays on the page', async (t) => {
  const app = await renderApp(t, {
    importSiteArchive: () => Promise.reject(new Error("Error invoking remote method 'x': That file is not a usable .tovu.zip. No website was created.")),
  } as never);
  await app.click({ el: app.byText({ text: 'Import' }) });
  await app.click({ el: app.byText({ text: 'Choose file…' }) });
  assert.match(app.container.querySelector('.onboarding__error')?.textContent ?? '', /That file is not a usable \.tovu\.zip/);
  assert.deepEqual(tabLabels(app), ['All', 'Import'], 'no site tab; the Import tab stays');
  assert.equal(app.container.querySelector('.main__title')?.textContent, 'Import a website');
});

/** The tab strip's tab names, in order. */
const tabLabels = (app: Awaited<ReturnType<typeof renderApp>>) => app.all({ selector: '[role="tab"]' }).map((tab) => tab.textContent?.trim());
const tabNamed = (app: Awaited<ReturnType<typeof renderApp>>, name: string) => app.all({ selector: '[role="tab"]' }).find((tab) => tab.textContent?.trim() === name);

/** The Create page stays mounted behind the Import page and has its own Cancel and back link, so look only inside the Import page. */
const inImportPage = (app: Awaited<ReturnType<typeof renderApp>>, label: string) =>
  [...app.container.querySelectorAll('section[aria-label="Import a website"] button')].find((el) => el.textContent?.trim() === label);

test('App: import sources share one pending operation, including before controls render disabled', async (t) => {
  let finish!: (value: null) => void;
  let archives = 0;
  let folders = 0;
  const app = await renderApp(t, {
    importSiteArchive: () => {
      archives++;
      return new Promise((resolve) => { finish = resolve; });
    },
    addSite: async () => { folders++; return null; },
  });
  await app.click({ el: app.byText({ text: 'Import' }) });
  const file = inImportPage(app, 'Choose file…') as HTMLButtonElement;
  const folder = inImportPage(app, 'Choose folder…') as HTMLButtonElement;
  act(() => { file.click(); file.click(); folder.click(); });
  assert.equal(archives, 1);
  assert.equal(folders, 0);
  assert.equal(app.container.querySelector('.jini-file-dropzone input')?.hasAttribute('disabled'), true);
  await act(async () => { finish(null); });
  await app.click({ el: folder });
  assert.equal(folders, 1, 'the next import can start once the active one settles');
});

test('App: Cancel during an archive import stops it, opens nothing and stays on the page', async (t) => {
  let finish!: (value: unknown) => void;
  let cancels = 0;
  const app = await renderApp(t, {
    importSiteArchive: () => new Promise((resolve) => { finish = resolve; }),
    cancelSiteImport: async () => { cancels += 1; finish(null); },
  } as never);
  await app.click({ el: app.byText({ text: 'Import' }) });
  await app.click({ el: app.byText({ text: 'Choose file…' }) });
  await app.click({ el: inImportPage(app, 'Cancel') });
  assert.equal(cancels, 1);
  assert.deepEqual(tabLabels(app), ['All', 'Import'], 'no site tab; the Import tab stays');
  assert.equal(app.container.querySelector('.main__title')?.textContent, 'Import a website');
  assert.equal(app.byText({ text: 'Choose file…' })?.hasAttribute('disabled'), false, 'ready to try again');
});

test('App: an import that fails after the person left the page reaches them as a toast', async (t) => {
  let fail!: (error: Error) => void;
  const app = await renderApp(t, { importSiteArchive: () => new Promise((_resolve, reject) => { fail = reject; }) } as never);
  await app.click({ el: app.byText({ text: 'Import' }) });
  await app.click({ el: app.byText({ text: 'Choose file…' }) });
  await app.click({ el: tabNamed(app, 'All') });
  assert.notEqual(app.container.querySelector('.main__title')?.textContent, 'Import a website');
  fail(new Error('The import took too long and was stopped. No website was created.'));
  await settle();
  assert.match(app.text(), /took too long and was stopped/);
  await app.click({ el: app.byText({ text: 'Import' }) });
  assert.equal(app.container.querySelector('.onboarding__error'), null, 'already told; the page opens clean');
});

test('App: Import is a temporary tab right after All; Cancel or its close button shuts it, and success turns it into the new site\'s tab', async (t) => {
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' })],
    importSiteArchive: async () => ({ ...site({ id: 'new' }, { fields: { displayName: 'Portable' } }), warnings: [] }),
    // The import starts its site; main answers with the same site, so its name stays Portable.
    startSite: async ({ id }: { id: string }, _options = {}) => site({ id }, { fields: { displayName: 'Portable', status: 'running', port: 4100 } }),
  } as never);
  const title = () => app.container.querySelector('.main__title')?.textContent;
  await app.click({ el: app.byText({ text: 'Import' }) });
  assert.deepEqual(tabLabels(app), ['All', 'Import']);
  assert.equal(title(), 'Import a website');
  // Scoped to the Import page: the hidden Create form stays mounted and has its own back link.
  // Compare a string, never a jsdom node: a failing compare of a node makes node:test print the whole page (13 GB).
  const importPage = app.container.querySelector('section[aria-label="Import a website"]');
  assert.ok(importPage, 'the Import page is shown');
  assert.equal(importPage.querySelector('.back-link')?.outerHTML ?? null, null, 'the tab is the way back; no back link');
  await app.click({ el: inImportPage(app, 'Cancel') });
  assert.deepEqual(tabLabels(app), ['All'], 'Cancel closes the tab');
  await app.click({ el: app.byText({ text: 'Import' }) });
  await app.click({ el: app.byLabel({ label: 'Close Import' }) });
  assert.deepEqual(tabLabels(app), ['All'], 'its close button closes it');
  assert.notEqual(title(), 'Import a website');

  await openFirstSite(app);
  await app.click({ el: tabNamed(app, 'All') });
  await app.click({ el: app.byText({ text: 'Import' }) });
  assert.deepEqual(tabLabels(app).slice(0, 2), ['All', 'Import'], 'right after All, before the open site');
  await app.click({ el: tabNamed(app, 'All') });
  assert.notEqual(title(), 'Import a website', 'All shows the grid');
  assert.deepEqual(tabLabels(app).slice(0, 2), ['All', 'Import'], 'and the Import tab waits beside it');
  await app.click({ el: tabNamed(app, 'Import') });
  await app.click({ el: app.all({ selector: '[role="tab"]' }).find((tab) => /Site a/.test(tab.textContent ?? '')) });
  await app.click({ el: app.byLabel({ label: 'Close Site a' }) });
  assert.notEqual(title(), 'Import a website', 'a site tab put Import behind; closing that site lands on All');
  await app.click({ el: tabNamed(app, 'Import') });
  assert.equal(title(), 'Import a website');

  await app.click({ el: app.byText({ text: 'Choose file…' }) });
  const labels = tabLabels(app);
  assert.equal(labels.includes('Import'), false, 'the Import tab gives way to the new site\'s tab');
  // A message on purpose: a falsy assert.ok without one makes Node rebuild it from this file's source.
  assert.ok(app.all({ selector: '[role="tab"]' }).some((tab) => tab.getAttribute('aria-selected') === 'true' && /Portable/.test(tab.textContent ?? '')), 'the new site\'s tab is selected');
});

test('App: a live import starts its new site, shows Starting, then opens the admin Import page', async t => {
  const started: string[] = [];
  let finish!: (record: SiteRecord) => void;
  const app = await renderApp(t, {
    createSite: async () => site({ id: 'live' }),
    startSite: ({ id }, _options = {}) => { started.push(id); return new Promise<SiteRecord>(resolve => { finish = resolve; }); },
  });
  await app.click({ el: app.byText({ text: 'Import' }) });
  await typeAddress(app, 'https://example.com/about');
  await app.click({ el: app.byText({ text: 'Import as a new site' }) });
  assert.deepEqual(started, ['live']);
  assert.ok(app.all({ selector: '[role="tab"]' }).some(tab => tab.getAttribute('aria-selected') === 'true' && tab.textContent?.includes('Site live')));
  assert.match(app.text(), /Starting/);
  assert.equal(app.container.querySelector('webview'), null);
  await act(async () => { finish(site({ id: 'live' }, { fields: { status: 'running', port: 4101 } })); });
  await settle();
  assert.equal(app.container.querySelector('webview')?.getAttribute('src'), 'http://127.0.0.1:4101/admin/import-export?tab=import&liveImport=https%3A%2F%2Fexample.com%2Fabout');
  assert.deepEqual(started, ['live']);
});

test('App: a live import whose new site is already running opens Import without starting it again', async t => {
  const started: string[] = [];
  const inventory: SiteRecord[] = [];
  const app = await renderApp(t, {
    listSites: async () => [...inventory],
    createSite: async () => {
      const record = site({ id: 'live' }, { fields: { status: 'running', port: 4101 } });
      // Main tracks the created site before replying, so subsequent inventory reads include it.
      inventory.push(record);
      return record;
    },
    startSite: async ({ id }, _options = {}) => { started.push(id); return site({ id }); },
  });
  await app.click({ el: app.byText({ text: 'Import' }) });
  await typeAddress(app, 'https://example.com/');
  await app.click({ el: app.byText({ text: 'Import as a new site' }) });
  assert.deepEqual(started, []);
  assert.equal(app.container.querySelector('webview')?.getAttribute('src'), 'http://127.0.0.1:4101/admin/import-export?tab=import&liveImport=https%3A%2F%2Fexample.com%2F');
});

test('App: a share link goes to the archive importer, a live address to Create', async (t) => {
  const asked: unknown[] = [];
  const created: string[] = [];
  const app = await renderApp(t, {
    importSiteArchive: async (source: unknown) => { asked.push(source); return { ...site({ id: 'shared' }), warnings: [] }; },
    createSite: async (input: { displayName: string }) => { created.push(input.displayName); return site({ id: 'live' }, { fields: { displayName: input.displayName } }); },
  } as never);
  await app.click({ el: app.byText({ text: 'Import' }) });
  await typeAddress(app, 'https://files.example.com/shop.tovu.zip');
  await app.click({ el: app.byText({ text: 'Import as a new site' }) });
  assert.deepEqual(asked, [{ url: 'https://files.example.com/shop.tovu.zip' }]);
  assert.deepEqual(created, [], 'a share link makes no site through Create');
});

test('App: the web admin\'s "Open Import in Tovu" leaves a site\'s tab for the Import tab, with the address typed in (owner, 2026-11-10)', async (t) => {
  const app = await renderApp(t, { listSites: async () => [site({ id: 'a' })] } as never);
  await openFirstSite(app);
  assert.equal(app.listeners.openImport.size, 1, 'App listens for the hand-off');
  await act(async () => { for (const listener of app.listeners.openImport) listener({ address: 'example.com/about' }); });
  await settle();
  assert.deepEqual(tabLabels(app).slice(0, 2), ['All', 'Import']);
  assert.equal(app.container.querySelector('.main__title')?.textContent, 'Import a website');
  const address = app.container.querySelector<HTMLInputElement>('section[aria-label="Import a website"] input[inputmode="url"]');
  assert.equal(address?.value, 'https://example.com/about');
  await act(async () => { for (const listener of app.listeners.openImport) listener({}); });
  await settle();
  assert.equal(address?.value, 'https://example.com/about', 'a hand-off without an address keeps what is typed');
});

test("App: the desktop shows the cancel failure's reference while leaving the workspace open", async t => {
  let receive!: (failure: DesktopIpcFailure) => void;
  const errorId = 'ERR-0000-0000-0000-0001';
  const app = await renderApp(t, {
    listSites: async () => [site({ id: 'a' }, { fields: { status: 'running', port: 4100 } })],
    onChatStopFailure: ({ listener }) => { receive = listener; return () => {}; },
  });
  await openFirstSite(app);
  const guest = app.container.querySelector('webview');
  assert.ok(guest);
  await act(async () => receive({ kind: 'desktop-failure', code: 'CHAT_STOP_FAILED', errorId }));
  assert.match(app.container.querySelector('.site-toast')?.textContent ?? '', new RegExp(errorId));
  assert.equal(app.container.querySelector('webview'), guest);
});
