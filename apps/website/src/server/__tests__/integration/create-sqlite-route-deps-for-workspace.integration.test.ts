import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import { assertContentDbFileName } from "../../runtime/composition/site-paths.js";
import { openSiteContentDb } from "../../runtime/composition/open-site-content-db.js";

import { createSiteRouteDepsForWorkspace, createSiteRouteDeps } from "../../runtime/composition/deps.js";
import { defaultContentDbPath } from "../../runtime/composition/site-paths.js";
import { contentKernel } from "#src/platform/db/content-kernel";
import { closeSqliteConnection, sqliteConnectionOf } from "#src/platform/db/kernel/drivers/sqlite";
import { isInMemoryDbPath } from "@jini-ai/db/data-modules";
import { resolveSiteStorage } from "#src/platform/site-dir/site-storage";
import { resolveWorkspace } from "#src/platform/site-dir/resolve-workspace";
import type { SiteStore } from "../../runtime/composition/open-site-store.js";
import { drainBootReadiness, type BootReadiness } from "../helpers/unrun-site-boot.js";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { workspaces } from "#src/platform/db/schema.sqlite";
import { PGLITE_DATA_DIR_NAME } from "../../runtime/composition/open-site-store.js";
import { initSite } from "../../runtime/composition/site-dir.js";
import { defaultPgliteSocketDir } from "#src/platform/db/kernel/drivers/pglite-owner";

/**
 * @file D10 fix — `createSiteRouteDepsForWorkspace`, the helper `assistant/agent-daemon-server.ts`
 * uses to bind to the SAME workspace the main process already resolved (via `TOVU_WORKSPACE`)
 * instead of independently re-deriving `resolveWorkspace`'s default answer on its own connection.
 *
 * Sibling to `create-sqlite-route-deps-overrides.integration.test.ts` (that file certifies
 * `createSiteRouteDeps`'s own `overrides` contract; this one certifies the NEW function built on
 * top of it) — same temp-db conventions, deliberately not folded into that file since it is scoped
 * to a different certified contract (SPEC-003 C-010) this function does not claim to satisfy.
 *
 * What could NOT be verified here (stated per dispatch instruction, not glossed over): the actual
 * `TOVU_WORKSPACE` env-var plumbing between `src/index.ts`'s `spawnAgentDaemon()` and
 * `agent-daemon-server.ts`'s own module-load-time `process.env.TOVU_WORKSPACE` read — that requires
 * spawning the real daemon child process end to end, which was not exercised. These tests call
 * `createSiteRouteDepsForWorkspace` directly with the same values the env-var plumbing would hand
 * it, certifying the function's own contract in isolation.
 */

function mkTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-deps-for-workspace-"));
  return path.join(dir, "content.db");
}

/**
 * `createSiteRouteDeps` fires several boot-time data-module installs as un-awaited side effects
 * (`identityReady`/`settingsReady`/etc. — see `index.ts`'s own `Promise.all([...])` before it
 * spawns the daemon, same pattern). A test that deletes its temp dir in `finally` before those
 * settle races them against `fs.rmSync`, surfacing as a `SqliteError`/unhandledRejection that fails
 * the NEXT test rather than the one that caused it. Awaiting them first, mirroring `index.ts`,
 * closes the same window here.
 */
async function settle(deps: BootReadiness): Promise<void> {
  await drainBootReadiness(deps);
}

