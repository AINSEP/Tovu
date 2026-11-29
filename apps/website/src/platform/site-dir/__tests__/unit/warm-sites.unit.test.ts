import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalSiteSupervisor, LocalSiteError, type LocalSiteProcessPort } from '../../local-site-supervisor.js';
import type { LocalSiteIntent } from '../../local-site-intent.js';

test('reopening a warm site makes the other idle site the next eviction candidate', async () => {
  const stopped: string[] = [];
  const host = createLocalSiteSupervisor({ servingName: 'root', scheme: 'http', processPort: {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async ({ name }) => ({ pid: 1, onExit() {}, ready: async () => true, tryRetire: async () => true,
      terminate: async () => { stopped.push(name); }, killNow() {} }),
  } }, { maxConcurrent: 2, evictIdle: true });
  await host.start({ name: 'alpha' });
  await host.start({ name: 'beta' });
  await host.start({ name: 'alpha' });
  await host.start({ name: 'gamma' });
  assert.deepEqual(stopped, ['beta']);
});

test('opening a fourth warm site evicts the least recently opened idle site and keeps busy work alive', async () => {
  const stopped: string[] = [];
  const processPort: LocalSiteProcessPort = {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async ({ name }) => ({ pid: 1, onExit() {}, ready: async () => true,
      tryRetire: async () => name !== 'busy', terminate: async () => { stopped.push(name); }, killNow() {} }),
  };
  const host = createLocalSiteSupervisor({ processPort, servingName: 'root', scheme: 'http' }, { maxConcurrent: 2, evictIdle: true });
  await host.start({ name: 'busy' });
  const first = await host.start({ name: 'idle' });
  assert.deepEqual(await host.start({ name: 'idle' }), first, 'warm reopen retains its URL and process');
  const next = await host.start({ name: 'new' });
  assert.deepEqual(stopped, ['idle']);
  assert.notEqual(next.adminUrl, first.adminUrl, 'an old tab must never reach a different site after eviction');
  assert.equal((await host.start({ name: 'idle' })).adminUrl, first.adminUrl, 'reopening retains the site URL');
  assert.equal(host.list().find(site => site.name === 'busy')?.status, 'starting');
});

test('a source-watch host restart retains the URLs of evicted sites too', async () => {
  let intent: import('../../local-site-intent.js').LocalSiteIntent | undefined;
  const options = { maxConcurrent: 1, evictIdle: true, devSession: 'session',
    intentPort: { read: () => intent, write: ({ intent: value }: { intent: NonNullable<typeof intent> }) => { intent = value; } } };
  const processPort: LocalSiteProcessPort = {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async () => ({ pid: 1, onExit() {}, ready: async () => true, tryRetire: async () => true, terminate: async () => {}, killNow() {} }),
  };
  const first = createLocalSiteSupervisor({ processPort, servingName: 'root', scheme: 'http' }, options);
  const a = await first.start({ name: 'alpha' });
  await first.start({ name: 'beta' });
  await first.shutdown();
  const restarted = createLocalSiteSupervisor({ processPort, servingName: 'root', scheme: 'http' }, options);
  assert.equal((await restarted.start({ name: 'alpha' })).adminUrl, a.adminUrl);
});

test('a full warm pool refuses admission when every child has active or unprovable work', async () => {
  const host = createLocalSiteSupervisor({ servingName: 'root', scheme: 'http', processPort: {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async () => ({ pid: 1, onExit() {}, ready: async () => true, tryRetire: async () => false,
      terminate: async () => assert.fail('busy site must survive'), killNow() {} }),
  } }, { maxConcurrent: 1, evictIdle: true });
  await host.start({ name: 'busy' });
  await assert.rejects(host.start({ name: 'next' }), /SITE_LIMIT/);
});

test('a warm site resumes serving and readiness observation after its termination fails', async () => {
  let fenced = false;
  let observation: (() => void) | undefined;
  let observations = 0;
  let failStop = true;
  const host = createLocalSiteSupervisor({ servingName: 'root', scheme: 'http', processPort: {
    isPortFree: async () => true,
    schedule: ({ run }) => { observations++; observation = run; return () => { observation = undefined; }; },
    launch: async () => ({ pid: 42, onExit() {}, ready: async () => !fenced,
      tryRetire: async () => { fenced = true; return true; },
      cancelRetirement: async () => { fenced = false; },
      terminate: async () => { if (failStop) throw new Error('child survived'); }, killNow() {},
    }),
  } }, { maxConcurrent: 1, evictIdle: true });
  const previous = await host.start({ name: 'old' });
  await assert.rejects(host.start({ name: 'new' }), /SITE_STOP_FAILED/);
  assert.equal(fenced, false);
  assert.equal(host.list()[0]?.status, 'starting');
  assert.equal((await host.start({ name: 'old' })).adminUrl, previous.adminUrl);
  assert.equal(observations, 2);
  assert.ok(observation);
  observation();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(host.list()[0]?.status, 'running');
  failStop = false;
  await host.start({ name: 'new' });
  assert.equal(host.list().find(site => site.name === 'old')?.status, 'stopped');
});

