import { createRecordingReporter } from "@jini-ai/core/errors/testing";
/** Binding S3: main-frame-only IPC, project-only saves, the confirmed legacy import and the start-up settle. */
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createOwnerStoreController, disconnectConfirmation, importConfirmation, registerOwnerStoreIpc, settleLegacyOwnerStore } from './owner-store-ipc.ts';
import { ownerStoreFailure } from './owner-store-cli.ts';
import { OWNER_STORE_CHANNELS, type LegacyImportReport, type OwnerStoreAction, type OwnerStoreData,
  type OwnerStoreReply } from './contracts/owner-store.ts';

type Ports = Parameters<typeof createOwnerStoreController>[0];
type Run = Ports['run'];
const secret = 'private-ipc-token';
const backupPath = path.join(tmpdir(), 'shared.tovu-owner-backup');
const entry = { id: 'key-1', kind: 'vendor' as const, label: 'Mail', provider: 'resend', revision: 2, configured: true, isDefault: true, worksFor: [] };
const putInput = { entry: { id: entry.id, kind: entry.kind, label: entry.label, provider: entry.provider,
  meta: { credentialType: 'vendor' }, payload: { vendorId: 'resend', token: secret }, expectedRevision: 1 } };
const report = (status: LegacyImportReport['items'][number]['status'], applied = false): LegacyImportReport => ({ applied,
  items: [{ id: entry.id, label: entry.label, kind: 'vendor', provider: 'resend', status }], pending: [] });

function reply<A extends OwnerStoreAction>({ action, data }: { action: A; data: OwnerStoreData[A] }): OwnerStoreReply<A> {
  return { version: 1, ok: true, action, data };
}

function fixture(options: { run?: Run; pickBackup?: Ports['pickBackup']; confirmImport?: Ports['confirmImport'] } = {}) {
  const calls: Parameters<Run>[0][] = [];
  const confirmations: LegacyImportReport[] = [];
  const run: Run = async input => {
    calls.push(input);
    if (options.run) return options.run(input);
    const apply = input.action === 'import' && (input.fields as { apply: boolean }).apply;
    const data: OwnerStoreData = { list: { entries: [entry] }, put: { entry }, delete: { removed: true }, status: { legacy: 'none', entries: 0, grants: 0 },
      disconnect: { id: 'oauth', label: 'Mail', sites: ['A'], revision: 2, sourceDigest: 'reviewed', applied: false, status: 'connected', remoteRevocation: 'pending' },
      import: apply ? report('imported', true) : report('new') };
    return { version: 1, ok: true, action: input.action, data: data[input.action] } as OwnerStoreReply<typeof input.action>;
  };
  const controller = createOwnerStoreController({ run, pickBackup: options.pickBackup ?? (async () => backupPath),
    confirmImport: options.confirmImport ?? (async ({ report }) => { confirmations.push(report); return true; }) });
  return { controller, calls, confirmations };
}

// Before: 'S3 all nine channels reject untrusted, null, child and navigated frames before any effect'.
test('S3 all six channels reject untrusted, null, child and navigated frames before any effect', () => {
  const handlers = new Map<string, (event: { senderFrame: { url: string; parent: unknown } | null }, input: unknown) => Promise<OwnerStoreReply>>();
  let executions = 0;
  registerOwnerStoreIpc({ ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn); } },
    allowed: ({ url }) => url === 'file:///sites-home.html',
    controller: { execute: async ({ action }) => { executions++; return ownerStoreFailure({ action, code: 'operation-failed' }); } },
  });
  assert.deepEqual([...handlers.keys()], Object.values(OWNER_STORE_CHANNELS));
  assert.equal(handlers.size, 6);
  for (const handler of handlers.values()) {
    for (const senderFrame of [null, { url: 'https://attacker.test', parent: null }, { url: 'file:///sites-home.html?fake=1', parent: null },
      { url: 'file:///sites-home.html', parent: {} }, { url: 'file:///other.html', parent: null }]) {
      assert.throws(() => handler({ senderFrame }, { payload: secret }), { message: 'Shared keys are only available in the sites home window.' });
    }
  }
  assert.equal(executions, 0);
  void handlers.get(OWNER_STORE_CHANNELS.list)!({ senderFrame: { url: 'file:///sites-home.html', parent: null } }, {});
  assert.equal(executions, 1);
});

