/** T01: the app-owned settings connection survives boot and drains on shutdown. */
import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopAppDatabaseBinding } from "./app-database-binding.ts";
import type { DesktopAppDatabase } from "../../desktop-app-database.ts";

function fixture(_required = {}, _optional = {}) {
  let enabled = false;
  let closes = 0;
  const store: DesktopAppDatabase = {
    readAutomaticUpdates: () => enabled,
    writeAutomaticUpdates: ({ enabled: value }) => { enabled = value; },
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