test("workspaceIdOverride undefined: behaves byte-identical to createSiteRouteDeps({}, { dbPath }) — the daemon's existing single-workspace behavior is unaffected when TOVU_WORKSPACE is unset", async () => {
  const dbPath = mkTempDbPath();
  try {
    const deps = await createSiteRouteDepsForWorkspace({ workspaceIdOverride: undefined }, { dbPath });
    assert.equal(deps.workspaceId, "workspace-local", "no override -> same default-resolution result the legacy no-argument call already produces");
    await settle(deps);
  } finally {
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("workspaceIdOverride supplied: resolves to the NAMED workspace, not the default oldest row — proves real propagation, not a passthrough that happens to agree with the default", async () => {
  const dbPath = mkTempDbPath();
  try {
    const seedDb = openContentDb({ filePath: dbPath });
    // `ws-oldest`'s earlier createdAt is what the no-override default path resolves to — pinned
    // and exercised on its own by the two "legacy default" tests in the sibling
    // `create-sqlite-route-deps-overrides.integration.test.ts` file and by this file's own first
    // test above. Not re-verified live here with a second call against the same db file: two
    // `createSiteRouteDeps`-family calls against one on-disk file in quick succession race each
    // other's un-awaited boot-time installers (see `settle` above) — one call per test keeps this
    // isolated to the single property this test exists to prove.
    seedDb.insert(workspaces).values({ id: "ws-oldest", name: "Oldest", slug: "oldest", createdAt: "2026-01-01T00:00:00.000Z" }).run();
    seedDb.insert(workspaces).values({ id: "ws-newer", name: "Newer", slug: "newer", createdAt: "2026-01-02T00:00:00.000Z" }).run();
    seedDb.$client.close();

    const overriddenDeps = await createSiteRouteDepsForWorkspace({ workspaceIdOverride: "ws-newer" }, { dbPath });
    assert.equal(overriddenDeps.workspaceId, "ws-newer", "the override must win over the default oldest-row resolution");
    await settle(overriddenDeps);
  } finally {
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("workspaceIdOverride supplied: the store handed to onStoreOpened closes the composition store, then the borrowed validation connection", async () => {
  const dbPath = mkTempDbPath();
  const opened: SiteStore[] = [];
  let deps: Awaited<ReturnType<typeof createSiteRouteDepsForWorkspace>> | undefined;
  try {
    const seedDb = openContentDb({ filePath: dbPath });
    seedDb.insert(workspaces).values({ id: "ws-hooked", name: "Hooked", slug: "hooked", createdAt: "2026-01-01T00:00:00.000Z" }).run();
    seedDb.$client.close();

    deps = await createSiteRouteDepsForWorkspace({ workspaceIdOverride: "ws-hooked" }, { dbPath, onStoreOpened: ({ store }, _optional = {}) => { opened.push(store); } });
    assert.equal(deps.workspaceId, "ws-hooked");
    assert.equal(opened.length, 1, "the caller's hook receives exactly one owning store");
    const [store] = opened;
    assert.ok(store);
    assert.ok(deps.contentKernel);
    const validationConnection = sqliteConnectionOf({ kernel: deps.contentKernel });
    assert.ok(validationConnection, "the content kernel exposes its SQLite validation connection");
    await settle(deps);
    assert.equal(validationConnection.open, true);
    await store.close();
    assert.equal(validationConnection.open, false, "the wrapper's close releases the borrowed validation connection after the store");
  } finally {
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("workspaceIdOverride names a workspace that does not exist: throws loudly rather than silently falling back to the default — the exact failure mode this fix exists to prevent", async () => {
  const dbPath = mkTempDbPath();
  try {
    const seedDb = openContentDb({ filePath: dbPath });
    seedDb.insert(workspaces).values({ id: "ws-real", name: "Real", slug: "real", createdAt: "2026-01-01T00:00:00.000Z" }).run();
    seedDb.$client.close();

    // Throws before constructing any deps at all (validation runs before `createSiteRouteDeps`
    // is called) — nothing to settle, unlike the other tests here.
    await assert.rejects(
      () => createSiteRouteDepsForWorkspace({ workspaceIdOverride: "ws-does-not-exist" }, { dbPath }),
      /no workspace with id "ws-does-not-exist" exists/,
      "a bad TOVU_WORKSPACE value must crash daemon boot with a clear message, never silently default"
    );
    assert.equal(fs.existsSync(`${dbPath}-wal`), false, "failed workspace validation must close its owned content handle");
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
  } finally {
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("workspaceIdOverride supplied: the db opened for validation is the SAME handle the returned deps read from (not a second, divergent connection)", async () => {
  const dbPath = mkTempDbPath();
  const openedHandles: Awaited<ReturnType<typeof openSiteContentDb>>[] = [];
  let store: SiteStore | undefined;
  let deps: Awaited<ReturnType<typeof createSiteRouteDeps>> | undefined;
  try {
    const seedDb = openContentDb({ filePath: dbPath });
    seedDb.insert(workspaces).values({ id: "ws-shared-handle", name: "Shared Handle", slug: "shared-handle", createdAt: "2026-01-01T00:00:00.000Z" }).run();
    seedDb.$client.close();

    // Execute the real function body with explicit boot ports, as composition-boot-order does.
    // Module mocks require runner flags and replace global imports; this isolates only the opener
    // observation and still composes the real repos over the real returned SQLite connection.
    const source = ts.createSourceFile("deps.ts", fs.readFileSync(new URL("../../runtime/composition/deps.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
    const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "createSiteRouteDepsForWorkspace");
    assert.ok(declaration);
    const compiled = ts.transpileModule(declaration.getText(source).replace(/^export\s+/, ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const composeWithPorts: typeof createSiteRouteDepsForWorkspace = runInNewContext(`${compiled}\ncreateSiteRouteDepsForWorkspace`, {
      assertContentDbFileName, defaultContentDbPath, isInMemoryDbPath, basename: path.basename, dirname: path.dirname, resolveSiteStorage, resolveWorkspace, contentKernel, closeSqliteConnection,
      resolveSiteDirForDatabase: ({ dbPath: file }: { dbPath: string }) => path.dirname(file),
      openSiteContentDb: async ({ dbPath: file }: { dbPath: string }) => {
        const opened = await openSiteContentDb({ dbPath: file });
        openedHandles.push(opened);
        return opened;
      },
      createSiteRouteDeps,
    });
    deps = await composeWithPorts({ workspaceIdOverride: "ws-shared-handle" }, { dbPath, onStoreOpened: ({ store: opened }, _optional = {}) => { store = opened; } });
    assert.equal(openedHandles.length, 1, "validation and composition must open only one connection");
    const [validationConnection] = openedHandles;
    assert.ok(validationConnection);
    assert.ok(deps.contentKernel);
    assert.equal(sqliteConnectionOf({ kernel: deps.contentKernel }), validationConnection.$client, "the composed kernel must use the validation connection itself");
    const found = await deps.workspaceRepo.findById({ id: "ws-shared-handle" });
    assert.ok(found, "the returned deps must read from the same on-disk db the override was validated against");
    assert.equal(found?.name, "Shared Handle");
    await settle(deps);
    await store?.close();
    store = undefined;
    assert.equal(validationConnection.$client.open, false, "the helper's teardown closes the borrowed validation connection last");
  } finally {
    if (deps) await settle(deps);
    await store?.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

/** Transpile one named `deps.ts` function and bind it to explicit boot ports (the file's established seam above). */
function compileDepsFunction<T>(name: string, ports: Record<string, unknown>): T {
  const source = ts.createSourceFile("deps.ts", fs.readFileSync(new URL("../../runtime/composition/deps.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration, `deps.ts must declare ${name}`);
  const compiled = ts.transpileModule(declaration.getText(source).replace(/^export\s+/, ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return runInNewContext(`${compiled}\n${name}`, ports) as T;
}

test("workspaceIdOverride on a Postgres/PGlite site: no SQLite handle is opened; the override is handed to the composition as requestedWorkspaceId", async () => {
  const dbPath = mkTempDbPath();
  const storageLookups: string[] = [];
  const composeCalls: Array<{ required: unknown; optional: { dbPath: string; overrides: Record<string, unknown> } }> = [];
  const composed = { marker: "pglite-deps" };
  const onStoreOpened = (_required: { store: SiteStore }, _optional?: Record<string, never>): void => {};
  try {
    const composeWithPorts = compileDepsFunction<typeof createSiteRouteDepsForWorkspace>("createSiteRouteDepsForWorkspace", {
      assertContentDbFileName, defaultContentDbPath, isInMemoryDbPath,
      resolveSiteDirForDatabase: ({ dbPath: file }: { dbPath: string }) => path.dirname(file),
      resolveSiteStorage: ({ siteDir }: { siteDir: string }) => { storageLookups.push(siteDir); return { kind: "pglite" }; },
      openSiteContentDb: async () => { throw new Error("a non-SQLite site must never open a SQLite validation handle"); },
      resolveWorkspace: async () => { throw new Error("the composition validates the id against its own store"); },
      createSiteRouteDeps: async (required: unknown, optional: { dbPath: string; overrides: Record<string, unknown> }) => {
        composeCalls.push({ required, optional });
        return composed;
      },
    });
    const deps = await composeWithPorts({ workspaceIdOverride: "ws-pg" }, { dbPath, onStoreOpened });
    assert.equal(deps, composed);
    assert.deepEqual(storageLookups, [path.dirname(dbPath)]);
    assert.equal(composeCalls.length, 1);
    const [call] = composeCalls;
    assert.deepEqual({ ...call!.optional, overrides: { ...call!.optional.overrides } },
      { dbPath, overrides: { onStoreOpened, requestedWorkspaceId: "ws-pg", storeRole: "owner" } });
  } finally {
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("workspaceIdOverride supplied: a composition failure AFTER validation closes the opener's own connection and rethrows the same error", async () => {
  const dbPath = mkTempDbPath();
  const openedHandles: Awaited<ReturnType<typeof openSiteContentDb>>[] = [];
  const failure = new Error("compose-failed");
  const composedFor: Array<string | undefined> = [];
  try {
    const seedDb = openContentDb({ filePath: dbPath });
    seedDb.insert(workspaces).values({ id: "ws-compose-fails", name: "Compose Fails", slug: "compose-fails", createdAt: "2026-01-01T00:00:00.000Z" }).run();
    seedDb.$client.close();
    const composeWithPorts = compileDepsFunction<typeof createSiteRouteDepsForWorkspace>("createSiteRouteDepsForWorkspace", {
      assertContentDbFileName, defaultContentDbPath, isInMemoryDbPath, resolveSiteStorage, resolveWorkspace, contentKernel, closeSqliteConnection,
      resolveSiteDirForDatabase: ({ dbPath: file }: { dbPath: string }) => path.dirname(file),
      openSiteContentDb: async ({ dbPath: file }: { dbPath: string }) => {
        const opened = await openSiteContentDb({ dbPath: file });
        openedHandles.push(opened);
        return opened;
      },
      createSiteRouteDeps: async (_required: unknown, optional: { overrides: { workspaceId?: string } }) => {
        composedFor.push(optional.overrides.workspaceId);
        throw failure;
      },
    });
    await assert.rejects(() => composeWithPorts({ workspaceIdOverride: "ws-compose-fails" }, { dbPath }), (error) => error === failure);
    assert.deepEqual(composedFor, ["ws-compose-fails"], "the validated id reaches the composition before it fails");
    assert.equal(openedHandles.length, 1);
    assert.equal(openedHandles[0]!.$client.open, false, "the failed composition must not leak the validation connection");
  } finally {
    for (const handle of openedHandles) if (handle.$client.open) handle.$client.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("chat-orphan boot warning: a failing SQLite orphan count is logged once and never fails boot; non-SQLite stores skip the count", async () => {
  const counted: Array<{ contentDbPath: string; chatDbPath: string }> = [];
  const logged: Array<{ message: string }> = [];
  let failWith: Error | undefined = new Error("chat.db is locked");
  type Warn = (required: { dbPath: string; store: { storage: { kind: string } }; kernel: unknown; chatDbPath: string }) => Promise<void>;
  const warn = compileDepsFunction<Warn>("warnCompositionChatOrphans", {
    warnOnOrphanedChatRows: async ({ contentDbPath, chatDbPath }: { contentDbPath: string; chatDbPath: string }) => {
      counted.push({ contentDbPath, chatDbPath });
      if (failWith) throw failWith;
    },
    consoleLogger: { error: (entry: { message: string }) => { logged.push({ message: entry.message }); } },
  });
  const kernel = { marker: "content-kernel" };

  await warn({ dbPath: "/site/content.db", store: { storage: { kind: "sqlite" } }, kernel, chatDbPath: "/site/chat.db" });
  assert.deepEqual(counted, [{ contentDbPath: "/site/content.db", chatDbPath: "/site/chat.db" }]);
  assert.deepEqual(logged, [{ message: "warnOnOrphanedChatRows failed at boot: chat.db is locked" }]);

  failWith = undefined;
  await warn({ dbPath: "/site/content.db", store: { storage: { kind: "sqlite" } }, kernel, chatDbPath: "/site/chat.db" });
  assert.equal(counted.length, 2);
  assert.equal(logged.length, 1, "a successful count logs nothing");

  await warn({ dbPath: "/site/content.db", store: { storage: { kind: "pglite" } }, kernel, chatDbPath: "/site/chat.db" });
  assert.equal(counted.length, 2, "a PGlite/Postgres site never had chat rows in its content tables");
});

test("workspaceIdOverride on a real PGlite site folder: the override reaches the composition, which refuses an unknown id and composes a known one through the caller's store hook", async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-deps-for-workspace-pglite-"));
  const siteDir = path.join(parent, "site");
  const socketDir = defaultPgliteSocketDir({ dataDir: path.join(siteDir, PGLITE_DATA_DIR_NAME) });
  t.after(() => {
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(socketDir, { recursive: true, force: true });
  });
  await initSite({ dir: siteDir, name: "Deps for workspace pglite", storage: { kind: "pglite" } });
  const dbPath = path.join(siteDir, "content.db");
  const opened: SiteStore[] = [];
  const onStoreOpened = ({ store }: { store: SiteStore }, _optional?: Record<string, never>): void => { opened.push(store); };

  try {
    // Dropping the override would resolve the default workspace and succeed instead.
    await assert.rejects(
      () => createSiteRouteDepsForWorkspace({ workspaceIdOverride: "ws-pg-missing" }, { dbPath, onStoreOpened }),
      /no workspace with id "ws-pg-missing" exists/,
    );
    for (const store of opened.splice(0)) await store.close();

    const deps = await createSiteRouteDepsForWorkspace({ workspaceIdOverride: "workspace-local" }, { dbPath, onStoreOpened });
    assert.equal(deps.workspaceId, "workspace-local");
    assert.equal(opened.length, 1, "the caller's hook receives the PGlite store the composition opened");
    assert.equal(opened[0]!.storage.kind, "pglite");
    assert.equal(fs.existsSync(dbPath), false, "a PGlite site never opens a SQLite content.db to validate the id");
    await settle(deps);
  } finally {
    for (const store of opened) await store.close();
  }
});
