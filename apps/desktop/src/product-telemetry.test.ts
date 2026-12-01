import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { ProductTelemetry, ProductConsent, bootProductTelemetry } from '../../website/src/server/runtime/composition/product-telemetry.ts';
import { bootDesktopProductTelemetry, desktopProductLaunch, reportDesktopProcessGone, reportDesktopServerExit } from './product-telemetry.ts';
import { buildServeEnv } from './tovu-server.ts';
import { createChildEntries } from '@jini-ai/sidecar/supervisor';

const launch = { configPath: '/fake/product.json', preferencePath: '/fake/preferences.json', release: 'tovu-desktop@0.0.0-test' };
const off: ProductConsent = { crashes: false, usage: false, installationId: null };
const on: ProductConsent = { crashes: true, usage: true, installationId: 'FAKE_INSTALL' };
function fixture() {
  const starts: unknown[] = [], uploads: boolean[] = [], events: unknown[] = [], errors: unknown[] = [];
  let consent = off, loads = 0, disposed = 0;
  const boots: Parameters<typeof bootProductTelemetry>[] = [];
  const raw: ProductTelemetry = { active: true,
    observability: { ...createNoopObservabilityPort({}), reportError: report => { errors.push(report); } },
    productAnalytics: { capture: event => { events.push(event); }, identify() {} },
    crashUpload: { submitURL: 'https://fake.example.test/upload', globalExtra: { release: launch.release } },
    dispose: async () => { disposed++; },
  };
  const crashReporter = { start: (options: unknown) => { starts.push(options); }, setUploadToServer: (value: boolean) => { uploads.push(value); } };
  return { raw, starts, uploads, events, errors, crashReporter, boots, readConsent: () => consent,
    consent: (value: ProductConsent) => { consent = value; }, loads: () => loads, disposed: () => disposed,
    boot: async (...args: Parameters<typeof bootProductTelemetry>): Promise<ProductTelemetry> => { boots.push(args); loads++; return raw; } };
}

test('no config in dev means noop tracker, no provider reads, no child launch, and crashReporter never starts', async () => {
  const f = fixture(); f.consent(on);
  const selected = desktopProductLaunch({ isPackaged: false, resourcesPath: '/fake/resources', preferencePath: launch.preferencePath, version: '0.0.0-test', env: {} });
  assert.equal(selected, undefined);
  const product = await bootDesktopProductTelemetry({ launch: selected, readConsent: f.readConsent, crashReporter: f.crashReporter }, { boot: f.boot });
  product.tracker.error({ error: new Error('fake') }); await product.tracker.capture({ name: 'app_started', userId: 'system' });
  assert.equal(product.launch, undefined);
  assert.deepEqual([f.loads(), f.starts.length, f.events.length, f.errors.length], [0, 0, 0, 0]);
  await product.dispose(); assert.equal(f.disposed(), 0);
});

test('packaged config is selected from Resources; explicit test path takes precedence; failed boot stays inactive', async () => {
  assert.deepEqual(desktopProductLaunch({ isPackaged: true, resourcesPath: '/fake/resources', preferencePath: launch.preferencePath, version: '0.0.0-test', env: {} }),
    { ...launch, configPath: '/fake/resources/product-telemetry.json' });
  assert.deepEqual(desktopProductLaunch({ isPackaged: false, resourcesPath: '/unused', preferencePath: launch.preferencePath, version: '0.0.0-test', env: { TOVU_PRODUCT_TELEMETRY_CONFIG: '/fake/product.json' } }), launch);
  const f = fixture(); f.raw.active = false; f.consent(on);
  const product = await bootDesktopProductTelemetry({ launch, observabilityExportEnabled: true, readConsent: f.readConsent, crashReporter: f.crashReporter }, { boot: f.boot });
  assert.equal(product.launch, undefined); assert.deepEqual(f.starts, []); assert.deepEqual(f.events, []);
});

