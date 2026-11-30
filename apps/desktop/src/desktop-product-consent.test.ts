/** T01: real app.db reads at the desktop/site-child consent boundary. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { openNativeSqlite, type NativeSqliteDatabase } from '../../website/src/platform/db/kernel/drivers/sqlite.ts';
import { bootProductTelemetryFromEnv } from '../../website/src/server/runtime/composition/product-telemetry.ts';
import { openDesktopAppDatabase } from './desktop-app-database.ts';
import { buildServeEnv } from './tovu-server.ts';

async function fixture({ t, undecided = false }: { t: TestContext; undecided?: boolean }, _optional = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-consent-db-'));
  const preferencePath = path.join(userDataDir, 'desktop-preferences.json');
  const configPath = path.join(userDataDir, 'product.json');
  fs.writeFileSync(preferencePath, JSON.stringify({ productTelemetry: undecided ? {} : { crashes: true, usage: true, installationId: 'same-install', decidedAt: 'before' } }));
  fs.writeFileSync(configPath, JSON.stringify({ productAnalytics: { plugin: 'fake-usage', input: {} } }));
  const main = await openDesktopAppDatabase({ userDataDir, locale: 'en', open: openNativeSqlite });
  const children: NativeSqliteDatabase[] = [], owned: NativeSqliteDatabase[] = [];
  const openSqlite: typeof openNativeSqlite = (file, options) => {
    assert.deepEqual(options, { readonly: true, fileMustExist: true });
    const db = openNativeSqlite(file, options); children.push(db); owned.push(db); return db;
  };
  const events: unknown[] = [], errors: unknown[] = [];
  let disposed = 0;
  const loadProviders = async () => ({
    observability: { ...createNoopObservabilityPort({}), reportError: (report: unknown) => { errors.push(report); return true; } },
    productAnalytics: { capture: (event: unknown) => { events.push(event); }, identify() {} },
    dispose: async () => { disposed++; },
  });
  const launch = { configPath, preferencePath, appDatabasePath: path.join(userDataDir, 'app.db'), release: 'tovu-desktop@test' };
  const env = buildServeEnv({ repoRoot: userDataDir, productTelemetry: launch });
  t.after(() => {
    main.close({});
    for (const db of owned) if (db.open) db.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });
  return { main, userDataDir, launch, env, children, owned, events, errors, disposed: () => disposed, options: { loadProviders, openSqlite } };
}

test('T01: launched site children read app.db, observe revocation and never revive stale JSON grants', async t => {
  const f = await fixture({ t });
  assert.equal(f.env.TOVU_PRODUCT_TELEMETRY_APP_DB, f.launch.appDatabasePath);
  const product = await bootProductTelemetryFromEnv({ env: f.env }, f.options);
  assert.ok(product?.active);
  t.after(() => product.dispose());
  const event = { name: 'app_started', userId: 'system', properties: { launchMode: 'fresh' } };
  await product.productAnalytics.capture(event);
  assert.equal(f.events.length, 1);
  assert.match(JSON.stringify(f.events[0]), /same-install/);
  assert.equal(product.observability.reportError({ error: new Error('safe'), context: { operation: 'test' } }), true);
  f.main.writeProductTelemetry({ patch: { usage: false, crashes: false } });
  await product.productAnalytics.capture(event);
  assert.equal(product.observability.reportError({ error: new Error('safe'), context: { operation: 'test' } }), false);
  assert.deepEqual([f.events.length, f.errors.length], [1, 1]);
  assert.equal(JSON.parse(fs.readFileSync(f.launch.preferencePath, 'utf8')).productTelemetry.usage, true);
  await product.dispose();
  assert.equal(f.children.length, 1);
  assert.equal(f.children[0]!.open, false);
  await product.productAnalytics.capture(event);
  assert.equal(f.children.length, 1, 'a disposed reader cannot reopen its database');
  assert.equal(f.events.length, 1);
});

test('T01: missing, invalid or unreadable consent SQL fails closed despite granted JSON and retries after repair', async t => {
  const f = await fixture({ t });
  const product = await bootProductTelemetryFromEnv({ env: f.env }, f.options);
  assert.ok(product?.active);
  t.after(() => product.dispose());
  const event = { name: 'app_started', userId: 'system', properties: { launchMode: 'fresh' } };
  const writer = openNativeSqlite(f.launch.appDatabasePath);
  f.owned.push(writer);
  writer.exec('DELETE FROM tovu_desktop_product_consent');
  await product.productAnalytics.capture(event);
  assert.equal(f.events.length, 0);
  writer.exec("INSERT INTO tovu_desktop_product_consent VALUES (1, 1, 1, 'repaired-install', 'now')");
  await product.productAnalytics.capture(event);
  assert.equal(f.events.length, 1);
  assert.match(JSON.stringify(f.events[0]), /repaired-install/);
  f.children.at(-1)!.close();
  await product.productAnalytics.capture(event);
  assert.equal(f.events.length, 1, 'closed SQL connection must not reuse the previous grant');
  await product.productAnalytics.capture(event);
  assert.equal(f.events.length, 2, 'a later event can reopen and read repaired SQL');
  writer.exec('UPDATE tovu_desktop_product_consent SET crashes = 2');
  await product.productAnalytics.capture(event);
  assert.equal(f.events.length, 2, 'an invalid SQL record cannot grant either sharing switch');
  assert.equal(product.observability.reportError({ error: new Error('safe'), context: { operation: 'test' } }), false);
});

test('T01: a missing app.db never creates a consent database or falls back to JSON', async t => {
  const f = await fixture({ t });
  const missing = path.join(f.userDataDir, 'missing.db');
  const product = await bootProductTelemetryFromEnv({ env: { ...f.env, TOVU_PRODUCT_TELEMETRY_APP_DB: missing } }, f.options);
  assert.ok(product?.active);
  t.after(() => product.dispose());
  await product.productAnalytics.capture({ name: 'app_started', userId: 'system', properties: { launchMode: 'fresh' } });
  assert.equal(f.events.length, 0);
  assert.equal(fs.existsSync(missing), false);
});

test('T01: inactive launches strip inherited SQL consent paths', async t => {
  const f = await fixture({ t });
  const env = buildServeEnv({ repoRoot: f.userDataDir, baseEnv: { TOVU_PRODUCT_TELEMETRY_APP_DB: f.launch.appDatabasePath } });
  assert.equal(env.TOVU_PRODUCT_TELEMETRY_APP_DB, undefined);
});

test('T01: first-run dialog saves SQL consent and refreshes the installed menu without rewriting JSON', async t => {
  const f = await fixture({ t, undecided: true });
  const { EventEmitter } = await import('node:events');
  const { armFirstProductConsent } = await import('./main/updates/product-telemetry-boot.ts');
  const { createNoopTracker } = await import('@jini-ai/diagnostics/observability');
  const app = new EventEmitter();
  const window = Object.assign(new EventEmitter(), { isVisible: () => true, webContents: new EventEmitter() });
  const sharing = [{ label: 'Send crash reports to Tovu', checked: false }, { label: 'Send usage statistics to Tovu', checked: false }];
  const changed: unknown[] = [];
  let shown = 0;
  const legacy = fs.readFileSync(f.launch.preferencePath, 'utf8');
  armFirstProductConsent({ app, preferencePath: f.launch.preferencePath,
    dialog: { showMessageBox: async () => { shown++; return { response: 0 }; }, showErrorBox: () => assert.fail('SQL consent should save') },
    menu: { getApplicationMenu: () => ({ items: [{ submenu: { items: sharing } }] }) },
    state: { product: { tracker: createNoopTracker({}), launch: f.launch, consentChanged: value => { changed.push(value); }, async dispose() {} } },
  }, { readSharing: () => f.main.readProductTelemetry({}), writeSharing: ({ patch }) => f.main.writeProductTelemetry({ patch }) });
  app.emit('browser-window-created', {}, window); window.emit('show');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(shown, 1);
  const saved = f.main.readProductTelemetry({});
  assert.deepEqual([saved.crashes, saved.usage], [true, true]);
  assert.ok(saved.installationId);
  assert.ok(saved.decidedAt);
  assert.deepEqual(changed, [saved]);
  assert.deepEqual(sharing.map(item => item.checked), [true, true]);
  assert.equal(fs.readFileSync(f.launch.preferencePath, 'utf8'), legacy);
});
