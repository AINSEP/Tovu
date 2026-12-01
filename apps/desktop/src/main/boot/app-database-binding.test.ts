/** T01: the app-owned settings connection survives boot and drains on shutdown. */
import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopAppDatabaseBinding } from "./app-database-binding.ts";
import type { DesktopAppDatabase } from "../../desktop-app-database.ts";
import type { WindowBounds } from "@jini-ai/desktop-host/electron/usability";

function fixture(_required = {}, _optional = {}) {
  let enabled = false;
  let closes = 0;
  let maximum = 1;
  let sleep: 0 | 5 | 10 | 30 = 10;
  let bounds: WindowBounds | null = null;
  const store: DesktopAppDatabase = {
    readWindowBounds: () => bounds,
    writeWindowBounds: ({ bounds: value }) => { bounds = value; },
    readAutomaticUpdates: () => enabled,
    writeAutomaticUpdates: ({ enabled: value }) => { enabled = value; },
    readMaximumLiveSiteViews: () => maximum,
    readIdleSiteSleepMinutes: () => sleep,
    writeMaximumLiveSiteViews: ({ maximumLiveSiteViews }) => { maximum = maximumLiveSiteViews; return maximum; },
    writeIdleSiteSleepMinutes: ({ idleSiteSleepMinutes }) => {
      if (idleSiteSleepMinutes !== 0 && idleSiteSleepMinutes !== 5 && idleSiteSleepMinutes !== 10 && idleSiteSleepMinutes !== 30) throw new Error("Invalid test sleep choice");
      sleep = idleSiteSleepMinutes; return sleep;
    },
    readProductTelemetry: () => ({ crashes: false, usage: false, installationId: null, decidedAt: null }),
    writeProductTelemetry: ({ patch }) => ({ crashes: false, usage: false, installationId: null, decidedAt: null, ...patch }),
    close: () => { closes++; },
  };
  let resolve!: (store: DesktopAppDatabase) => void;
  const pending = new Promise<DesktopAppDatabase>(done => { resolve = done; });
  let opens = 0;
  const binding = createDesktopAppDatabaseBinding({ userDataDir: () => "/profile", locale: () => "en", openSqlite: () => { throw new Error("Use the injected settings store"); } }, {
    open: async ({ userDataDir }) => { assert.equal(userDataDir, "/profile"); opens++; return pending; },
  });
  return { binding, store, resolve: () => resolve(store), opens: () => opens, closes: () => closes };
}

test("T01: app settings bind once and reads/writes use that same connection until shutdown", async () => {
  const f = fixture();
  assert.equal(f.binding.isOpen({}), false);
  assert.throws(() => f.binding.readAutomaticUpdates({}));
  const starting = f.binding.initialize({});
  const again = f.binding.initialize({});
  assert.equal(f.opens(), 1);
  f.resolve();
  await Promise.all([starting, again]);
  assert.equal(f.binding.isOpen({}), true);
  assert.equal(f.binding.readAutomaticUpdates({}), false);
  f.binding.writeAutomaticUpdates({ enabled: true });
  assert.equal(f.binding.readAutomaticUpdates({}), true);
  const closing = f.binding.close({});
  assert.equal(f.closes(), 1, "an acquired handle closes before a synchronous will-quit handler returns");
  assert.equal(f.binding.isOpen({}), false);
  await closing;
  await f.binding.close({});
  assert.equal(f.closes(), 1);
  assert.throws(() => f.binding.readAutomaticUpdates({}));
  assert.throws(() => f.binding.writeAutomaticUpdates({ enabled: false }));
  await assert.rejects(f.binding.initialize({}));
});

test("T01: quitting during app database initialization waits, closes it, and prevents resumed boot", async () => {
  const f = fixture();
  const starting = f.binding.initialize({});
  const rejected = assert.rejects(starting);
  const closing = f.binding.close({});
  assert.equal(f.closes(), 0);
  f.resolve();
  await Promise.all([rejected, closing]);
  assert.equal(f.closes(), 1);
  await f.binding.close({});
  assert.equal(f.closes(), 1);
});

test("T01: cleanup after a rejected database open retains the original boot error", async () => {
  const failure = new Error("unreadable legacy settings");
  const binding = createDesktopAppDatabaseBinding({ userDataDir: () => "/profile", locale: () => "en", openSqlite: () => { throw new Error("Use the injected settings store"); } }, {
    open: async () => { throw failure; },
  });
  await assert.rejects(binding.initialize({}), error => error === failure);
  await binding.close({});
});