test('native reporter starts only with crashes already on at launch; switch-off disables uploads; late enable waits for restart', async () => {
  const f = fixture(); f.consent(on);
  const product = await bootDesktopProductTelemetry({ launch, observabilityExportEnabled: true, readConsent: f.readConsent, crashReporter: f.crashReporter }, { boot: f.boot });
  assert.deepEqual(f.starts, [{ ...f.raw.crashUpload, uploadToServer: true, compress: true }]);
  product.consentChanged(off); assert.deepEqual(f.uploads, [false]);
  product.consentChanged(on); assert.deepEqual(f.uploads, [false]); assert.equal(f.starts.length, 1);
  await product.dispose(); assert.equal(f.disposed(), 1);
  const later = fixture();
  const second = await bootDesktopProductTelemetry({ launch, observabilityExportEnabled: true, readConsent: later.readConsent, crashReporter: later.crashReporter }, { boot: later.boot });
  later.consent(on); second.consentChanged(on);
  assert.deepEqual(later.starts, []); assert.deepEqual(later.uploads, []);
});

test('native reporter failure logs the redacted cause and continues startup', async () => {
  const f = fixture(); f.consent(on);
  const warnings: string[] = [];
  const crashReporter = { ...f.crashReporter, start: () => { throw new Error('boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET'); } };
  const product = await bootDesktopProductTelemetry({ launch, observabilityExportEnabled: true, readConsent: f.readConsent, crashReporter }, {
    boot: f.boot, warn: message => warnings.push(message),
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /\[product-telemetry\] native crash reporting is unavailable/);
  assert.match(warnings[0] ?? '', /boom/);
  assert.match(warnings[0] ?? '', /product-telemetry\.test\.ts/);
  assert.doesNotMatch(warnings[0] ?? '', /SECRETSECRETSECRETSECRET/);
  await product.dispose();
});

test('app_started happens once per launch with usage consent, including a first-run grant', async () => {
  const f = fixture();
  const product = await bootDesktopProductTelemetry({ launch, observabilityExportEnabled: true, readConsent: f.readConsent, crashReporter: f.crashReporter, launchMode: 'update' }, { boot: f.boot });
  assert.deepEqual(f.events, []);
  f.consent(on); product.consentChanged(on); product.consentChanged(on);
  assert.deepEqual(f.events, [{ name: 'app_started', userId: 'system', properties: { launchMode: 'update' } }]);
});

test('non-clean renderer/GPU/utility exits and one unexpected supervisor exit carry only fixed diagnostic fields', () => {
  const reports: { error: Error; context: unknown }[] = [];
  const tracker: Tracker = { ...createNoopTracker({}), error: ({ error }, { context } = {}) => { reports.push({ error, context }); } };
  reportDesktopProcessGone({ tracker, type: 'renderer', reason: 'clean-exit' });
  for (const type of ['renderer', 'GPU', 'Utility']) reportDesktopProcessGone({ tracker, type, reason: 'crashed' });
  assert.equal(reports.length, 3);
  assert.deepEqual(reports[0]!.context, { operation: 'desktop.process_gone', attributes: { process: 'renderer', code: 'crashed' } });
  let exit!: (value: { code: number | null; signal: string | null }) => void;
  const supervisor = createChildEntries({ onUnexpectedExit: ({ exit }) => reportDesktopServerExit({ tracker, ...exit }) });
  supervisor.set('/fake/private-site', { server: { onExit: ({ listener }) => { exit = listener; } } });
  assert.equal(typeof exit, 'function', 'the object-shaped observer must subscribe');
  exit({ code: 7, signal: null }); exit({ code: 7, signal: null });
  assert.equal(supervisor.has('/fake/private-site'), false);
  assert.equal(reports.length, 4);
  assert.equal(reports[3]!.error.message, 'site server exited');
  assert.deepEqual(reports[3]!.context, { operation: 'desktop.server_exit', attributes: { code: 7 } });
  assert.equal(JSON.stringify(reports).includes('private-site'), false);
});

test('buildServeEnv forwards exactly three product env values only with an active launch, for POSIX and Windows paths', () => {
  for (const root of ['/fake', 'C:\\fake']) {
    const config = { configPath: `${root}/product.json`, preferencePath: `${root}/desktop-preferences.json`, release: launch.release };
    const baseEnv = { TOVU_PRODUCT_TELEMETRY_CONFIG: 'FAKE_INHERITED', TOVU_PRODUCT_TELEMETRY_PREFS: 'FAKE_INHERITED', TOVU_PRODUCT_RELEASE: 'FAKE_INHERITED' };
    const empty = buildServeEnv({ repoRoot: root, baseEnv });
    assert.deepEqual(Object.keys(empty).filter(key => key.startsWith('TOVU_PRODUCT_')), []);
    const active = buildServeEnv({ repoRoot: root, baseEnv, productTelemetry: config });
    assert.deepEqual(Object.fromEntries(Object.entries(active).filter(([key]) => key.startsWith('TOVU_PRODUCT_'))), {
      TOVU_PRODUCT_TELEMETRY_CONFIG: config.configPath, TOVU_PRODUCT_TELEMETRY_PREFS: config.preferencePath, TOVU_PRODUCT_RELEASE: config.release,
    });
    assert.equal(baseEnv.TOVU_PRODUCT_RELEASE, 'FAKE_INHERITED');
  }
});

test('denied export never starts native reporting even with explicit config, consent and an injected crash capability', async () => {
  const f = fixture(); f.consent(on);
  const selected = desktopProductLaunch({ isPackaged: false, resourcesPath: '/unused', preferencePath: launch.preferencePath,
    version: '0.0.0-test', env: { TOVU_PRODUCT_TELEMETRY_CONFIG: launch.configPath } });
  const product = await bootDesktopProductTelemetry({ launch: selected, observabilityExportEnabled: false,
    readConsent: f.readConsent, crashReporter: f.crashReporter }, { boot: f.boot });
  assert.equal(f.loads(), 1, 'configuration and analytics boot remain available');
  assert.deepEqual(f.starts, []);
  product.consentChanged(on);
  assert.deepEqual(f.starts, []);
  await product.dispose();
});

test('packaging fact is cleared before setting it from main, independently of product config', () => {
  const baseEnv = { TOVU_PACKAGED_DESKTOP: '1' };
  assert.equal(buildServeEnv({ repoRoot: '/fake', baseEnv }).TOVU_PACKAGED_DESKTOP, undefined);
  assert.equal(buildServeEnv({ repoRoot: '/fake', baseEnv, isPackaged: false }).TOVU_PACKAGED_DESKTOP, '0');
  const packaged = buildServeEnv({ repoRoot: '/fake', baseEnv: { TOVU_PACKAGED_DESKTOP: '0' }, isPackaged: true });
  assert.equal(packaged.TOVU_PACKAGED_DESKTOP, '1');
  assert.equal(packaged.TOVU_PRODUCT_TELEMETRY_CONFIG, undefined);
  assert.equal(baseEnv.TOVU_PACKAGED_DESKTOP, '1', 'inherited input remains immutable');
});

// A boot fake that ignores its inputs cannot catch an export-policy forwarding regression.
test('desktop launch forwards the explicit or default export policy into shared telemetry boot', async () => {
  for (const observabilityExportEnabled of [undefined, false, true]) {
    const f = fixture();
    const product = await bootDesktopProductTelemetry({ launch, readConsent: f.readConsent, crashReporter: f.crashReporter,
      ...(observabilityExportEnabled === undefined ? {} : { observabilityExportEnabled }) }, { boot: f.boot });
    assert.deepEqual(f.boots, [[{ ...launch, observabilityExportEnabled: observabilityExportEnabled ?? false, processRole: 'desktop-main' },
      { readConsent: f.readConsent }]]);
    await product.dispose();
  }
});

test('usage consent without an installation id does not consume the one launch event', async (t) => {
  const f = fixture();
  const unbound: ProductConsent = { crashes: false, usage: true, installationId: null };
  f.consent(unbound);
  const product = await bootDesktopProductTelemetry({ launch, readConsent: f.readConsent, crashReporter: f.crashReporter }, { boot: f.boot });
  t.after(() => product.dispose());
  product.consentChanged(unbound);
  assert.deepEqual(f.events, []);
  const bound = { ...unbound, installationId: 'installation-test' };
  f.consent(bound);
  product.consentChanged(bound);
  product.consentChanged(bound);
  assert.deepEqual(f.events, [{ name: 'app_started', userId: 'system', properties: { launchMode: 'fresh' } }]);
  assert.deepEqual(f.starts, []);
});

test('a signal-only server exit reports the signal and no code', () => {
  const reports: { error: Error; context: unknown }[] = [];
  const tracker: Tracker = { ...createNoopTracker({}), error: ({ error }, { context } = {}) => { reports.push({ error, context }); } };
  reportDesktopServerExit({ tracker, code: null, signal: 'SIGKILL' });
  reportDesktopServerExit({ tracker, code: 0, signal: 'SIGTERM' });
  assert.deepEqual(reports.map(({ error }) => error.message), ['site server exited', 'site server exited']);
  assert.deepEqual(reports.map(({ context }) => context), [
    { operation: 'desktop.server_exit', attributes: { signal: 'SIGKILL' } },
    { operation: 'desktop.server_exit', attributes: { code: 0, signal: 'SIGTERM' } },
  ]);
});

test('T01: native uploads observe SQL revocation or read failure from another instance and stop polling on disposal', async () => {
  for (const readFailure of [false, true]) {
    const f = fixture(); f.consent(on);
    let tick: (() => void) | undefined;
    let stopped = 0, fail = false;
    const product = await bootDesktopProductTelemetry({ launch: { ...launch, appDatabasePath: '/fake/app.db' },
      readConsent: () => { if (fail) throw new Error('private SQL read'); return f.readConsent(); },
      observabilityExportEnabled: true, crashReporter: f.crashReporter }, {
      boot: f.boot,
      scheduleConsent: ({ tick: callback, ms }) => { assert.equal(ms, 1000); tick = callback; return () => { stopped++; }; },
    });
    assert.ok(tick);
    assert.equal(f.starts.length, 1);
    fail = readFailure;
    if (!readFailure) f.consent(off);
    tick();
    assert.deepEqual(f.uploads, [false]);
    fail = false; f.consent(on); tick();
    assert.deepEqual(f.uploads, [false], 'a later grant still requires restart for native collection');
    await product.dispose();
    assert.equal(stopped, 1);
  }
});

test('T01 gap: the default native consent timer is unreferenced, keeps grants active and is cleared on disposal', async t => {
  const f = fixture(); f.consent(on);
  // Spy through to Node: the real Timeout lets us observe unref and real clearInterval cleanup.
  const intervals = t.mock.method(globalThis, 'setInterval');
  const clears = t.mock.method(globalThis, 'clearInterval');
  let reads = 0;
  const product = await bootDesktopProductTelemetry({ launch: { ...launch, appDatabasePath: '/fake/app.db' },
    readConsent: () => { reads++; return f.readConsent(); }, observabilityExportEnabled: true,
    crashReporter: f.crashReporter }, { boot: f.boot });
  t.after(async () => { if (f.disposed() === 0) await product.dispose(); });
  assert.equal(intervals.mock.callCount(), 1);
  const interval = intervals.mock.calls[0]!;
  const [tick, ms] = interval.arguments;
  const timer = interval.result as ReturnType<typeof setInterval>;
  t.after(() => clearInterval(timer));
  assert.equal(ms, 1000);
  assert.equal(timer.hasRef(), false);
  assert.deepEqual(f.starts, [{ ...f.raw.crashUpload, uploadToServer: true, compress: true }]);
  const beforeGrant = reads;
  tick();
  assert.equal(reads, beforeGrant + 1);
  assert.deepEqual(f.uploads, [], 'an unchanged grant must keep uploads enabled');
  f.consent(off); tick();
  assert.deepEqual(f.uploads, [false]);
  const afterRevoke = reads;
  f.consent(on); tick();
  assert.equal(reads, afterRevoke, 'a revoked launch never reads a later grant to restart uploads');
  assert.deepEqual(f.uploads, [false]);
  await product.dispose();
  assert.deepEqual(clears.mock.calls.map(call => call.arguments), [[timer]]);
  assert.equal(f.disposed(), 1);
});
