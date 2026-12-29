import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { SharedKeys, SharedKeysLauncher } from './SharedKeys.js';
import { installDom, settle } from './dom-hook-harness.js';
import type { OwnerStoreBridge, OwnerStoreEntry, OwnerStoreInput } from '../contracts/owner-store.js';

// The direct tsx test command uses classic JSX; Vite supplies the automatic runtime in production.
Object.assign(globalThis, { React });

const entry: OwnerStoreEntry = { id: 'saved-a', kind: 'vendor', label: 'Deployment key', provider: 'hosting',
  configured: true, revision: 7, isDefault: false, worksFor: ['hosting'] };

/** Native dialog capability is supplied by Electron in production; jsdom receives a DOM fake. */
function mount(t: { after: (run: () => void) => void }, bridge: OwnerStoreBridge | undefined) {
  const dom = installDom();
  const priorFormData = globalThis.FormData;
  const prototype = dom.HTMLDialogElement.prototype;
  const showModal = prototype.showModal;
  const close = prototype.close;
  prototype.showModal = function () { this.open = true; };
  prototype.close = function () { this.open = false; };
  globalThis.FormData = dom.FormData;
  const host = dom.document.body.appendChild(dom.document.createElement('div'));
  const root = createRoot(host);
  act(() => root.render(createElement(SharedKeys, { bridge, onClose: () => {} })));
  t.after(() => {
    act(() => root.unmount()); host.remove();
    prototype.showModal = showModal; prototype.close = close; globalThis.FormData = priorFormData;
  });
  return { host, dom };
}

test('new vendor save is unattached, clears its password input and never renders the secret', async t => {
  let saved: OwnerStoreInput['put'] | undefined;
  let inventory: OwnerStoreEntry[] = [];
  const bridge = {
    list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: inventory } }),
    put: async (input: OwnerStoreInput['put']) => { saved = input; inventory = [entry]; return { version: 1, ok: true, action: 'put', data: { entry } }; },
    import: async () => assert.fail('saving must never import'),
  } as unknown as OwnerStoreBridge;
  const { host, dom } = mount(t, bridge); await settle();
  const form = host.querySelector<HTMLFormElement>('form')!;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  field('label').value = 'Deployment key'; field('provider').value = 'hosting';
  const secret = ['fixture', 'private', String(123)].join('-'); field('token').value = secret;
  act(() => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); });
  assert.equal(field('token').value, ''); await settle();
  assert.deepEqual(saved, { store: 'project', entry: { kind: 'vendor', label: 'Deployment key', provider: 'hosting', expectedRevision: null,
    meta: { credentialType: 'vendor', worksFor: ['hosting'] }, payload: { vendorId: 'hosting', token: secret } } });
  assert.equal(host.innerHTML.includes(secret), false);
  assert.ok(host.textContent!.includes('Saved — site usage unavailable'));
  assert.equal(host.textContent!.includes('used by every site'), false);
  // Before: the third fieldset (restore) stayed enabled; the one import fieldset replaces export/restore.
  const fieldsets = host.querySelectorAll<HTMLFieldSetElement>('fieldset');
  assert.equal(fieldsets.length, 2);
  assert.equal(fieldsets[1]!.disabled, false, 'an import is offered whatever the project holds; the CLI plans it');
});

