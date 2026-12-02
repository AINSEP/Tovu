import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileLockTimeoutError } from '@jini-ai/core/contracts/runtime';
import { withFileLock } from '@jini-ai/platform/fs/file-lock';
import { createTovuAgentPluginLock } from '../../lock-diagnostics.js';

// Written before the adapter: recovery's class-only message discarded all holder information.
test('plugin lock timeout names the holder and preserves the original error', async () => {
  const holder = { pid: 4242, hostname: 'build-box', acquiredAt: '2026-12-01T00:00:00Z', token: 'private-token' };
  const error = new FileLockTimeoutError({ lockPath: '/site/staging/.plugin-state-composio.lock', holder, waitedMs: 15000 });
  const messages: string[] = [];
  const lock: typeof withFileLock = async () => { throw error; };
  const observed = createTovuAgentPluginLock({ lock, warn: message => messages.push(message) });
  await assert.rejects(observed({ lockPath: error.lockPath, run: async () => undefined }), thrown => thrown === error);
  assert.match(messages[0]!, /PID 4242.*build-box.*2026-12-01/);
  assert.match(messages[0]!, /plugin-state-composio/);
  assert.equal(messages[0]!.includes(holder.token), false);
});

test('plugin lock adapter preserves the stale recovery and release policy options', async () => {
  const options = { staleMs: Infinity, createParent: true };
  const lock: typeof withFileLock = async (required, optional) => {
    assert.equal(optional, options);
    return required.run({ lockPath: required.lockPath, assertHeld: async () => undefined });
  };
  const observed = createTovuAgentPluginLock({ lock, warn: () => assert.fail('success must not warn') });
  assert.equal(await observed({ lockPath: '/site/lock', run: async () => 42 }, options), 42);
});

test('an unidentified holder is explicitly unknown', async () => {
  const messages: string[] = [];
  const error = new FileLockTimeoutError({ lockPath: '/site/lock', holder: undefined, waitedMs: 15000 });
  const lock: typeof withFileLock = async () => { throw error; };
  await assert.rejects(createTovuAgentPluginLock({ lock, warn: message => messages.push(message) })({
    lockPath: '/site/lock', run: async () => undefined,
  }));
  assert.match(messages[0]!, /holder unknown/);
});

for (const alive of [false, true]) {
  test(`plugin locks reclaim only proven dead holders (alive=${alive})`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tovu-plugin-lock-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const lockPath = path.join(root, '.plugin-state-composio.lock');
    const raw = JSON.stringify({ pid: 4242, hostname: 'fixture', token: 'old', acquiredAt: '2020-01-01' });
    await fs.writeFile(lockPath, raw);
    let elapsed = 0;
    const lock = createTovuAgentPluginLock({ lock: withFileLock, warn: () => undefined });
    const operation = lock({ lockPath, run: async () => 'installed' }, {
      hostname: () => 'fixture', process: { pid: 4243, isAlive: () => alive },
      clock: { nowMs: () => elapsed }, monotonicMs: () => elapsed,
      sleep: () => { elapsed += 1; }, timeoutMs: 10, staleMs: Infinity,
    });
    if (alive) {
      await assert.rejects(operation, FileLockTimeoutError);
      assert.equal(await fs.readFile(lockPath, 'utf8'), raw);
    } else {
      assert.equal(await operation, 'installed');
      await assert.rejects(fs.stat(lockPath), { code: 'ENOENT' });
    }
  });
}

test('plugin lock is released after an install throws', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tovu-plugin-release-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const lockPath = path.join(root, 'lock');
  const lock = createTovuAgentPluginLock({ lock: withFileLock, warn: () => undefined });
  const error = new Error('install failed');
  await assert.rejects(lock({ lockPath, run: async () => { throw error; } }), thrown => thrown === error);
  assert.equal(await lock({ lockPath, run: async () => 'retry succeeds' }), 'retry succeeds');
});
