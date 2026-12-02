import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { focusVisibility } from './main/updates/product-telemetry-boot.ts';
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import type { TrackerErrorContext } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { createDesktopResources } from './desktop-resources.ts';
import { projectMemoryProcesses, startProductMemoryTelemetry } from './product-memory-telemetry.ts';
import type { ProductConsent } from '../../website/src/server/runtime/composition/product-telemetry.ts';
import { startVisibleInterval } from '@jini-ai/ui/visible-interval';

const MB = 1_000_000, MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
function fixture() {
  let at = 0, reads = 0, rssMb = 1000, cancelled = 0, cadence = 0;
  let consent: ProductConsent = { crashes: true, usage: true, installationId: 'FAKE_INSTALL' };
  const metrics: unknown[] = [], errors: { error: Error; context?: TrackerErrorContext }[] = [];
  const monitor = createDesktopResources({ desktopPid: 1, platform: 'win32', now: () => at,
    samplePrivateMemory: undefined,
    totalMem: () => 8_000_000_000, openSites: () => [{ id: 'C:\\private\\site-name', pid: 10 }],
    listUsage: async () => { reads++; return [
      { pid: 1, ppid: 0, name: 'Tovu', rssBytes: 100 * MB, cpuSeconds: 0 },
      { pid: 2, ppid: 1, name: 'PRIVATE_RENDERER_NAME', rssBytes: rssMb * MB, cpuSeconds: 0 },
      { pid: 3, ppid: 1, name: 'Electron Helper', rssBytes: 200 * MB, cpuSeconds: 0 },
      { pid: 10, ppid: 1, name: 'Tovu', rssBytes: 300 * MB, cpuSeconds: 0 },
      { pid: 11, ppid: 10, name: 'Tovu', rssBytes: 400 * MB, cpuSeconds: 0 },
    ]; },
  });
  const memory = startProductMemoryTelemetry({ monitor, desktopPid: 1, readConsent: () => consent,
    rendererPids: () => new Set([2, 3]), heapUsedBytes: () => 25.6 * MB, uptime: () => at / 1000,
    tracker: { ...createNoopTracker({}), capture() { assert.fail('memory uses metrics'); },
      metric: (input, options) => { metrics.push({ input, options }); }, error: ({ error }, { context } = {}) => { errors.push({ error, context }); } },
  }, { now: () => at, schedule: ({ ms }) => { cadence = ms; return () => { cancelled++; }; } });
  return { memory, monitor, metrics, errors, at: (next: number) => { at = next; }, rss: (value: number) => { rssMb = value; },
    consent: (next: ProductConsent) => { consent = next; }, reads: () => reads, cancelled: () => cancelled, cadence: () => cadence };
}

test('one default-five-minute sample aggregates all kinds and reuses the Resources UI cache; no paths, names or pids', async () => {
  const f = fixture();
  assert.equal(f.cadence(), 5 * MINUTE);
  const snapshot = await f.monitor.get({ panelOpen: true });
  const local = projectMemoryProcesses({ snapshot, desktopPid: 1, rendererPids: new Set([2, 3]), heapUsedBytes: 25.6 * MB });
  assert.deepEqual(local.map(row => [row.id, row.kind]), [[1, 'main'], [2, 'renderer'], [3, 'renderer'], [10, 'server'], [11, 'daemon']]);
  await f.memory.tick();
  assert.equal(f.reads(), 1, 'the UI and telemetry must share the same OS sample');
  const gauge = (name: string, value: number, unit: string, process: string) => ({ input: { name, value }, options: { kind: 'gauge', unit, attributes: { process } } });
  assert.deepEqual(f.metrics, [
    gauge('process.memory.rss', 100 * MB, 'By', 'main'), gauge('process.count', 1, '{process}', 'main'),
    gauge('process.memory.heap_used', 26 * MB, 'By', 'main'),
    gauge('process.memory.rss', 1200 * MB, 'By', 'renderer'), gauge('process.count', 2, '{process}', 'renderer'),
    gauge('process.memory.rss', 300 * MB, 'By', 'server'), gauge('process.count', 1, '{process}', 'server'),
    gauge('process.memory.rss', 400 * MB, 'By', 'daemon'), gauge('process.count', 1, '{process}', 'daemon'),
    gauge('process.uptime', 0, 's', 'main'),
  ]);
  assert.deepEqual(f.errors, []);
  for (const privateText of ['PRIVATE_RENDERER_NAME', 'private', 'site-name', 'pid', 'siteId', 'installationId']) assert.equal(JSON.stringify(f.metrics).includes(privateText), false);
  f.memory.dispose(); assert.equal(f.cancelled(), 1);
});