test('a remembered warm URL is never silently moved when its API port is occupied', async () => {
  let intent: LocalSiteIntent = { session: 'warm-7', sites: {}, ports: { archive: { port: 3199 } } };
  const launches: Array<Parameters<LocalSiteProcessPort['launch']>[0]> = [];
  const probed: number[] = [];
  let occupied = true;
  const host = createLocalSiteSupervisor({ servingName: 'root', scheme: 'https', processPort: {
    isPortFree: async ({ port }) => { probed.push(port); return port !== 3199 || !occupied; },
    schedule: () => () => {},
    launch: async required => {
      launches.push(required);
      return { pid: 401, onExit() {}, ready: async () => true, terminate: async () => {}, killNow() {} };
    },
  } }, { evictIdle: true, devSession: 'warm-7', intentPort: {
    read: () => intent, write: ({ intent: saved }) => { intent = saved; },
  } });
  await assert.rejects(host.start({ name: 'archive' }), {
    constructor: LocalSiteError, code: 'SITE_PORT_BUSY', message: 'SITE_PORT_BUSY',
  });
  assert.deepEqual(probed, [3199]);
  assert.deepEqual(launches, []);
  assert.deepEqual(intent.ports, { archive: { port: 3199 } });

  occupied = false;
  assert.equal((await host.start({ name: 'archive' })).adminUrl, 'https://localhost:3199/admin/');
  assert.deepEqual(launches, [{ name: 'archive', port: 3199, daemonPort: 3101 }]);
  assert.deepEqual(intent.sites, { archive: { port: 3199 } });
  await host.shutdown();
});

test('a failed intent withdrawal reopens the fenced site without terminating it', async () => {
  let intent: LocalSiteIntent | undefined;
  let fenced = false;
  let terminated = false;
  let failWithdrawal = true;
  const failure = new Error('cannot save warm-site intent');
  const host = createLocalSiteSupervisor({ servingName: 'root', scheme: 'http', processPort: {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async ({ name }) => {
      assert.equal(name, 'current');
      return { pid: 402, onExit() {}, ready: async () => !fenced, killNow() {},
        tryRetire: async () => { fenced = true; return true; },
        cancelRetirement: async () => { fenced = false; },
        terminate: async () => { terminated = true; },
      };
    },
  } }, { maxConcurrent: 1, evictIdle: true, devSession: 'warm-8', intentPort: {
    read: () => intent,
    write: ({ intent: saved }) => {
      if (failWithdrawal && !Object.hasOwn(saved.sites, 'current')) {
        failWithdrawal = false;
        assert.equal(fenced, true, 'the current site is fenced before withdrawing its intent');
        throw failure;
      }
      intent = saved;
    },
  } });
  const current = await host.start({ name: 'current' });
  await assert.rejects(host.start({ name: 'new' }), (error: unknown) => error === failure);
  assert.equal(fenced, false);
  assert.equal(terminated, false);
  assert.deepEqual(intent?.sites, { current: { port: 3101 } });
  assert.deepEqual(host.list(), [current]);
  await host.shutdown();
});

test('a warm child whose retirement check rejects is treated as busy and keeps its place in a full pool', async () => {
  const terminated: string[] = [];
  const host = createLocalSiteSupervisor({ servingName: 'root', scheme: 'http', processPort: {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async ({ name }) => ({ pid: 1, onExit() {}, ready: async () => true, tryRetire: async () => { throw new Error('retire probe failed'); },
      terminate: async () => { terminated.push(name); }, killNow() {} }),
  } }, { maxConcurrent: 1, evictIdle: true });
  await host.start({ name: 'busy' });
  await assert.rejects(host.start({ name: 'next' }), /SITE_LIMIT/);
  assert.deepEqual(terminated, []);
  assert.deepEqual(host.list().map(site => site.name), ['busy']);
});

