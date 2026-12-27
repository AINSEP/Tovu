import assert from 'node:assert/strict';
import test from 'node:test';
import { keepCrashDumpsLocally, type CrashReporter } from './local-crash-dumps.ts';

const sharing = { submitURL: 'https://fake.example.test/upload', globalExtra: {}, uploadToServer: true, compress: true };

function fixture() {
  const starts: Parameters<CrashReporter['start']>[0][] = [], uploads: boolean[] = [];
  const crashReporter: CrashReporter = { start: options => { starts.push(options); }, setUploadToServer: value => { uploads.push(value); } };
  return { crashReporter, starts, uploads };
}

test('a launch whose boot starts no reporter keeps dumps on this computer, with an address that cannot resolve', async () => {
  const f = fixture();
  await keepCrashDumpsLocally({ crashReporter: f.crashReporter, boot: async () => {} });
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0]!.uploadToServer, false);
  assert.equal(new URL(f.starts[0]!.submitURL).hostname.endsWith('.invalid'), true);
  assert.deepEqual(f.starts[0]!.globalExtra, {});
  assert.deepEqual(f.uploads, []);
});

test('a launch that shares crashes starts only its own reporter, and switch-off still reaches Electron', async () => {
  const f = fixture();
  await keepCrashDumpsLocally({ crashReporter: f.crashReporter, boot: async ({ crashReporter }) => {
    crashReporter.start(sharing);
    crashReporter.setUploadToServer(false);
  } });
  assert.deepEqual(f.starts, [sharing]);
  assert.deepEqual(f.uploads, [false]);
});

test('a sharing reporter that fails to start, and a boot that throws afterwards, still leave local dumps on', async () => {
  const f = fixture();
  let attempts = 0;
  const crashReporter: CrashReporter = { ...f.crashReporter, start: options => {
    if (attempts++ === 0) throw new Error('sharing start failed');
    f.starts.push(options);
  } };
  await assert.rejects(keepCrashDumpsLocally({ crashReporter, boot: async ({ crashReporter }) => {
    assert.throws(() => crashReporter.start(sharing), /sharing start failed/);
    throw new Error('later boot step failed');
  } }), /later boot step failed/);
  assert.deepEqual(f.starts.map(start => start.uploadToServer), [false]);
});

test('a local reporter that cannot start is logged and never fails the launch', async () => {
  const warnings: string[] = [];
  const crashReporter: CrashReporter = { start: () => { throw new Error('no crashpad here'); }, setUploadToServer: () => {} };
  await keepCrashDumpsLocally({ crashReporter, boot: async () => {} }, { warn: message => warnings.push(message) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /local crash dumps are unavailable/);
  assert.match(warnings[0]!, /no crashpad here/);
});