test('host visibility scheduling pauses memory sampling while inactive and disposes its subscriptions', async () => {
  const f = fixture();
  const snapshot = await f.monitor.get({ panelOpen: false });
  f.memory.dispose();
  let visible = false, reads = 0, cadence = 0;
  const app = new EventEmitter(), timers = new Map<number, () => void>();
  const visibility = focusVisibility({ app, windows: { getFocusedWindow: () => visible ? app : null } });
  const setVisible = (next: boolean) => { visible = next; app.emit(next ? 'browser-window-focus' : 'browser-window-blur'); };
  const memory = startProductMemoryTelemetry({
    monitor: { get: async () => { reads++; return snapshot; } }, tracker: createNoopTracker({}),
    readConsent: () => ({ crashes: true, usage: true, installationId: 'FAKE_INSTALL' }),
    desktopPid: 1, rendererPids: () => new Set([2]), heapUsedBytes: () => 0, uptime: () => 0,
  }, { schedule: ({ tick, ms }) => startVisibleInterval({ tick, periodMs: ms }, { doc: visibility, timers: {
    setInterval: ({ callback, ms }) => { timers.set(1, callback); cadence = ms; return 1; },
    clearInterval: ({ handle }) => { assert.equal(handle, 1); assert.equal(timers.delete(1), true); },
  } }) });
  assert.equal(timers.size, 0);
  assert.equal(reads, 0);
  setVisible(true);
  assert.equal(reads, 1);
  await memory.tick();
  assert.equal(cadence, 5 * MINUTE);
  assert.equal(timers.size, 1);
  timers.get(1)!();
  assert.equal(reads, 2);
  await memory.tick();
  setVisible(false);
  assert.equal(timers.size, 0);
  assert.equal(reads, 2);
  setVisible(true);
  assert.equal(reads, 3);
  await memory.tick();
  memory.dispose();
  assert.equal(timers.size, 0);
  assert.equal(app.listenerCount('browser-window-focus'), 0);
  assert.equal(app.listenerCount('browser-window-blur'), 0);
  await memory.tick();
  assert.equal(reads, 3);
});

test('consent off sends nothing and does not request an OS sample; usage and diagnostics are independent', async () => {
  const f = fixture(); f.rss(2400);
  f.consent({ crashes: false, usage: false, installationId: null });
  await f.memory.tick(); assert.equal(f.reads(), 0); assert.deepEqual(f.metrics, []); assert.equal(f.errors.length, 0);
  f.consent({ crashes: false, usage: true, installationId: 'FAKE_INSTALL' });
  await f.memory.tick(); assert.equal(f.metrics.length, 10); assert.equal(f.errors.length, 0);
  f.consent({ crashes: true, usage: false, installationId: 'FAKE_INSTALL' });
  for (const minute of [5, 10, 15]) { f.at(minute * MINUTE); await f.memory.tick(); }
  assert.equal(f.errors.length, 0, 'high readings shorter than the fifteen-minute floor span do not warn');
  f.at(20 * MINUTE); await f.memory.tick();
  assert.equal(f.metrics.length, 10); assert.equal(f.errors.length, 1);
  assert.equal(f.errors[0]!.context!.level, 'warning');
  assert.deepEqual(f.errors[0]!.context!.attributes, { process: 'renderer', code: 'rss-limit' });
  f.memory.dispose();
});