// Before: the second loop sent grant {siteId} requests. Grant is gone, so renderer-supplied import
// paths, unknown sources and the removed actions are refused instead.
test('S3 invalid renderer paths/profile/unknown fields, sources and oversize requests never spawn', async () => {
  const f = fixture();
  for (const input of [null, [], false, { userDataDir: '/private' }, { filePath: '/private' }, { action: 'status' }, { entry: { payload: 'é'.repeat(33_000) } },
    { ...putInput, store: 'owner' }]) {
    const result = await f.controller.execute({ action: 'put', input });
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  for (const input of [{ source: 'backup', passphrase: secret, filePath: '/private' }, { source: 'backup' }, { source: 'backup', passphrase: '' },
    { source: 'owner-store', passphrase: secret }, { source: '/arbitrary' }, { source: 'owner-store', apply: true }, {}]) {
    const result = await f.controller.execute({ action: 'import', input });
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  for (const action of ['grant', 'sync', 'revoke', 'export', 'restore', 'delete']) {
    assert.equal((await f.controller.execute({ action: action as OwnerStoreAction, input: {} })).ok, false);
  }
  assert.equal(f.calls.length, 0);
});

// Before: put forwarded `store` exactly as sent; now every save is a project save and is the only call.
test('project saves and listing forward only the project store and never copy, list grants or sync', async () => {
  const f = fixture();
  for (const input of [putInput, { ...putInput, store: 'project' }]) {
    const result = await f.controller.execute({ action: 'put', input });
    assert.equal(result.ok, true);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  const saved = { action: 'put', fields: { store: 'project', entry: putInput.entry } };
  assert.deepEqual(f.calls, [saved, saved]);
  await f.controller.execute({ action: 'list', input: { store: 'project' } });
  await f.controller.execute({ action: 'list', input: {} });
  assert.deepEqual(f.calls.slice(2), [{ action: 'list', fields: { store: 'project' } }, { action: 'list', fields: {} }]);
});

test('project deletion forwards the selected id and reviewed revision in one CLI call', async () => {
  const f = fixture();
  const result = await f.controller.execute({ action: 'delete', input: { id: entry.id, expectedRevision: entry.revision } });
  assert.deepEqual(result, reply({ action: 'delete', data: { removed: true } }));
  assert.deepEqual(f.calls, [{ action: 'delete', fields: { id: entry.id, expectedRevision: entry.revision } }]);
});

// Before: 'S3 denied writes never sync; a grant-read error after put explicitly preserves the committed write'.
test('S3 a refused save returns its fixed failure and makes no further call', async () => {
  const denied = fixture({ run: async input => ownerStoreFailure({ action: input.action, code: 'conflict' }) });
  const result = await denied.controller.execute({ action: 'put', input: putInput });
  assert.ok(!result.ok && result.error.code === 'conflict');
  assert.deepEqual(denied.calls.map(call => call.action), ['put']);
  const thrown = fixture({ run: async () => { throw new Error(secret); } });
  const failure = await thrown.controller.execute({ action: 'put', input: putInput });
  assert.ok(!failure.ok && failure.error.code === 'operation-failed');
  assert.ok(!JSON.stringify(failure).includes(secret));
});

test('import is a dry run first; only a confirmed dry run applies, with the same source fields', async () => {
  const f = fixture();
  const result = await f.controller.execute({ action: 'import', input: { source: 'backup', passphrase: secret } });
  assert.deepEqual(result, reply({ action: 'import', data: report('imported', true) }));
  assert.deepEqual(f.calls, [
    { action: 'import', fields: { source: 'backup', filePath: backupPath, passphrase: secret, apply: false } },
    { action: 'import', fields: { source: 'backup', filePath: backupPath, passphrase: secret, apply: true } },
  ]);
  assert.deepEqual(f.confirmations, [report('new')]);
  const local = fixture({ pickBackup: async () => assert.fail('the owner-store source never opens a picker') });
  assert.equal((await local.controller.execute({ action: 'import', input: { source: 'owner-store' } })).ok, true);
  assert.deepEqual(local.calls.map(call => call.fields), [{ source: 'owner-store', apply: false }, { source: 'owner-store', apply: true }]);
});

test('import: the apply names the confirmed dry run digest, so a source replaced during confirmation is refused', async () => {
  let current = 'digest-reviewed';
  const run: Run = async input => {
    const fields = input.fields as { apply: boolean; expectedDigest?: string };
    if (!fields.apply) return reply({ action: 'import', data: { ...report('new'), sourceDigest: current } }) as never;
    // The CLI recomputes the digest from what it rereads: a mismatch refuses before any write.
    return (fields.expectedDigest === current ? reply({ action: 'import', data: report('imported', true) }) : ownerStoreFailure({ action: 'import', code: 'source-changed' })) as never;
  };
  const replaced = fixture({ run, confirmImport: async () => { current = 'digest-swapped'; return true; } });
  const result = await replaced.controller.execute({ action: 'import', input: { source: 'backup', passphrase: secret } });
  assert.ok(!result.ok && result.error.code === 'source-changed');
  assert.deepEqual(replaced.calls.at(-1)?.fields, { source: 'backup', filePath: backupPath, passphrase: secret, apply: true, expectedDigest: 'digest-reviewed' });
  current = 'digest-reviewed';
  const kept = fixture({ run });
  assert.equal((await kept.controller.execute({ action: 'import', input: { source: 'owner-store' } })).ok, true);
});

// Codex check 2026-10-27: only main binds the apply to the digest; the renderer never receives it.
test('import: replies to the renderer never carry the source digest, while the apply still names it', async () => {
  const withDigest = (data: LegacyImportReport) => reply({ action: 'import', data: { ...data, sourceDigest: 'digest-reviewed' } }) as never;
  const applied = fixture({ run: async input => withDigest((input.fields as { apply: boolean }).apply ? report('imported', true) : report('new')) });
  const result = await applied.controller.execute({ action: 'import', input: { source: 'owner-store' } });
  assert.deepEqual(result, reply({ action: 'import', data: report('imported', true) }));
  assert.deepEqual(applied.calls.at(-1)?.fields, { source: 'owner-store', apply: true, expectedDigest: 'digest-reviewed' });
  const nothingNew = fixture({ run: async () => withDigest(report('conflict')) });
  assert.deepEqual(await nothingNew.controller.execute({ action: 'import', input: { source: 'owner-store' } }), reply({ action: 'import', data: report('conflict') }));
});

test('import: cancelling the confirmation never applies; nothing new or a failed dry run skips the dialog', async () => {
  const cancelled = fixture({ confirmImport: async () => false });
  const result = await cancelled.controller.execute({ action: 'import', input: { source: 'owner-store' } });
  assert.ok(!result.ok && result.error.code === 'cancelled');
  assert.deepEqual(cancelled.calls.map(call => (call.fields as { apply: boolean }).apply), [false]);
  for (const dryRun of [reply({ action: 'import', data: report('already-imported') }), reply({ action: 'import', data: { applied: false, items: [], pending: [] } }),
    ownerStoreFailure({ action: 'import', code: 'recovery-required' })]) {
    const f = fixture({ run: async () => dryRun as never, confirmImport: async () => assert.fail('nothing to confirm') });
    assert.deepEqual(await f.controller.execute({ action: 'import', input: { source: 'owner-store' } }), dryRun);
    assert.equal(f.calls.length, 1);
  }
});

// Before: 'S3 backup dialogs own paths; cancellation/opaque picker errors do not spawn or echo secrets' (export + restore).
test('S3 the backup picker owns the path; cancellation/opaque picker errors do not spawn or echo secrets', async () => {
  const cancelled = fixture({ pickBackup: async () => null });
  const result = await cancelled.controller.execute({ action: 'import', input: { source: 'backup', passphrase: secret } });
  assert.ok(!result.ok && result.error.code === 'cancelled');
  assert.equal(cancelled.calls.length, 0);
  const failed = fixture({ pickBackup: async () => { throw new Error(secret); } });
  const failure = await failed.controller.execute({ action: 'import', input: { source: 'backup', passphrase: secret } });
  assert.equal(failure.ok, false);
  assert.ok(!JSON.stringify(failure).includes(secret));
  assert.equal(failed.calls.length, 0);
});

// Before: 'S3 an open backup dialog does not hold the queue; its CLI call still queues' (export vs syncOnStart).
test('S3 an open backup picker or confirmation does not hold the queue; its CLI calls still queue', async () => {
  let choose!: (filePath: string) => void;
  let confirm!: (yes: boolean) => void;
  let asked!: () => void;
  const picking = new Promise<string>(resolve => { choose = resolve; });
  const confirming = new Promise<void>(resolve => { asked = resolve; });
  const f = fixture({ pickBackup: () => picking, confirmImport: () => { asked(); return new Promise(done => { confirm = done; }); } });
  const importing = f.controller.execute({ action: 'import', input: { source: 'backup', passphrase: secret } });
  assert.equal((await f.controller.execute({ action: 'list', input: {} })).ok, true, 'listing runs while the picker is open');
  choose(path.join(tmpdir(), 'later.tovu-owner-backup'));
  await confirming;
  assert.equal((await f.controller.execute({ action: 'status', input: {} })).ok, true, 'status runs while the confirmation is open');
  confirm(true);
  assert.equal((await importing).ok, true);
  assert.deepEqual(f.calls.map(call => call.action), ['list', 'import', 'status', 'import']);
});

test('the confirmation names what imports, what does not and why, and which sites keep their copies', () => {
  const { message, detail } = importConfirmation({ report: { applied: false, pending: [
    { entryId: 'a', site: '/sites/blog', reason: 'keeps-copy' }, { entryId: 'b', site: '/sites/blog', reason: 'revoked-copy' },
    { entryId: 'a', site: '/sites/shop', reason: 'keeps-copy' }], items: [
    { id: 'a', label: 'Mail', kind: 'vendor', provider: 'resend', status: 'new' },
    { id: 'b', label: 'Assistant', kind: 'site-assistant', provider: null, status: 'unsupported', reason: 'kind' },
    { id: 'c', label: 'Plugin key', kind: 'vendor', provider: 'x', status: 'unsupported', reason: 'owner' },
    { id: 'd', label: 'Deploy', kind: 'vendor', provider: 'vercel', status: 'conflict', reason: 'different-secret' },
    { id: 'e', label: 'Photos', kind: 'media-provider', provider: 's3', status: 'conflict', reason: 'label-taken' },
    { id: 'f', label: 'Same', kind: 'vendor', provider: 'y', status: 'already-imported' }] } });
  assert.equal(message, 'Import 1 key into your project?');
  assert.equal(detail, ['Imports into your project:', '• Mail (resend)', '', 'Not imported:',
    '• Assistant: this kind of key cannot be a project key yet', '• Plugin key (x): it belongs to another app',
    '• Deploy (vercel): a different key already uses its id', '• Photos (s3): another project key already uses its name',
    '', 'Already in your project: 1', '',
    'These sites keep their own copies. To use the project key there, attach it on that site\'s Keys screen:', '• /sites/blog', '• /sites/shop',
    '', 'No site is changed, no default key changes, and the source is never modified.'].join('\n'));
});

test('the confirmation lists an older key the import could not read, next to the key that does import, and tells the person what to do', () => {
  const { message, detail } = importConfirmation({ report: { applied: false, pending: [], items: [
    { id: 'a', label: 'Mail', kind: 'vendor', provider: 'resend', status: 'new' },
    { id: 'g', label: 'Old GitHub', kind: 'source-control', provider: 'github', status: 'unsupported', reason: 'unreadable' }] } });
  assert.equal(message, 'Import 1 key into your project?');
  assert.equal(detail, ['Imports into your project:', '• Mail (resend)', '', 'Not imported:',
    '• Old GitHub (github): it cannot be read here; save a replacement in Shared Keys',
    '', 'No site is changed, no default key changes, and the source is never modified.'].join('\n'));
});

function settleFixture(status: OwnerStoreReply<'status'> | Error) {
  const events: string[] = [];
  const run: Run = async input => {
    events.push(`run:${input.action}`);
    if (status instanceof Error) throw status;
    return status as never;
  };
  return { events, ports: { run, removeFiles: () => { events.push('remove'); }, notify: () => { events.push('notify'); },
    log: ({ message }: { message: string }) => { events.push(`log:${message}`); } } };
}
const statusReply = (legacy: OwnerStoreData['status']['legacy'], count = 0) => reply({ action: 'status', data: { legacy, entries: count, grants: count } });

test('start-up settle: an empty legacy store (0 entries AND 0 grants) is deleted without a notice', async () => {
  const f = settleFixture(statusReply('empty'));
  assert.equal(await settleLegacyOwnerStore(f.ports), 'removed');
  assert.deepEqual(f.events, ['run:status', 'remove']);
});

test('start-up settle: a store holding keys is kept and the import notice shows; settled/none do nothing', async () => {
  const available = settleFixture(statusReply('available', 2));
  assert.equal(await settleLegacyOwnerStore(available.ports), 'available');
  assert.deepEqual(available.events, ['run:status', 'notify']);
  for (const legacy of ['settled', 'none'] as const) {
    const f = settleFixture(statusReply(legacy, legacy === 'settled' ? 1 : 0));
    assert.equal(await settleLegacyOwnerStore(f.ports), legacy);
    assert.deepEqual(f.events, ['run:status']);
  }
});

test('start-up settle: a failed or thrown status keeps every file, shows nothing and only logs', async () => {
  const refused = settleFixture(ownerStoreFailure({ action: 'status', code: 'recovery-required' }));
  assert.equal(await settleLegacyOwnerStore(refused.ports), 'failed');
  assert.deepEqual(refused.events, ['run:status', 'log:tovu desktop: the older shared-key store could not be checked; it was left in place.']);
  const failure = Object.assign(new Error('boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET'), { code: 'EACCES' });
  const f = settleFixture(failure);
  assert.equal(await settleLegacyOwnerStore(f.ports), 'failed');
  assert.equal(f.events.length, 2);
  assert.match(f.events[1] ?? '', /older shared-key store could not be checked; it was left in place/);
  assert.match(f.events[1] ?? '', /Error/);
  assert.match(f.events[1] ?? '', /EACCES/);
  assert.match(f.events[1] ?? '', /boom/, "the log says what went wrong, not only the error class");
  assert.doesNotMatch(f.events[1] ?? '', /SECRETSECRETSECRETSECRET/);
});

test('global disconnect requires native approval and binds apply to the reviewed revision and grant digest', async () => {
  const calls: Parameters<Run>[0][] = [];
  const reviewed = { id: 'oauth', label: 'Mail', sites: ['A', 'B'], revision: 2, sourceDigest: 'reviewed-sites', applied: false, status: 'connected', remoteRevocation: 'pending' as const };
  const run: Run = async input => {
    calls.push(input);
    return { version: 1, ok: true, action: input.action, data: { ...reviewed, applied: (input.fields as { apply: boolean }).apply } } as OwnerStoreReply<typeof input.action>;
  };
  let allow = false;
  const controller = createOwnerStoreController({ run, pickBackup: async () => null, confirmImport: async () => false,
    confirmDisconnect: async ({ report }) => {
      assert.deepEqual(report.sites, ['A', 'B']);
      const text = disconnectConfirmation({ report });
      assert.match(text.message, /every site on this Mac/);
      assert.match(text.detail, /Independent local connections remain connected/);
      return allow;
    } });
  const input = { id: 'oauth', expectedRevision: 2 };
  const cancelled = await controller.execute({ action: 'disconnect', input });
  assert.ok(!cancelled.ok && cancelled.error.code === 'cancelled');
  assert.equal(calls.length, 1);
  assert.equal((calls[0]!.fields as { apply: boolean }).apply, false);
  allow = true;
  const applied = await controller.execute({ action: 'disconnect', input });
  assert.equal(applied.ok, true);
  assert.deepEqual(calls.at(-1), { action: 'disconnect', fields: { ...input, apply: true, expectedDigest: 'reviewed-sites' } });
  assert.equal(JSON.stringify(applied).includes('reviewed-sites'), false);
  const count = calls.length;
  for (const forged of [{ ...input, apply: true }, { ...input, expectedDigest: 'forged' }, { ...input, siteId: 'other' }, { ...input, expectedRevision: -1 }]) {
    assert.equal((await controller.execute({ action: 'disconnect', input: forged })).ok, false);
  }
  assert.equal(calls.length, count);
});

test('a failed reviewed disconnect returns the apply refusal and does not run any further write', async () => {
  const calls: Parameters<Run>[0][] = [];
  const review = { id: 'oauth', label: 'Mail', sites: ['Catalog'], revision: 5, sourceDigest: 'canonical-review',
    applied: false, status: 'connected', remoteRevocation: 'pending' as const };
  const approved: unknown[] = [];
  const refusal = { version: 1, ok: false, action: 'disconnect', error: {
    code: 'source-changed', message: 'The import source changed after it was reviewed. Run the import again.',
  } } as const;
  const run: Run = async (input) => {
    calls.push(input);
    assert.equal(input.action, 'disconnect');
    return (calls.length === 1
      ? { version: 1, ok: true, action: 'disconnect', data: review }
      : refusal) as OwnerStoreReply<typeof input.action>;
  };
  const controller = createOwnerStoreController({
    run, pickBackup: async () => null, confirmImport: async () => false,
    confirmDisconnect: async ({ report }) => { approved.push(report); return true; },
  });
  assert.deepEqual(await controller.execute({ action: 'disconnect', input: { id: 'oauth', expectedRevision: 5 } }), refusal);
  assert.deepEqual(approved, [review]);
  assert.deepEqual(calls, [
    { action: 'disconnect', fields: { id: 'oauth', expectedRevision: 5, apply: false } },
    { action: 'disconnect', fields: { id: 'oauth', expectedRevision: 5, apply: true, expectedDigest: 'canonical-review' } },
  ]);
});

test('a refused disconnect review is returned as is: nothing is confirmed and nothing is applied', async () => {
  const calls: Parameters<Run>[0][] = [];
  const asked: unknown[] = [];
  const refusal = { version: 1, ok: false, action: 'disconnect', error: { code: 'not-found', message: 'That shared connection no longer exists.' } } as const;
  const controller = createOwnerStoreController({
    run: async (input) => { calls.push(input); return refusal as OwnerStoreReply<typeof input.action>; },
    pickBackup: async () => null, confirmImport: async () => false,
    confirmDisconnect: async ({ report }) => { asked.push(report); return true; },
  });
  assert.deepEqual(await controller.execute({ action: 'disconnect', input: { id: 'oauth', expectedRevision: 3 } }), refusal);
  assert.deepEqual(asked, []);
  assert.deepEqual(calls, [{ action: 'disconnect', fields: { id: 'oauth', expectedRevision: 3, apply: false } }]);
});

test('the import confirmation counts several keys in the plural and adds no empty sections', () => {
  const { message, detail } = importConfirmation({ report: { applied: false, pending: [], items: [
    { id: 'a', label: 'Mail', kind: 'vendor', provider: 'resend', status: 'new' },
    { id: 'b', label: 'Assistant', kind: 'site-assistant', provider: null, status: 'new' }] } });
  assert.equal(message, 'Import 2 keys into your project?');
  assert.equal(detail, ['Imports into your project:', '• Mail (resend)', '• Assistant', '',
    'No site is changed, no default key changes, and the source is never modified.'].join('\n'));
});

test('the disconnect confirmation says so when no site uses the shared connection', () => {
  const { detail } = disconnectConfirmation({ report: { id: 'oauth', label: 'Calendar', sites: [], revision: 1, sourceDigest: 'none',
    applied: false, status: 'connected', remoteRevocation: 'pending' } });
  assert.equal(detail.split('\n\n').slice(0, 2).join('\n\n'), 'Calendar\n\nNo sites currently use this shared connection.');
});

test("rejected import and disconnect join the canonical reporter without poisoning the next operation", async () => {
  const ids = ["ERR-0000-0000-0000-0001", "ERR-0000-0000-0000-0002"];
  const { reporter, reports } = createRecordingReporter({ ids, iso: "2026-11-28T00:00:00Z" });
  const controller = createOwnerStoreController({
    reporter, pickBackup: async () => backupPath, confirmImport: async () => true,
    run: async ({ action }) => {
      if (action !== "status") throw new Error(secret);
      return { version: 1, ok: true, action, data: { legacy: "none", entries: 0, grants: 0 } } as OwnerStoreReply<typeof action>;
    },
  });
  const imported = await controller.execute({ action: "import", input: { source: "backup", passphrase: secret } });
  const disconnected = await controller.execute({ action: "disconnect", input: { id: "oauth", expectedRevision: 2 } });
  for (const [i, result] of [imported, disconnected].entries()) {
    assert.equal(result.ok, false);
    if (result.ok) assert.fail("fault must return operation-failed");
    assert.equal(result.error.code, "operation-failed");
    assert.equal(result.error.errorId, ids[i]);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
    assert.equal(reports[i]?.context.incidentId, ids[i]);
  }
  assert.equal((await controller.execute({ action: "status", input: {} })).ok, true);
  assert.equal(reports.length, 2);
});