// Before: 'legacy restore with project keys delegates the empty-owner-store check to the CLI'. Restore
// is gone; the backup import sends only its source and passphrase, and refusals use fixed copy.
test('backup import sends only the source and passphrase, clears it, and shows fixed feedback', async t => {
  const calls: unknown[] = [];
  let refuse = false;
  const bridge = {
    list: async (input: unknown) => {
      assert.deepEqual(input, { store: 'project' });
      return { version: 1, ok: true, action: 'list', data: { entries: [entry] } };
    },
    import: async (input: OwnerStoreInput['import'], options: unknown) => {
      calls.push({ input, options });
      return refuse
        ? { version: 1, ok: false, action: 'import', error: { code: 'invalid-backup', message: (input as { passphrase: string }).passphrase } }
        : { version: 1, ok: true, action: 'import', data: { applied: true, pending: [],
          items: [{ id: 'k', label: 'Mail', kind: 'vendor', provider: 'resend', status: 'imported' }] } };
    },
  } as unknown as OwnerStoreBridge;
  const { host, dom } = mount(t, bridge); await settle();
  const form = [...host.querySelectorAll<HTMLFormElement>('form')].find(form =>
    form.querySelector('h3')?.textContent === 'Import older shared keys')!;
  const passphrase = ['fixture', 'import', String(246)].join('-');
  for (const refused of [false, true]) {
    refuse = refused;
    assert.equal(form.querySelector('fieldset')!.disabled, false);
    (form.elements.namedItem('passphrase') as HTMLInputElement).value = passphrase;
    act(() => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal((form.elements.namedItem('passphrase') as HTMLInputElement).value, '');
    await settle();
    assert.equal(host.innerHTML.includes(passphrase), false);
    if (!refused) assert.equal(host.querySelector('[role="status"]')!.textContent, 'Imported 1 key.');
  }
  const sent = { input: { source: 'backup', passphrase }, options: {} };
  assert.deepEqual(calls, [sent, sent]);
  assert.equal(host.querySelector('[role="status"]')!.textContent, '');
  assert.equal(host.querySelector('[role="alert"]')!.textContent, 'Check the encrypted backup and passphrase.');
});

// Before: 'replace carries the displayed revision and export/restore send only passphrases'.
test('replace carries the displayed revision; importing from this computer sends only the source', async t => {
  const calls: unknown[] = [];
  let inventory = [entry];
  const bridge = {
    list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: inventory } }),
    put: async (input: OwnerStoreInput['put']) => { calls.push(input); return { version: 1, ok: true, action: 'put', data: { entry } }; },
    import: async (input: OwnerStoreInput['import']) => { calls.push(input); return { version: 1, ok: true, action: 'import', data: { applied: false, items: [], pending: [] } }; },
  } as unknown as OwnerStoreBridge;
  const { host, dom } = mount(t, bridge); await settle();
  const replace = [...host.querySelectorAll('button')].find(button => button.textContent === 'Replace key')!;
  act(() => replace.click());
  const form = host.querySelector<HTMLFormElement>('article form')!;
  (form.elements.namedItem('token') as HTMLInputElement).value = ['replacement', String(456)].join('-');
  act(() => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); }); await settle();
  assert.equal((calls[0] as OwnerStoreInput['put']).entry.id, entry.id);
  assert.equal((calls[0] as OwnerStoreInput['put']).entry.expectedRevision, 7);
  inventory = [];
  act(() => [...host.querySelectorAll('button')].find(button => button.textContent === 'Refresh')!.click()); await settle();
  act(() => [...host.querySelectorAll('button')].find(button => button.textContent === 'Import from this computer')!.click()); await settle();
  assert.deepEqual(calls.slice(1), [{ source: 'owner-store' }]);
  assert.equal(host.querySelector('[role="status"]')!.textContent, 'Nothing new to import.');
});


for (const kind of ['custom', 'api-connection'] as const) {
  test(`Shared Keys offers replacement and unused delete for ${kind}`, async t => {
    const saved = { ...entry, kind, provider: null, id: kind === 'api-connection' ? 'plugin-state:obs:provider.config' : 'custom-key' };
    const calls: unknown[] = [];
    const bridge = {
      list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: [saved] } }),
      put: async (input: unknown) => { calls.push(input); return { version: 1, ok: true, action: 'put', data: { entry: saved } }; },
      delete: async (input: unknown) => { calls.push(input); return { version: 1, ok: true, action: 'delete', data: { removed: true } }; },
    } as unknown as OwnerStoreBridge;
    const { host, dom } = mount(t, bridge); await settle();
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Replace key')!.click());
    const form = host.querySelector<HTMLFormElement>('article form')!;
    const input = form.elements.namedItem(kind === 'api-connection' ? 'secrets' : 'token') as HTMLInputElement;
    input.value = kind === 'api-connection' ? JSON.stringify({ token: 'new-fixture-value' }) : 'new-fixture-value';
    act(() => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(input.value, ''); await settle();
    assert.equal((calls[0] as OwnerStoreInput['put']).entry.kind, kind);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Delete unused key')!.click());
    await settle();
    assert.deepEqual(calls[1], { id: saved.id, expectedRevision: saved.revision });
    assert.equal(host.innerHTML.includes('new-fixture-value'), false);
  });
}

