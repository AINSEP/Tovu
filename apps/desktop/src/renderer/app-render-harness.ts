/**
 * @file The shared jsdom host for `App.render.test.ts` and `apps/desktop/src/renderer/app/SiteStartPanel.render.test.ts`: one
 * jsdom per test PROCESS (node --test gives each file its own), the CSS resolve hook, the host
 * stand-ins, the recording desktop bridge and `renderApp`. See `App.render.test.ts` for why each
 * piece is a stand-in rather than a module mock. Not a test file itself.
 */
import assert from 'node:assert/strict';
import type { TestContext as NodeTestContext } from 'node:test';
import { createRequire, registerHooks } from 'node:module';
import React, { act, createElement, type ReactElement } from 'react';
import type { CreatedSiteRecord, SiteFolders, SiteRecord } from '../contracts/project.js';
import type { RunnerSectionId } from '../contracts/sections.js';
import type { ImportHandoffRequest } from '../contracts/import-handoff.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import type { SiteFoldersSettings } from './use-site-folders.hooks.js';

// A resolve hook, not a load hook: under tsx, any sync `load` hook makes Node 24 reject the
// source-less result its default step returns for CommonJS packages such as `react` (an
// ERR_INVALID_RETURN_PROPERTY_VALUE that kills the whole file). Resolving `.css` straight to an
// empty data: module never touches the load chain.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,', format: 'module', shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { JSDOM } = createRequire(import.meta.url)('jsdom');
export const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', pretendToBeVisual: true });
class InertResizeObserver {
  observe() {}
  disconnect() {}
}
dom.window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
// jsdom has no native modal dialog. Electron supplies one in production, so a component's `showModal()` and
// `close()` get these stand-ins here: they track `open`, which is all a render test can observe of them.
dom.window.HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
  requestAnimationFrame: dom.window.requestAnimationFrame, cancelAnimationFrame: dom.window.cancelAnimationFrame,
  ResizeObserver: InertResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  // `npm test` runs renderer tests under tsx's classic JSX transform (see `icons.test.ts`).
  React,
});
// Both loaded only now: react-dom decides at module load whether it has a DOM (and which input
// events it can use), so it must not be evaluated before the globals above exist.
export const { createRoot } = await import('react-dom/client');
// panel-kit imports React DOM too; even this hook must wait for the globals above.
export const { useSiteStorageSettings } = await import('./use-site-storage-settings.hooks.js');
export const { App } = await import('./App.js');

type TestContext = Pick<NodeTestContext, 'after'>;

export function site({ id }: { id: string }, { fields = {} }: { fields?: Partial<SiteRecord> } = {}): SiteRecord {
  return {
    id, slug: id, displayName: `Site ${id}`, installDir: `/sites/${id}`, port: 0, partition: `persist:${id}`, templateId: 'starter',
    templateVersion: null, database: { kind: 'sqlite' }, desiredState: 'stopped', status: 'stopped', statusDetail: null,
    deleteErasesFiles: false, previewVersion: null, folderMissing: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    ...fields,
  } as SiteRecord;
}

/** The preload bridge: inert defaults plus listeners the test can fire, overridable per test. */
function installBridge(overrides: Partial<RunnerInventoryBridge> = {}) {
  const listeners = { navigate: new Set<(section: RunnerSectionId) => void>(), find: new Set<() => void>(), openImport: new Set<(request: ImportHandoffRequest) => void>() };
  const calls: string[] = [];
  const bridge = {
    getAppVersion: async () => '1.2.3',
    listAgents: async () => [], rescanAgents: async () => [], daemonOnline: async () => true,
    listSites: async () => [], rescanSites: async () => { calls.push('rescan'); return []; },
    addSite: async () => { calls.push('add'); return null; },
    createSite: async () => null, renameSite: async (input: { id: string }) => site({ id: input.id }),
    getSitePreview: async () => null, locateSite: async ({ id }: { id: string }, _options = {}) => site({ id }),
    startSite: async ({ id }: { id: string }, _options = {}) => { calls.push(`start:${id}`); return site({ id }, { fields: { status: 'running', port: 4100 } }); },
    stopSite: async ({ id }: { id: string }, _options = {}) => site({ id }), deleteSite: async () => {},
    keepSiteRunning: async ({ id }: { id: string }) => { calls.push(`keep-running:${id}`); },
    openSiteExternal: async (input: { siteId: string; view: string }) => { calls.push(`external:${input.siteId}:${input.view}`); },
    chatStart: async () => { throw new Error('unused'); }, chatReattach: async () => {}, chatDetach: async () => {}, chatStop: async () => {}, chatStatus: async () => null,
    saveChatAttachment: async () => { throw new Error('unused'); },
    listConversations: async () => [], createConversation: async () => { throw new Error('unused'); },
    renameConversation: async () => {}, deleteConversation: async () => {}, loadConversationMessages: async () => [], saveConversationMessage: async () => {},
    onChatEvent: () => () => {},
    onNavigate: ({ listener }: { listener: (section: RunnerSectionId) => void }, _options = {}) => { listeners.navigate.add(listener); return () => listeners.navigate.delete(listener); },
    onSiteHistory: () => () => {},
    onOpenImport: ({ listener }: { listener: (request: ImportHandoffRequest) => void }, _options = {}) => { listeners.openImport.add(listener); return () => listeners.openImport.delete(listener); },
    onFindToggle: ({ listener }: { listener: () => void }, _options = {}) => { listeners.find.add(listener); return () => listeners.find.delete(listener); },
    findInPage: async () => { calls.push('find'); }, stopFindInPage: async () => { calls.push('stop-find'); }, onFindResult: () => () => {},
    onZoomCommand: () => () => {}, getZoomLevel: () => 0, setZoomLevel: () => {},
    getPathForFile: () => '', pickWorkingDirectory: async () => null,
    workingDirectoryExists: async () => true, normalizeWorkingDirectory: async ({ directory }: { directory: string }, _options = {}) => directory,
    ...overrides,
  } as RunnerInventoryBridge;
  dom.window.tovuRunner = bridge;
  return { bridge, listeners, calls };
}