test('a dev-session host with no intent port remembers nothing: starts proceed and resume relaunches no site', async () => {
  const launched: string[] = [];
  const processPort: LocalSiteProcessPort = {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async ({ name }) => { launched.push(name); return { pid: 1, onExit() {}, ready: async () => true, tryRetire: async () => true, terminate: async () => {}, killNow() {} }; },
  };
  const first = createLocalSiteSupervisor({ processPort, servingName: 'root', scheme: 'http' }, { devSession: 'session', evictIdle: true });
  await first.start({ name: 'alpha' });
  await first.shutdown();
  const restarted = createLocalSiteSupervisor({ processPort, servingName: 'root', scheme: 'http' }, { devSession: 'session', evictIdle: true });
  await restarted.resume();
  assert.deepEqual(launched, ['alpha']);
});

function resumeHost(reads: Array<LocalSiteIntent | undefined>, processPort: Partial<LocalSiteProcessPort> & { launched: string[]; readCount?: { n: number } }) {
  const { launched, readCount = { n: 0 }, ...overrides } = processPort;
  const intentPort = { read: () => reads[Math.min(readCount.n++, reads.length - 1)], write: () => {} };
  return createLocalSiteSupervisor({ servingName: 'root', scheme: 'http', processPort: {
    isPortFree: async () => true, schedule: () => () => {},
    launch: async ({ name }) => { launched.push(name); return { pid: 1, onExit() {}, ready: async () => true, terminate: async () => {}, killNow() {} }; },
    ...overrides,
  } }, { devSession: 'session', intentPort });
}

test('resume rechecks the intent per site: a withdrawn or foreign-session intent relaunches nothing', async () => {
  const stored: LocalSiteIntent = { session: 'session', sites: { alpha: { port: 3101 } } };
  for (const later of [undefined, { session: 'other', sites: { alpha: { port: 3101 } } }]) {
    const launched: string[] = [];
    const host = resumeHost([stored, later], { launched });
    await host.resume();
    assert.deepEqual(launched, [], `later intent ${JSON.stringify(later)}`);
    await host.shutdown();
  }
  const launched: string[] = [];
  const control = resumeHost([stored], { launched });
  await control.resume();
  assert.deepEqual(launched, ['alpha']);
  await control.shutdown();
});

test('a host killed while resuming skips the queued sites and the port wait of the current one', async () => {
  const stored: LocalSiteIntent = { session: 'session', sites: { alpha: { port: 3101 }, beta: { port: 3102 } } };
  const launched: string[] = [];
  const readCount = { n: 0 };
  let host: ReturnType<typeof createLocalSiteSupervisor> | undefined;
  host = resumeHost([stored], { launched, readCount, launch: async ({ name }) => { launched.push(name); host?.killNow(); return { pid: 1, onExit() {}, ready: async () => true, terminate: async () => {}, killNow() {} }; } });
  await host.resume();
  assert.deepEqual(launched, ['alpha']);
  assert.equal(readCount.n, 3, 'resume, the alpha recheck and its intent update read; the queued beta reads nothing once the host is closed');

  const waited: number[] = [];
  const killedInWait = resumeHost([stored], { launched: [], isPortFree: async () => false,
    schedule: ({ run, delayMs }) => { waited.push(delayMs); killedInWait.killNow(); run(); return () => {}; } });
  await killedInWait.resume();
  assert.deepEqual(waited, [500]);
});

test('resume leaves a site already started by hand alone, and moves a site whose stored port another site now holds', async () => {
  const stored: LocalSiteIntent = { session: 'session', sites: { alpha: { port: 3101 } } };
  const launched: string[] = [];
  const readCount = { n: 0 };
  const started = resumeHost([stored], { launched, readCount });
  await started.start({ name: 'alpha' });
  const readsBeforeResume = readCount.n;
  await started.resume();
  assert.deepEqual(launched, ['alpha']);
  assert.equal(readCount.n, readsBeforeResume + 1, 'a site with a live child is skipped before its intent is reread');
  await started.shutdown();

  const ports: Array<{ name: string; port: number }> = [];
  const taken = resumeHost([stored], { launched: [], launch: async ({ name, port }) => { ports.push({ name, port }); return { pid: 1, onExit() {}, ready: async () => true, terminate: async () => {}, killNow() {} }; } });
  await taken.start({ name: 'beta' });
  await taken.resume();
  assert.equal(ports[0]?.name, 'beta');
  assert.equal(ports[0]?.port, 3101);
  assert.equal(ports[1]?.name, 'alpha');
  assert.notEqual(ports[1]?.port, 3101);
  await taken.shutdown();
});