test('fake clock: slope is quiet before 60 minutes, then warns once/process/day even across consent toggles', async () => {
  const f = fixture();
  for (let index = 0; index < 12; index++) {
    f.at(index * 5 * MINUTE); f.rss(1000 + index * 34); await f.memory.tick();
  }
  assert.equal(f.errors.length, 0);
  f.at(60 * MINUTE); f.rss(1408); await f.memory.tick();
  assert.equal(f.errors.length, 1);
  assert.equal(f.errors[0]!.context!.attributes!.code, 'sustained-growth');
  assert.equal(JSON.stringify(f.errors).includes('rss_'), false, 'numeric history belongs in metrics');
  f.at(65 * MINUTE); f.rss(2400); await f.memory.tick(); assert.equal(f.errors.length, 1);
  f.consent({ crashes: false, usage: false, installationId: null }); await f.memory.tick();
  f.consent({ crashes: true, usage: false, installationId: 'FAKE_NEW_INSTALL' });
  f.at(70 * MINUTE); await f.memory.tick(); assert.equal(f.errors.length, 1);
  f.at(60 * MINUTE + DAY - 1); await f.memory.tick(); assert.equal(f.errors.length, 1);
  // Past the daily deadline the high floor must again span fifteen minutes (ticks also clear the monitor's minute cache).
  for (const minute of [5, 10]) { f.at(60 * MINUTE + DAY + minute * MINUTE); await f.memory.tick(); }
  assert.equal(f.errors.length, 1);
  f.at(75 * MINUTE + DAY); await f.memory.tick(); assert.equal(f.errors.length, 2);
  f.memory.dispose();
});

test('an in-flight measurement cannot send after consent withdrawal or disposal; overlapping ticks coalesce', async () => {
  const f = fixture(); const snapshot = await f.monitor.get({ panelOpen: false });
  for (const change of ['withdraw', 'dispose']) {
    let release!: (value: typeof snapshot) => void;
    let consent = { crashes: true, usage: true, installationId: 'FAKE_INSTALL' };
    const metrics: unknown[] = [], errors: unknown[] = [];
    let reads = 0;
    const memory = startProductMemoryTelemetry({ desktopPid: 1, monitor: { get: () => { reads++; return new Promise(done => { release = done; }); } },
      readConsent: () => consent, rendererPids: () => new Set([2]), heapUsedBytes: () => 0, uptime: () => 0,
      tracker: { ...createNoopTracker({}), metric: (input, options) => { metrics.push({ input, options }); }, error: ({ error }) => { errors.push(error); } },
    }, { schedule: () => () => {} });
    const first = memory.tick(), second = memory.tick();
    assert.equal(reads, 1);
    if (change === 'withdraw') consent = { crashes: false, usage: false, installationId: 'FAKE_INSTALL' };
    else memory.dispose();
    release(snapshot); await Promise.all([first, second]);
    assert.deepEqual(metrics, []); assert.deepEqual(errors, []);
    memory.dispose(); await memory.tick(); assert.equal(reads, 1);
  }
  f.memory.dispose();
});

test('withdrawal or disposal during metric admission prevents a late diagnostic warning', async () => {
  const f = fixture(); f.rss(2400);
  const snapshot = await f.monitor.get({ panelOpen: false });
  for (const change of ['none', 'withdraw', 'dispose']) {
    let at = 0;
    let consent = { crashes: true, usage: false, installationId: 'FAKE_INSTALL' };
    const errors: unknown[] = [];
    const memory = startProductMemoryTelemetry({ desktopPid: 1, monitor: { get: async () => snapshot },
      readConsent: () => consent, rendererPids: () => new Set([2, 3]), heapUsedBytes: () => 0, uptime: () => 0,
      tracker: { ...createNoopTracker({}), metric: () => {
        if (change === 'withdraw') consent = { crashes: false, usage: false, installationId: 'FAKE_INSTALL' };
        if (change === 'dispose') memory.dispose();
      }, error: ({ error }) => { errors.push(error); } },
    }, { now: () => at, schedule: () => () => {} });
    // Three crash-only samples build the fifteen-minute high floor, so the fourth sample would warn.
    for (const minute of [0, 5, 10]) { at = minute * MINUTE; await memory.tick(); }
    assert.deepEqual(errors, []);
    consent = { crashes: true, usage: true, installationId: 'FAKE_INSTALL' };
    at = 15 * MINUTE;
    await memory.tick();
    assert.equal(errors.length, change === 'none' ? 1 : 0, change);
    memory.dispose();
  }
  f.memory.dispose();
});

test('telemetry keeps raw RSS when the display switches between footprint and fallback', async () => {
  const f = fixture();
  const snapshot = await f.monitor.get({ panelOpen: true });
  const project = () => projectMemoryProcesses({ snapshot, desktopPid: 1, rendererPids: new Set([2, 3]), heapUsedBytes: 0 });
  const before = project();
  snapshot.app.processes = snapshot.app.processes.map(row => ({ ...row, rawRssBytes: row.rssBytes,
    rssBytes: 9_000_000_000, memoryMetric: 'physical-footprint' as const }));
  assert.deepEqual(project(), before);
  snapshot.app.processes = snapshot.app.processes.map(row => ({ ...row, memoryMetric: 'rss' as const }));
  assert.deepEqual(project(), before);
  f.memory.dispose();
});