test('T01: site-view binding uses the owned app connection and fences every port after shutdown', async () => {
  const f = fixture();
  assert.throws(() => f.binding.readMaximumLiveSiteViews({}));
  assert.throws(() => f.binding.readIdleSiteSleepMinutes({}));
  const starting = f.binding.initialize({});
  f.resolve(); await starting;
  assert.equal(f.binding.readMaximumLiveSiteViews({}), 1);
  assert.equal(f.binding.readIdleSiteSleepMinutes({}), 10);
  assert.equal(f.binding.writeMaximumLiveSiteViews({ maximumLiveSiteViews: 3 }), 3);
  assert.equal(f.binding.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: 0 }), 0);
  assert.equal(f.binding.readMaximumLiveSiteViews({}), 3);
  assert.equal(f.binding.readIdleSiteSleepMinutes({}), 0);
  await f.binding.close({});
  assert.throws(() => f.binding.readMaximumLiveSiteViews({}));
  assert.throws(() => f.binding.readIdleSiteSleepMinutes({}));
  assert.throws(() => f.binding.writeMaximumLiveSiteViews({ maximumLiveSiteViews: 2 }));
  assert.throws(() => f.binding.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: 5 }));
  assert.equal(f.closes(), 1);
});

test('T01: telemetry binding borrows the app connection and fences reads and saves after shutdown', async () => {
  const f = fixture();
  let preference = { crashes: false, usage: false, installationId: null, decidedAt: null };
  f.store.readProductTelemetry = () => preference;
  f.store.writeProductTelemetry = ({ patch }) => { preference = { ...preference, ...patch }; return preference; };
  assert.throws(() => f.binding.readProductTelemetry({}));
  const starting = f.binding.initialize({}); f.resolve(); await starting;
  assert.deepEqual(f.binding.readProductTelemetry({}), preference);
  assert.equal(f.binding.writeProductTelemetry({ patch: { usage: true } }).usage, true);
  assert.equal(f.binding.readProductTelemetry({}).usage, true);
  await f.binding.close({});
  assert.throws(() => f.binding.readProductTelemetry({}));
  assert.throws(() => f.binding.writeProductTelemetry({ patch: { usage: false } }));
});

test("T01: window bounds borrow the app connection and are fenced before boot and after quit", async () => {
  const f = fixture();
  const bounds = { x: 100, y: 80, width: 1000, height: 700 };
  assert.throws(() => f.binding.readWindowBounds({}));
  assert.throws(() => f.binding.writeWindowBounds({ bounds }));
  const starting = f.binding.initialize({}); f.resolve(); await starting;
  assert.equal(f.binding.readWindowBounds({}), null);
  f.binding.writeWindowBounds({ bounds });
  assert.deepEqual(f.store.readWindowBounds({}), bounds);
  assert.deepEqual(f.binding.readWindowBounds({}), bounds);
  await f.binding.close({});
  assert.equal(f.closes(), 1);
  assert.throws(() => f.binding.readWindowBounds({}));
  assert.throws(() => f.binding.writeWindowBounds({ bounds }));
});

test("T01 gap: closing before initialization fences future opens without acquiring a connection", async () => {
  const f = fixture();
  const closing = f.binding.close({});
  assert.equal(f.binding.close({}), closing);
  await closing;
  // Keep the opener ready so a forbidden late open fails the count assertion without hanging.
  f.resolve();
  await assert.rejects(f.binding.initialize({}), { name: "Error", message: "Cannot open desktop settings in app.db. Check the app data folder permissions, then restart Tovu." });
  assert.equal(f.binding.isOpen({}), false);
  assert.equal(f.opens(), 0);
  assert.equal(f.closes(), 0);
});

test("T01 gap: a synchronous connection close failure is retained and fences the settings ports", async () => {
  const f = fixture();
  const failure = new Error("connection could not close");
  const closes: unknown[] = [];
  f.store.close = required => { closes.push(required); throw failure; };
  const starting = f.binding.initialize({});
  f.resolve(); await starting;
  const closing = f.binding.close({});
  assert.deepEqual(closes, [{}], "release is attempted before the synchronous quit handler returns");
  await assert.rejects(closing, error => error === failure);
  assert.equal(f.binding.close({}), closing);
  await assert.rejects(f.binding.close({}), error => error === failure);
  assert.equal(f.binding.isOpen({}), false);
  assert.throws(() => f.binding.readAutomaticUpdates({}), { name: "Error", message: "Cannot open desktop settings in app.db. Check the app data folder permissions, then restart Tovu." });
  await assert.rejects(f.binding.initialize({}), { name: "Error", message: "Cannot open desktop settings in app.db. Check the app data folder permissions, then restart Tovu." });
  assert.deepEqual(closes, [{}], "a failed close must not be retried by another quit notification");
  assert.equal(f.opens(), 1);
});