test('shared OAuth row offers owner disconnect with metadata only and never a secret replacement form', async t => {
  const shared: OwnerStoreEntry = { ...entry, id: 'shared-oauth', kind: 'api-connection', sharedOAuth: true, status: 'connected', usedBy: ['A', 'B'] };
  const calls: OwnerStoreInput['disconnect'][] = [];
  const bridge = {
    list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: [shared] } }),
    disconnect: async (input: OwnerStoreInput['disconnect']) => { calls.push(input); return { version: 1, ok: true, action: 'disconnect',
      data: { id: shared.id, label: shared.label, sites: ['A', 'B'], revision: 8, applied: true, status: 'revocation-pending', remoteRevocation: 'pending' } }; },
    put: async () => assert.fail('OAuth row cannot be replaced by entering a token'),
    delete: async () => assert.fail('OAuth row must disconnect through lifecycle'),
  } as unknown as OwnerStoreBridge;
  const { host, dom } = mount(t, bridge); await settle();
  const row = host.querySelector('article')!;
  assert.match(row.textContent!, /A, B/);
  assert.equal(row.querySelector('form'), null);
  assert.equal(row.textContent!.includes('Delete unused key'), false);
  const disconnect = [...row.querySelectorAll('button')].find(button => button.textContent!.includes('Disconnect this shared connection'))!;
  assert.ok(disconnect);
  act(() => disconnect.dispatchEvent(new dom.MouseEvent('click', { bubbles: true })));
  await settle();
  assert.deepEqual(calls, [{ id: shared.id, expectedRevision: shared.revision }]);
  assert.match(host.textContent!, /Stopped on every site on this Mac/);
  assert.match(host.textContent!, /Provider revocation has not been confirmed/);
  assert.match(host.textContent!, /Independent local connections remain connected/);
});

test('provider replacement refuses non-text secrets, then clears a valid draft before saving only its secret fields', async (t) => {
  const provider = { ...entry, kind: 'api-connection' as const, label: 'Payments connection' };
  const sent: OwnerStoreInput['put'][] = [];
  const bridge = {
    list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: [provider] } }),
    put: async (input: OwnerStoreInput['put']) => {
      sent.push(input);
      return { version: 1, ok: true, action: 'put', data: { entry: provider } };
    },
  } as unknown as OwnerStoreBridge;
  const { host, dom } = mount(t, bridge);
  await settle();
  const row = [...host.querySelectorAll('article')].find((item) => item.querySelector('h3')?.textContent === 'Payments connection');
  const replace = [...(row?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'Replace key');
  assert.ok(replace);
  act(() => replace.click());
  const field = row?.querySelector<HTMLInputElement>('input[name="secrets"]');
  const form = field?.form;
  assert.ok(field && form);
  const submit = () => act(() => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); });
  field.value = '{"apiKey":123}';
  submit();
  assert.equal(field.validationMessage, 'Enter a JSON object with secret field names and their new text values.');
  assert.deepEqual(sent, []);
  // Typing again clears the refusal, so the browser does not block the corrected submit.
  act(() => { field.dispatchEvent(new dom.Event('input', { bubbles: true })); });
  assert.equal(field.validationMessage, '');

  field.value = '{"apiKey":"fixture-payment-secret"}';
  submit();
  assert.equal(field.value, '');
  assert.equal(field.validationMessage, '');
  await settle();
  assert.deepEqual(sent, [{ store: 'project', entry: {
    id: 'saved-a', kind: 'api-connection', label: 'Payments connection', provider: 'hosting', expectedRevision: 7,
    meta: {}, payload: { secrets: { apiKey: 'fixture-payment-secret' } },
  } }]);
  assert.equal(host.querySelector('[role="status"]')?.textContent, 'Saved to your project. Site usage is unavailable in this version.');
  assert.doesNotMatch(host.textContent ?? '', /fixture-payment-secret/);
});

test('the sites-home launcher opens the dialog on the preload bridge and Close unmounts it', async t => {
  const dom = installDom();
  const prototype = dom.HTMLDialogElement.prototype;
  const showModal = prototype.showModal;
  const close = prototype.close;
  const modal: string[] = [];
  prototype.showModal = function () { this.open = true; modal.push('show'); };
  prototype.close = function () { this.open = false; modal.push('close'); };
  const listed: unknown[] = [];
  const bridge = { list: async (input: unknown) => { listed.push(input); return { version: 1, ok: true, action: 'list', data: { entries: [entry] } }; } } as unknown as OwnerStoreBridge;
  const priorBridge = dom.tovuOwnerStore;
  dom.tovuOwnerStore = bridge;
  const host = dom.document.body.appendChild(dom.document.createElement('div'));
  const root = createRoot(host);
  t.after(() => {
    act(() => root.unmount()); host.remove();
    prototype.showModal = showModal; prototype.close = close; dom.tovuOwnerStore = priorBridge;
  });
  act(() => root.render(createElement(SharedKeysLauncher)));
  const launcher = host.querySelector<HTMLButtonElement>('button[aria-label="Shared keys"]')!;
  assert.equal(launcher.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(host.querySelector('dialog'), null);
  act(() => launcher.click()); await settle();
  assert.equal(host.querySelector('dialog')!.open, true);
  assert.deepEqual(modal, ['show']);
  assert.equal(listed.length, 1);
  assert.ok(host.textContent!.includes('Deployment key'));
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Close')!.click());
  assert.equal(host.querySelector('dialog'), null);
  assert.deepEqual(modal, ['show', 'close']);
});

test('Cancel replacement withdraws the replacement form without saving anything', async t => {
  const bridge = {
    list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: [entry] } }),
    put: async () => assert.fail('cancelling a replacement must not save'),
  } as unknown as OwnerStoreBridge;
  const { host } = mount(t, bridge); await settle();
  const toggle = () => [...host.querySelectorAll<HTMLButtonElement>('article button')].find(b => /Replace key|Cancel replacement/.test(b.textContent!))!;
  act(() => toggle().click());
  assert.equal(toggle().textContent, 'Cancel replacement');
  assert.notEqual(host.querySelector('article form'), null);
  act(() => toggle().click());
  assert.equal(toggle().textContent, 'Replace key');
  assert.equal(host.querySelector('article form'), null);
});

