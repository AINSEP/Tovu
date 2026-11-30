/**
 * @file P11 ST-18a.T / ST-18b.T — the sites-home Storage sheet rendered against a fake host hook:
 * it shows the main-built view, asks before any removal, offers only capabilities main reported,
 * and with the release flag off there is no entry at all.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createElement, useState } from 'react';
import type { DesktopStorageView } from '@tovu/contracts/desktop-storage';
import { act, fakeSiteSettings, mount, settle, type TestContext } from './component-harness.js';
import { closeHost } from '../app-render-harness.js';
import { StorageSheet, StorageSheetLauncher, type StorageSheetState } from './StorageSheet.js';
import { TopNav } from './TopNav.js';
import { STORAGE_SHEET_COPY, StorageButton, storageSheetSlot } from '../storage-sheet-slot.js';
import { STORAGE_SHEET_ENABLED, type StorageSheetBridge } from '../../contracts/storage-sheet.js';

after(closeHost);

const VIEW: DesktopStorageView = {
  generatedAt: '2026-11-26T00:00:00.000Z',
  sites: [{ id: 's1', label: 'Bakery', totalBytes: 2048, automaticBytes: 1024, files: 3 }],
  signIns: { state: 'ok', items: [{ id: 'g1', label: 'Unknown website', cacheBytes: null }, { id: null, label: 'Kept site', cacheBytes: 5 }] },
  otherFolders: [{ id: 'f1', label: 'Old blog', kind: 'dismissed-site', bytes: 10 }, { id: null, label: 'Backups', kind: 'backups', bytes: null }],
  tidy: { actions: [] },
};

function fakeHook(view: DesktopStorageView, calls: string[]): () => StorageSheetState {
  return () => {
    const [pending, setPending] = useState<StorageSheetState['pending']>(null);
    return {
      view, pending, result: null,
      ask: ({ id, action }) => { calls.push(`ask:${action}:${id}`); setPending({ state: 'ready', confirmationId: `c-${id}`, action, label: 'Unknown website' }); },
      confirm: () => { calls.push(`confirm:${pending?.confirmationId}`); setPending(null); },
      cancel: () => { calls.push('cancel'); setPending(null); },
    };
  };
}

async function renderSheet(t: TestContext, view: DesktopStorageView = VIEW) {
  const calls: string[] = [];
  const mounted = mount({ t, element: createElement(StorageSheet, {
    useStorageSheet: fakeHook(view, calls), copy: STORAGE_SHEET_COPY, components: { Button: StorageButton }, onClose: () => calls.push('close'),
  }) });
  await settle();
  const button = (label: string) => [...mounted.container.querySelectorAll('button')].find((node) => node.textContent === label);
  const click = async (label: string) => { await act(async () => { button(label)!.click(); }); };
  return { ...mounted, calls, button, click };
}

test('the sheet renders the main-built view and removes nothing until the owner confirms', async (t) => {
  const view = await renderSheet(t);
  const text = view.container.textContent ?? '';
  for (const shown of ['Bakery', '2 KB', 'Unknown website', 'Kept site', 'Old blog', 'Backups', 'Unknown size']) assert.ok(text.includes(shown), shown);
  assert.equal(view.container.querySelectorAll('button.storage-sheet__remove').length, 1, 'an item without an id has no remove button');
  assert.equal(view.container.querySelectorAll('button.storage-sheet__trash').length, 1, 'only a dismissed folder with an id can go to the Trash');
  await view.click('Remove sign-in');
  assert.deepEqual(view.calls, ['ask:remove-sign-in:g1'], 'asking is not confirming');
  assert.match(view.container.querySelector('.storage-sheet__confirm')?.textContent ?? '', /Website files are not touched/);
  await view.click('Cancel');
  assert.deepEqual(view.calls, ['ask:remove-sign-in:g1', 'cancel']);
  await view.click('Remove sign-in');
  await view.click('Confirm');
  assert.deepEqual(view.calls, ['ask:remove-sign-in:g1', 'cancel', 'ask:remove-sign-in:g1', 'confirm:c-g1']);
});

test('T-18.7 no capability means no Clean or Compact (renderer)', async (t) => {
  const none = await renderSheet(t);
  assert.equal(none.button('Clean'), undefined);
  assert.equal(none.button('Compact'), undefined);
  const cleanOnly = await renderSheet(t, { ...VIEW, tidy: { actions: ['clean'] } });
  assert.ok(cleanOnly.button('Clean'));
  assert.equal(cleanOnly.button('Compact'), undefined, 'a capability main did not report is never a dead button');
  await cleanOnly.click('Clean');
  assert.deepEqual(cleanOnly.calls, ['ask:clean:s1'], 'a tidy action asks for its own site, never acts');
});

test('a dismissed folder asks main to preview moving that folder to the Trash', async (t) => {
  const view = await renderSheet(t);
  await view.click('Move to Trash');
  assert.deepEqual(view.calls, ['ask:trash-folder:f1']);
  assert.match(view.container.querySelector('.storage-sheet__confirm')?.textContent ?? '', /Move to Trash: Unknown website\?/);
});

test('unknown sign-in state offers no sign-in action', async (t) => {
  const view = await renderSheet(t, { ...VIEW, signIns: { state: 'unknown' } });
  assert.equal(view.button('Remove sign-in'), undefined);
  assert.match(view.container.textContent ?? '', /could not be checked/);
});

test('with the flag off there is no Storage entry on the sites home', async (t) => {
  assert.equal(STORAGE_SHEET_ENABLED, false);
  const bridge = { list: async () => VIEW, preview: async () => ({ state: 'relist' as const }), act: async () => ({ state: 'relist' as const }) };
  assert.equal(storageSheetSlot({ enabled: STORAGE_SHEET_ENABLED, bridge }), undefined);
  assert.equal(storageSheetSlot({ enabled: false, bridge }), undefined);
  assert.equal(storageSheetSlot({ enabled: true, bridge: undefined }), undefined, 'no bridge, no entry');
  const nav = (storageSheet: ReturnType<typeof storageSheetSlot>) => mount({ t, element: createElement(TopNav, {
    activeId: 'projects', onSitesHome: true, runningCount: 0, theme: 'system', onThemeChange: () => {}, onOpenAppearance: () => {},
    onSelectSection: () => {}, useSiteSettings: fakeSiteSettings().useSiteSettings, useAppVersionHook: () => ({ version: null, error: null }), storageSheet,
  }) });
  const dark = nav(storageSheetSlot({ enabled: STORAGE_SHEET_ENABLED, bridge }));
  await settle();
  assert.equal(dark.container.querySelector('.topnav__storage'), null);
  const lit = nav(storageSheetSlot({ enabled: true, bridge }));
  await settle();
  assert.ok(lit.container.querySelector('.topnav__storage'), 'the entry exists only when the flag is on');
});

test('the real Storage slot loads on open, waits for confirmation, and displays the refreshed list', async (t) => {
  const calls: unknown[][] = [];
  let removed = false;
  const bridge: StorageSheetBridge = {
    list: async () => {
      calls.push(['list']);
      return removed ? { ...VIEW, signIns: { state: 'ok', items: [] } } : VIEW;
    },
    preview: async (input) => {
      calls.push(['preview', input]);
      return { state: 'ready', confirmationId: 'remove-g1', action: 'remove-sign-in', label: 'Unknown website' };
    },
    act: async (input) => {
      calls.push(['act', input]);
      removed = input.confirmationId === 'remove-g1';
      return { state: 'done' };
    },
  };
  const slot = storageSheetSlot({ enabled: true, bridge });
  assert.ok(slot);
  const view = mount({ t, element: createElement(StorageSheetLauncher, { slot }) });
  const sheet = () => view.container.querySelector('section[aria-label="Storage"]');
  const click = async (label: string) => {
    const button = [...view.container.querySelectorAll('button')].find((node) => node.textContent === label);
    assert.ok(button, label);
    await view.click({ el: button });
  };

  assert.equal(sheet(), null);
  assert.deepEqual(calls, []);
  await click('Storage');
  await settle();
  assert.equal(sheet()?.querySelector('h2')?.textContent, 'Storage');
  assert.match(sheet()?.textContent ?? '', /Unknown website/);
  await click('Remove sign-in');
  await settle();
  assert.match(sheet()?.querySelector('.storage-sheet__confirm')?.textContent ?? '', /Remove the saved sign-in for Unknown website\?/);
  assert.deepEqual(calls, [['list'], ['preview', { id: 'g1', action: 'remove-sign-in' }]]);
  await click('Cancel');
  assert.equal(sheet()?.querySelector('.storage-sheet__confirm'), null);
  assert.equal(removed, false);
  await click('Remove sign-in');
  await settle();
  await click('Confirm');
  await settle();
  assert.deepEqual(calls, [['list'], ['preview', { id: 'g1', action: 'remove-sign-in' }],
    ['preview', { id: 'g1', action: 'remove-sign-in' }], ['act', { confirmationId: 'remove-g1' }], ['list']]);
  assert.equal(sheet()?.querySelector('[role="status"]')?.textContent, 'Done.');
  assert.doesNotMatch(sheet()?.textContent ?? '', /Unknown website/);
  await click('Close');
  assert.equal(sheet(), null);
});

test('Storage reports failed preview and act as refreshed lists without exposing rejection details', async (t) => {
  let listings = 0, previews = 0;
  const actions: unknown[] = [];
  const bridge: StorageSheetBridge = {
    list: async () => ({ ...VIEW, sites: [{ ...VIEW.sites[0]!, label: `Bakery revision ${++listings}` }] }),
    preview: async () => {
      if (++previews === 1) throw new Error('internal preview failure');
      return { state: 'ready', confirmationId: 'reviewed', action: 'remove-sign-in', label: 'Unknown website' };
    },
    act: async (input) => { actions.push(input); throw new Error('internal act failure'); },
  };
  const slot = storageSheetSlot({ enabled: true, bridge });
  assert.ok(slot);
  const view = mount({ t, element: createElement(StorageSheet, { ...slot, onClose: () => {} }) });
  const click = async (label: string) => {
    const button = [...view.container.querySelectorAll('button')].find((node) => node.textContent === label);
    assert.ok(button, label);
    await view.click({ el: button });
    await settle();
  };
  await settle();
  assert.match(view.container.textContent ?? '', /Bakery revision 1/);
  await click('Remove sign-in');
  assert.equal(view.container.querySelector('.storage-sheet__confirm'), null);
  assert.match(view.container.textContent ?? '', /Bakery revision 2/);
  assert.equal(view.container.querySelector('[role="status"]')?.textContent, 'The list changed. It has been refreshed.');
  assert.deepEqual(actions, []);
  await click('Remove sign-in');
  await click('Confirm');
  assert.deepEqual(actions, [{ confirmationId: 'reviewed' }]);
  assert.equal(view.container.querySelector('.storage-sheet__confirm'), null);
  assert.match(view.container.textContent ?? '', /Bakery revision 3/);
  assert.equal(view.container.querySelector('[role="status"]')?.textContent, 'The list changed. It has been refreshed.');
  assert.doesNotMatch(view.container.textContent ?? '', /internal (preview|act) failure/);
});

test('a preview main no longer offers refreshes the list instead of asking, and a failed list shows the loading state', async (t) => {
  let listings = 0;
  const actions: unknown[] = [];
  const bridge: StorageSheetBridge = {
    list: async () => { listings += 1; if (listings === 2) throw new Error('internal list failure'); return VIEW; },
    preview: async () => ({ state: 'relist' }),
    act: async (input) => { actions.push(input); return { state: 'done' }; },
  };
  const slot = storageSheetSlot({ enabled: true, bridge });
  assert.ok(slot);
  const view = mount({ t, element: createElement(StorageSheet, { ...slot, onClose: () => {} }) });
  await settle();
  assert.match(view.container.textContent ?? '', /Unknown website/);
  const remove = [...view.container.querySelectorAll('button')].find((node) => node.textContent === 'Remove sign-in');
  assert.ok(remove);
  await view.click({ el: remove });
  await settle();
  assert.equal(view.container.querySelector('.storage-sheet__confirm'), null);
  assert.equal(view.container.querySelector('[role="status"]')?.textContent, 'The list changed. It has been refreshed.');
  assert.equal(listings, 2);
  assert.match(view.container.textContent ?? '', /Checking storage…/);
  assert.doesNotMatch(view.container.textContent ?? '', /internal list failure|Unknown website/);
  assert.deepEqual(actions, []);
});

test('the confirmation names the action and item for anything but a sign-in removal', () => {
  const ready = (action: 'trash-folder' | 'clean' | 'compact', label: string) => ({ state: 'ready' as const, confirmationId: 'c1', action, label });
  assert.equal(STORAGE_SHEET_COPY.confirmDetail({ preview: ready('trash-folder', 'Old blog') }), 'Move to Trash: Old blog?');
  assert.equal(STORAGE_SHEET_COPY.confirmDetail({ preview: ready('compact', 'Bakery') }), 'Compact: Bakery?');
});

test('Storage sizes use binary units, retain small fractions, and stop scaling at TB', () => {
  const examples: readonly (readonly [number, string])[] = [
    [0, '0 B'], [1, '1 B'], [1023, '1023 B'],
    [1024, '1 KB'], [1025, '1 KB'], [1536, '1.5 KB'],
    [9 * 1024, '9 KB'], [9.5 * 1024, '9.5 KB'], [10 * 1024, '10 KB'], [10.5 * 1024, '11 KB'],
    [1024 ** 2, '1 MB'], [1.5 * 1024 ** 2, '1.5 MB'],
    [1024 ** 3, '1 GB'], [1024 ** 4, '1 TB'], [1024 ** 5, '1024 TB'],
  ];
  for (const [bytes, expected] of examples) {
    assert.equal(STORAGE_SHEET_COPY.bytes({ bytes }), expected, `${bytes} bytes`);
  }
});

test('the Storage launcher closes an open sheet on a second press without asking for an action', async (t) => {
  const calls: string[] = [];
  const slot = { useStorageSheet: fakeHook(VIEW, calls), copy: STORAGE_SHEET_COPY, components: { Button: StorageButton } };
  const view = mount({ t, element: createElement(StorageSheetLauncher, { slot }) });
  const sheet = () => view.container.querySelector('section[aria-label="Storage"]');
  const launcher = view.container.querySelector<HTMLButtonElement>('button.topnav__storage');
  assert.equal(launcher?.textContent, 'Storage');
  assert.equal(sheet(), null);
  await view.click({ el: launcher });
  assert.equal(sheet()?.querySelector('h2')?.textContent, 'Storage');
  assert.match(sheet()?.textContent ?? '', /Bakery/);
  await view.click({ el: launcher });
  assert.equal(sheet(), null);
  assert.deepEqual(calls, []);
});

test('Clean and Compact preview the selected site in a multi-site list', async (t) => {
  const view = await renderSheet(t, {
    ...VIEW,
    sites: [
      { id: 's-bakery', label: 'Bakery', totalBytes: 0, automaticBytes: 0, files: 0 },
      { id: 's-cafe', label: 'Cafe', totalBytes: 1536, automaticBytes: 1024, files: 2 },
      { id: 's-deli', label: 'Deli', totalBytes: null, automaticBytes: null, files: 1 },
    ],
    tidy: { actions: ['clean', 'compact'] },
  });
  const rows = [...view.container.querySelectorAll('.storage-sheet__sites li')];
  assert.deepEqual(rows.map((row) => row.querySelector('span')?.textContent), ['Bakery', 'Cafe', 'Deli']);
  const cafe = rows.find((row) => row.querySelector('span')?.textContent === 'Cafe');
  assert.ok(cafe);
  assert.match(cafe.textContent ?? '', /1\.5 KB/);
  const buttons = [...cafe.querySelectorAll('button')];
  assert.deepEqual(buttons.map((button) => button.textContent), ['Clean', 'Compact']);
  await act(async () => { buttons[0]!.click(); });
  assert.deepEqual(view.calls, ['ask:clean:s-cafe']);
  assert.equal(view.container.querySelector('[role="alertdialog"]')?.getAttribute('aria-label'), 'Clean');
  await view.click('Cancel');
  await act(async () => { buttons[1]!.click(); });
  assert.deepEqual(view.calls, ['ask:clean:s-cafe', 'cancel', 'ask:compact:s-cafe']);
  assert.equal(view.container.querySelector('[role="alertdialog"]')?.getAttribute('aria-label'), 'Compact');
});

test('only a dismissed folder with an issued ID offers Move to Trash', async (t) => {
  const view = await renderSheet(t, {
    ...VIEW,
    otherFolders: [
      { id: 'backup-kept', label: 'Backups', kind: 'backups', bytes: 0 },
      { id: 'folder-trash', label: 'Old blog', kind: 'dismissed-site', bytes: 1024 },
      { id: null, label: 'Unidentified site', kind: 'dismissed-site', bytes: null },
    ],
  });
  const rows = [...view.container.querySelectorAll('.storage-sheet__folders li')];
  assert.deepEqual(rows.map((row) => [row.querySelector('span')?.textContent,
    [...row.querySelectorAll('button')].map((button) => button.textContent)]), [
    ['Backups', []], ['Old blog', ['Move to Trash']], ['Unidentified site', []],
  ]);
  await view.click('Move to Trash');
  assert.deepEqual(view.calls, ['ask:trash-folder:folder-trash']);
  assert.equal(view.container.querySelector('[role="alertdialog"]')?.getAttribute('aria-label'), 'Move to Trash');
});

for (const [result, message] of [
  [{ state: 'declined' }, 'Nothing was changed.'],
  [{ state: 'kept', reason: 'in-use' }, 'Kept: it is in use or changed. Nothing was removed.'],
] as const) {
  const { state } = result;
  test(`Storage displays ${state}, refreshes unchanged items, and clears the message on the next request`, async (t) => {
    const calls: unknown[][] = [];
    let listings = 0;
    const bridge: StorageSheetBridge = {
      list: async () => {
        calls.push(['list']);
        return { ...VIEW, sites: [{ ...VIEW.sites[0]!, label: `Bakery revision ${++listings}` }] };
      },
      preview: async (input) => {
        calls.push(['preview', input]);
        return { state: 'ready', confirmationId: 'review-g1', action: 'remove-sign-in', label: 'Unknown website' };
      },
      act: async (input) => { calls.push(['act', input]); return result; },
    };
    const slot = storageSheetSlot({ enabled: true, bridge });
    assert.ok(slot);
    const view = mount({ t, element: createElement(StorageSheet, { ...slot, onClose: () => {} }) });
    await settle();
    assert.equal(view.container.querySelector('.storage-sheet__sites li > span')?.textContent, 'Bakery revision 1');
    await view.click({ el: view.byText({ text: 'Remove sign-in' }) });
    assert.equal(view.container.querySelector('[role="alertdialog"]')?.getAttribute('aria-label'), 'Remove sign-in');
    assert.deepEqual(calls, [['list'], ['preview', { id: 'g1', action: 'remove-sign-in' }]]);
    await view.click({ el: view.byText({ text: 'Confirm' }) });
    assert.equal(view.container.querySelector('[role="status"]')?.textContent, message);
    assert.equal(view.container.querySelector('[role="alertdialog"]'), null);
    assert.equal(view.container.querySelector('.storage-sheet__sites li > span')?.textContent, 'Bakery revision 2');
    assert.match(view.container.querySelector('.storage-sheet__sign-ins')?.textContent ?? '', /Unknown website/);
    assert.deepEqual(calls, [['list'], ['preview', { id: 'g1', action: 'remove-sign-in' }],
      ['act', { confirmationId: 'review-g1' }], ['list']]);
    await view.click({ el: view.byText({ text: 'Remove sign-in' }) });
    assert.equal(view.container.querySelector('[role="status"]'), null, 'the previous outcome is no longer current');
    assert.equal(view.container.querySelector('[role="alertdialog"]')?.getAttribute('aria-label'), 'Remove sign-in');
    assert.deepEqual(calls, [['list'], ['preview', { id: 'g1', action: 'remove-sign-in' }],
      ['act', { confirmationId: 'review-g1' }], ['list'], ['preview', { id: 'g1', action: 'remove-sign-in' }]]);
  });
}