test('a process row with no raw RSS reading falls back to its displayed RSS', async () => {
  const f = fixture();
  const snapshot = await f.monitor.get({ panelOpen: true });
  snapshot.app.processes = snapshot.app.processes.map(({ rawRssBytes: _raw, ...row }) => ({ ...row, rssBytes: row.pid * MB }));
  const projected = projectMemoryProcesses({ snapshot, desktopPid: 1, rendererPids: new Set([2, 3]), heapUsedBytes: 7 });
  assert.deepEqual(projected.filter(row => row.id < 10), [
    { id: 1, kind: 'main', rssBytes: 1 * MB, heapUsedBytes: 7 },
    { id: 2, kind: 'renderer', rssBytes: 2 * MB },
    { id: 3, kind: 'renderer', rssBytes: 3 * MB },
  ]);
  f.memory.dispose();
});

test('sampling failures log once per streak, reset on success, and redact the cause', async (t) => {
  const f = fixture();
  const snapshot = await f.monitor.get({ panelOpen: false });
  f.memory.dispose();
  let failing = true;
  let consent: ProductConsent = { crashes: true, usage: true, installationId: 'FAKE_INSTALL' };
  const logs: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args); });
  const memory = startProductMemoryTelemetry({
    monitor: { get: async () => {
      if (failing) throw new Error('boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET');
      return snapshot;
    } },
    tracker: createNoopTracker({}), readConsent: () => consent,
    desktopPid: 1, rendererPids: () => new Set(), heapUsedBytes: () => 0, uptime: () => 0,
  }, { schedule: () => () => {} });
  await memory.tick(); await memory.tick();
  assert.equal(logs.length, 1, 'only the first failure in a streak is logged');
  const firstLog = logs[0]?.join(' ') ?? '';
  assert.match(firstLog, /\[desktop\] Could not sample memory/);
  assert.match(firstLog, /boom/);
  assert.match(firstLog, /product-memory-telemetry\.test\.ts/);
  assert.doesNotMatch(firstLog, /SECRETSECRETSECRETSECRET/);
  consent = { crashes: false, usage: false, installationId: null }; await memory.tick();
  consent = { crashes: true, usage: true, installationId: 'FAKE_INSTALL' }; await memory.tick();
  assert.equal(logs.length, 1, 'a skipped sample does not end a failure streak');
  failing = false; await memory.tick();
  failing = true; await memory.tick(); await memory.tick();
  assert.equal(logs.length, 2, 'a successful sample starts a new failure streak');
  memory.dispose();
});

test('unavailable resource snapshots do not emit false zero metrics, and a later sample recovers', async (t) => {
  let at = 0, ready = false;
  const monitor = createDesktopResources({
    desktopPid: 1, platform: 'linux', now: () => at, totalMem: () => 8e9, openSites: () => [],
    samplePrivateMemory: undefined,
    listUsage: async () => ready ? [{ pid: 1, ppid: 0, name: 'Tovu', rssBytes: 256 * MB, cpuSeconds: 0 }] : [],
  });
  const metrics: { name: string; value: number }[] = [];
  const inputs: unknown[] = [];
  const memory = startProductMemoryTelemetry({
    monitor: { get: (input) => { inputs.push(input); return monitor.get(input); } },
    tracker: { ...createNoopTracker({}), metric: (input) => { metrics.push(input); } },
    readConsent: () => ({ crashes: false, usage: true, installationId: 'installation-test' }),
    desktopPid: 1, rendererPids: () => new Set<number>(), heapUsedBytes: () => 17 * MB, uptime: () => at / 1000,
  }, { now: () => at, schedule: () => () => {} });
  t.after(() => memory.dispose());
  assert.equal((await monitor.get({ panelOpen: false })).status, 'unavailable');
  await memory.tick();
  assert.deepEqual(metrics, []);
  ready = true;
  at += 5_000;
  await memory.tick();
  assert.deepEqual(inputs, [{ panelOpen: false }, { panelOpen: false }]);
  assert.deepEqual(metrics, [
    { name: 'process.memory.rss', value: 256 * MB }, { name: 'process.count', value: 1 },
    { name: 'process.memory.heap_used', value: 17 * MB }, { name: 'process.uptime', value: 5 },
  ]);
});