test('shared OAuth rows name a pending revocation, an unknown status and no granted sites, and stay inert without a disconnect bridge', async t => {
  const pending: OwnerStoreEntry = { ...entry, id: 'pending', label: 'Pending', kind: 'api-connection', sharedOAuth: true, status: 'revocation-pending', usedBy: [] };
  const unknown: OwnerStoreEntry = { ...entry, id: 'unknown', label: 'Unknown', kind: 'api-connection', sharedOAuth: true };
  const bridge = {
    list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: [pending, unknown] } }),
  } as unknown as OwnerStoreBridge;
  const { host } = mount(t, bridge); await settle();
  const [pendingRow, unknownRow] = [...host.querySelectorAll('article')];
  assert.equal(pendingRow!.querySelector('p')!.textContent, 'Shared connection · Stopped here; provider revocation pending · No sites');
  assert.equal(pendingRow!.querySelector('button')!.textContent, 'Retry disconnect everywhere');
  assert.equal(pendingRow!.querySelector('button')!.disabled, true);
  assert.equal(unknownRow!.querySelector('p')!.textContent, 'Shared connection · Status unavailable · No sites');
  assert.equal(unknownRow!.querySelector('button')!.textContent, 'Disconnect this shared connection from every site on this Mac');
});

test('without the owner-store preload the dialog says shared keys are unavailable', async t => {
  const dom = installDom();
  const priorBridge = dom.tovuOwnerStore;
  dom.tovuOwnerStore = undefined;
  t.after(() => { dom.tovuOwnerStore = priorBridge; });
  const { host } = mount(t, undefined); await settle();
  assert.equal(host.querySelector('[role="alert"]')!.textContent, 'Shared keys are unavailable. Update or restart the desktop app.');
});

test('every saved key row names its own buttons, so no two rows share an accessible name', async t => {
  const second: OwnerStoreEntry = { ...entry, id: 'saved-b', label: 'Mail key', provider: 'resend' };
  const oauth: OwnerStoreEntry = { ...entry, id: 'oauth', label: 'Cloud login', kind: 'api-connection', sharedOAuth: true, status: 'connected', usedBy: ['A'] };
  const bridge = {
    list: async () => ({ version: 1, ok: true, action: 'list', data: { entries: [entry, second, oauth] } }),
  } as unknown as OwnerStoreBridge;
  const { host, dom } = mount(t, bridge); await settle();
  const names = () => [...host.querySelectorAll<HTMLElement>('article button')].map(button => button.getAttribute('aria-label'));
  assert.deepEqual(names(), [
    'Replace key: Deployment key', 'Delete unused key: Deployment key',
    'Replace key: Mail key', 'Delete unused key: Mail key',
    'Disconnect this shared connection from every site on this Mac: Cloud login',
  ]);
  // The visible words stay as they were; only the accessible name gains the row.
  assert.deepEqual([...host.querySelectorAll('article button')].map(button => button.textContent), [
    'Replace key', 'Delete unused key', 'Replace key', 'Delete unused key', 'Disconnect this shared connection from every site on this Mac',
  ]);
  const toggle = host.querySelectorAll<HTMLButtonElement>('article')[1]!.querySelector('button')!;
  act(() => toggle.dispatchEvent(new dom.MouseEvent('click', { bubbles: true })));
  assert.deepEqual(names().slice(2, 5), ['Cancel replacement: Mail key', 'Replace key: Mail key', 'Delete unused key: Mail key'],
    'the open replacement form submits under its own key name, apart from the toggle that now cancels');
  assert.equal(new Set(names()).size, names().length, 'no two buttons share a name');
});