const FOLDERS = { roots: [], extraRoots: [] } as unknown as SiteFolders;

/** The Projects header's `SitesFolders` seam: settled, no folders, every action a no-op. */
export function useFakeFolders(): SiteFoldersSettings {
  return { folders: FOLDERS, busy: false, error: null, clearError() {}, addFolder: async () => {}, setHome: async () => {}, saveSettings: async () => {}, removeFolder: async () => {} };
}

/**
 * The Settings menu's "Sites settings…" seam: the desktop's real `useSiteStorageSettings` over
 * {@link useFakeFolders}, with `show` counted instead of opening Jini's dialog shell (see
 * `App.render.test.ts` on why that shell cannot render under this file's React).
 */
export function fakeSiteSettings(_input = {}, _options = {}): { useSiteSettings: typeof useSiteStorageSettings; shown: () => number } {
  let shown = 0;
  const useSiteSettings: typeof useSiteStorageSettings = (required, options = {}) => ({
    ...useSiteStorageSettings(required, { ...options, useFolders: useFakeFolders }),
    show: () => { shown++; },
  });
  return { useSiteSettings, shown: () => shown };
}


/** What {@link mount} hands back: the root's container, a re-render, and real-event helpers. */
export interface Mounted {
  container: HTMLElement;
  render: (required: { next: ReactElement }, options?: {}) => void;
  all: (required: { selector: string }, options?: {}) => HTMLElement[];
  byLabel: (required: { label: string }, options?: {}) => HTMLElement | null;
  byText: (required: { text: string }, options?: { selector?: string }) => HTMLElement | undefined;
  text: () => string;
  click: (required: { el: Element | null | undefined }, options?: {}) => Promise<void>;
  type: (required: { input: HTMLInputElement; value: string }, options?: {}) => Promise<void>;
}

/**
 * Render `element` into its own root, unmounted when the test ends.
 * @param t the test context.
 * @param element the component under test, built with `createElement`.
 */
export function mount({ t, element }: { t: TestContext; element: ReactElement }, _options = {}): Mounted {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  t.after(() => { act(() => root.unmount()); container.remove(); });
  const render = ({ next }: { next: ReactElement }, _options = {}) => act(() => root.render(next));
  render({ next: element });
  const all = ({ selector }: { selector: string }, _options = {}) => [...container.querySelectorAll<HTMLElement>(selector)];
  return {
    container,
    render,
    all,
    byLabel: ({ label }, _options = {}) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`),
    byText: ({ text }, { selector = 'button' } = {}) => all({ selector }).find((el) => el.textContent?.trim() === text),
    text: () => container.textContent ?? '',
    async click({ el }, _options = {}) {
      assert.ok(el, 'element to click is on screen');
      await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      await settle();
    },
    async type({ input, value }, _options = {}) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set;
        if (!setter) throw new Error('test input value setter is missing from the DOM');
        setter.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
  };
}

export const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setImmediate(resolve)); });

export async function renderApp(t: TestContext, overrides: Partial<RunnerInventoryBridge> = {}) {
  const host = installBridge(overrides);
  const { useSiteSettings, shown } = fakeSiteSettings();
  const props: NonNullable<Parameters<typeof App>[0]> = { sitesSettings: { useFolders: useFakeFolders, useSiteSettings } };
  // `App`'s whole props object is optional (production calls `<App />`), which `createElement`'s
  // overloads cannot infer through; the cast only restates that signature with props required.
  const mounted = mount({ t, element: createElement(App as (required: typeof props) => ReturnType<typeof App>, props) });
  await settle();
  const key = ({ el, init }: { el: Element; init: Record<string, unknown> }, _options = {}) => act(() => { el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, ...init })); });
  return { ...host, ...mounted, key, settingsShown: shown };
}

/** Opens the first card of the grid as a tab. */
export async function openFirstSite(app: Awaited<ReturnType<typeof renderApp>>) {
  await app.click({ el: app.container.querySelector('article.card') });
}
export { act };

/** Closes the shared window, ending its timers and animation-frame clock. */
export function closeHost(): void {
  dom.window.close();
}
