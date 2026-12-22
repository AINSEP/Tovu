import assert from "node:assert/strict";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import * as fsPromises from "node:fs/promises";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createDirectoryTrashAdapter, unhideIfRemoveThrows } from "@jini-ai/cms/trash/adapters/directory";
import { bindProcessIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { reportDirectoryRollbackFailure } from "#src/features/trash/index";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import type { TrashAdapter } from "@jini-ai/cms/trash";
import { InMemoryTrashRepo } from "@jini-ai/cms/trash";
import { createTrashService } from "@jini-ai/cms/trash";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/** The host binding of the rollback reporter, exactly as the composition sites bind it. */

const WS = "workspace-1";
const ENTITY = "plugin";
const ID = "plugin-a";
const AT = "2026-09-22T12:00:00.000Z";

async function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function harness(t: test.TestContext, forget?: (required: { workspaceId: string; entityId: string }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "tovu-directory-trash-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const liveParent = join(root, "plugins");
  const liveDir = join(liveParent, ID);
  const parkedDir = join(root, "plugins-trash", ID);
  await mkdir(liveParent, { recursive: true });

  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY,
    locate: async () => ({
      liveParent,
      liveNames: (await pathExists(liveDir)) ? [ID] : [],
      parkedDir,
    }),
    forget,
  });
  return { adapter, liveDir, liveParent, parkedDir };
}

async function makeLive(liveDir: string): Promise<void> {
  await mkdir(liveDir, { recursive: true });
  await writeFile(join(liveDir, "plugin.json"), "plugin-a");
}

function markerArgs() {
  return { workspaceId: WS, entityId: ID, at: AT, expectedVersion: null };
}

test("hide moves a live directory into its parked directory", async (t) => {
  const { adapter, liveDir, parkedDir } = await harness(t);
  await makeLive(liveDir);

  assert.deepEqual(await adapter.hide(markerArgs()), { ok: true, version: null });
  assert.equal(await pathExists(liveDir), false);
  assert.equal(await readFile(join(parkedDir, ID, "plugin.json"), "utf8"), "plugin-a");
});

test("a second hide reports that the directory is already in Trash", async (t) => {
  const { adapter, liveDir } = await harness(t);
  await makeLive(liveDir);
  await adapter.hide(markerArgs());

  assert.deepEqual(await adapter.hide(markerArgs()), {
    ok: false,
    reason: "blocked",
    code: "ALREADY_IN_TRASH",
    count: 1,
  });
});

test("concurrent hides reserve one park and preserve its single intact tree", async (t) => {
  const { adapter, liveDir, parkedDir } = await harness(t);
  await makeLive(liveDir);
  let entering = 0;
  let release!: () => void;
  const bothEntered = new Promise<void>((resolve) => { release = resolve; });
  const mkdirDirectory = fs.promises.mkdir;
  const reservation = t.mock.method(fs.promises, "mkdir", async (...args: Parameters<typeof fs.promises.mkdir>) => {
    if (String(args[0]) === parkedDir) {
      entering += 1;
      if (entering === 2) release();
      await bothEntered;
    }
    return mkdirDirectory(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { reservation.mock.restore(); syncBuiltinESMExports(); });

  const results = await Promise.all([adapter.hide(markerArgs()), adapter.hide(markerArgs())]);
  assert.equal(entering, 2);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.deepEqual(results.find((result) => !result.ok), {
    ok: false, reason: "blocked", code: "ALREADY_IN_TRASH", count: 1,
  });
  assert.equal(await pathExists(liveDir), false);
  assert.deepEqual(await readdir(parkedDir), [ID]);
  assert.deepEqual(await readdir(join(parkedDir, ID)), ["plugin.json"]);
  assert.equal(await readFile(join(parkedDir, ID, "plugin.json"), "utf8"), "plugin-a");
});

test("hide rolls back the first directory when moving the second directory fails", async (t) => {
  const { liveParent, parkedDir } = await harness(t);
  for (const name of ["first", "second"]) {
    await mkdir(join(liveParent, name));
    await writeFile(join(liveParent, name, "plugin.json"), name);
  }
  const failure = new Error("second rename failed");
  let failedSecond = false;
  // Inject rename directly so the actual adapter stages and restores real directories while only
  // the second forward move fails; module replacement would bypass the production binding seam.
  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY,
    locate: () => ({ liveParent, liveNames: ["first", "second"], parkedDir }),
  }, {
    rename: async (from, to) => {
      if (from === join(liveParent, "second") && !failedSecond) {
        failedSecond = true;
        assert.equal(await readFile(join(parkedDir, "first", "plugin.json"), "utf8"), "first");
        throw failure;
      }
      return fsPromises.rename(from, to);
    },
  });
  await assert.rejects(adapter.hide(markerArgs()), (error) => error === failure);
  assert.equal(failedSecond, true);
  for (const name of ["first", "second"]) {
    assert.equal(await readFile(join(liveParent, name, "plugin.json"), "utf8"), name);
  }
  assert.equal(await pathExists(parkedDir), false);
});

test("hide reports not-found when there is no live directory", async (t) => {
  const { adapter } = await harness(t);
  assert.deepEqual(await adapter.hide(markerArgs()), { ok: false, reason: "not-found" });
});

test("unhide moves the directory back and removes its park", async (t) => {
  const { adapter, liveDir, parkedDir } = await harness(t);
  await makeLive(liveDir);
  await adapter.hide(markerArgs());

  assert.deepEqual(await adapter.unhide(markerArgs()), { ok: true, version: null });
  assert.equal(await readFile(join(liveDir, "plugin.json"), "utf8"), "plugin-a");
  assert.equal(await pathExists(parkedDir), false);
});

test("unhide refuses when a live directory with the same name exists", async (t) => {
  const { adapter, liveDir, parkedDir } = await harness(t);
  await makeLive(liveDir);
  await adapter.hide(markerArgs());
  await makeLive(liveDir);

  assert.deepEqual(await adapter.unhide(markerArgs()), { ok: false, reason: "version-changed" });
  assert.equal(await pathExists(parkedDir), true);
});

test("unhide reports not-found when nothing is parked", async (t) => {
  const { adapter } = await harness(t);
  assert.deepEqual(await adapter.unhide(markerArgs()), { ok: false, reason: "not-found" });
});

test("purge calls forget once and removes the parked tree", async (t) => {
  const forgotten: string[] = [];
  const { adapter, liveDir, parkedDir } = await harness(t, async ({ entityId }) => void forgotten.push(entityId));
  await makeLive(liveDir);
  await adapter.hide(markerArgs());

  assert.equal(await adapter.purge(markerArgs()), "purged");
  assert.deepEqual(forgotten, [ID]);
  assert.equal(await pathExists(parkedDir), false);
});

test("purge reports already-gone without calling forget when nothing is parked", async (t) => {
  let forgetCalls = 0;
  const { adapter } = await harness(t, async () => void (forgetCalls += 1));

  assert.equal(await adapter.purge(markerArgs()), "already-gone");
  assert.equal(forgetCalls, 0);
});

test("purge restores the parked directory when forget throws, and a retry removes it without staging residue", async (t) => {
  const forgotten: { workspaceId: string; entityId: string }[] = [];
  let rejectForget = true;
  const { adapter, liveDir, parkedDir } = await harness(t, async (required) => {
    forgotten.push(required);
    if (rejectForget) throw new Error("forget failed");
  });
  await makeLive(liveDir);
  await adapter.hide(markerArgs());

  await assert.rejects(() => adapter.purge(markerArgs()), { constructor: Error, message: "forget failed" });
  assert.equal(await readFile(join(parkedDir, ID, "plugin.json"), "utf8"), "plugin-a");
  assert.equal(await pathExists(liveDir), false);
  assert.deepEqual(await readdir(join(parkedDir, "..")), [ID]);
  assert.deepEqual(forgotten, [{ workspaceId: WS, entityId: ID }]);

  rejectForget = false;
  assert.equal(await adapter.purge(markerArgs()), "purged");
  assert.equal(await pathExists(parkedDir), false);
  assert.equal(await pathExists(liveDir), false);
  assert.deepEqual(await readdir(join(parkedDir, "..")), []);
  assert.deepEqual(forgotten, [{ workspaceId: WS, entityId: ID }, { workspaceId: WS, entityId: ID }]);
});

test("hide and unhide preserve a frozen directory's root mode", async (t) => {
  const { adapter, liveDir, parkedDir } = await harness(t);
  await makeLive(liveDir);
  await chmod(join(liveDir, "plugin.json"), 0o444);
  await chmod(liveDir, 0o555);

  await adapter.hide(markerArgs());
  assert.equal((await stat(join(parkedDir, ID))).mode & 0o777, 0o555);
  await adapter.unhide(markerArgs());
  assert.equal((await stat(liveDir)).mode & 0o777, 0o555);
  await chmod(liveDir, 0o755);
});

test("directory adapter works through trash, list, restore, re-trash, and purge", async (t) => {
  const forgotten: string[] = [];
  const { adapter, liveDir, parkedDir } = await harness(t, async ({ entityId }) => void forgotten.push(entityId));
  await makeLive(liveDir);
  const repo = new InMemoryTrashRepo({});
  const adapters = new Map<string, TrashAdapter>([[ENTITY, adapter]]);
  let sequence = 0;
  const trash = createTrashService({
    repo,
    adapters,
    idGen: { newId: () => `trash-${(sequence += 1)}` },
    transaction: ({ work }) => (<T>(fn: () => Promise<T>) => fn())(work),
    entityPolicy: ({ entityType }) => (adapters).has(entityType)
  }, { retentionDays: TRASH_RETENTION_DAYS, onError: ({ error }) => console.error("[trash] onChanged hook failed; the trash/restore/purge it followed already committed", error) });
  const required = {
    workspaceId: WS,
    entityType: ENTITY,
    entityId: ID,
    actor: { principalId: "principal-1" },
    display: { title: "Plugin A" },
    at: AT,
    expectedVersion: null,
  };

  assert.deepEqual(await trash.trash(required), { ok: true, version: null });
  const firstPage = await trash.list({ workspaceId: WS, now: AT, limit: 10 });
  assert.equal(firstPage.items.length, 1);
  assert.equal(firstPage.items[0]?.displayTitle, "Plugin A");

  assert.equal(await trash.restore({ workspaceId: WS, entityType: ENTITY, entityId: ID, at: AT }), "restored");
  assert.equal(await pathExists(liveDir), true);
  assert.deepEqual(await trash.trash(required), { ok: true, version: null });
  const secondPage = await trash.list({ workspaceId: WS, now: AT, limit: 10 });
  const trashId = secondPage.items[0]?.id;
  assert.ok(trashId);

  assert.deepEqual(
    await trash.purgeSelected({
      workspaceId: WS,
      ids: [trashId],
      actor: { principalId: "principal-1" },
      authorizeItem: async () => true,
    }),
    { purged: 1, results: [{ id: trashId, outcome: "purged" }] },
  );
  assert.equal(await pathExists(parkedDir), false);
  assert.deepEqual(forgotten, [ID]);
});

test("unhideIfRemoveThrows moves the folder back when the Trash row write throws after hide", async (t) => {
  const { adapter, liveDir, parkedDir } = await harness(t);
  await makeLive(liveDir);
  const remove = unhideIfRemoveThrows({ adapter, onRollbackError: reportDirectoryRollbackFailure, remove: async (required: { workspaceId: string; id: string; at: string; }) => {
    assert.deepEqual(await adapter.hide({ workspaceId: required.workspaceId, entityId: required.id, at: required.at, expectedVersion: null }), { ok: true, version: null });
    throw new Error("trash row insert failed");
  } });

  await assert.rejects(remove({ workspaceId: WS, id: ID, at: AT }), /trash row insert failed/);
  assert.equal(await readFile(join(liveDir, "plugin.json"), "utf8"), "plugin-a");
  assert.equal(await pathExists(parkedDir), false);
});

test("unhideIfRemoveThrows reports the rollback error once and preserves the remove error", async (t) => {
  const { adapter } = await harness(t);
  const removeError = new Error("trash row insert failed");
  const rollbackError = new Error("directory restore failed");
  const { reporter, records } = recordingComposedReporter();
  t.after(() => { bindProcessIncidentReporter({ reporter: undefined }); });
  bindProcessIncidentReporter({ reporter });
  const log = t.mock.method(console, "error", () => {});
  const remove = unhideIfRemoveThrows({
    adapter: { ...adapter, unhide: async () => { throw rollbackError; } },
    onRollbackError: reportDirectoryRollbackFailure,
    remove: async () => { throw removeError; },
  });

  await assert.rejects(remove({ workspaceId: WS, id: ID, at: AT }), (error) => error === removeError);
  assert.equal(log.mock.callCount(), 1);
  const [line, ...rest] = log.mock.calls[0]!.arguments;
  const errorId = String(line).match(/^\[trash\] Could not unhide the directory after a failed removal\. \(error (ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4})\)$/)?.[1];
  assert.ok(errorId, String(line));
  assert.deepEqual(rest, [], "the line carries the reference only; the error stays in the incident record");
  assert.equal(records.length, 1);
  const { meta } = records[0]![1] as { meta: { errorId: string; diagnostic: string } };
  assert.equal(meta.errorId, errorId);
  assert.match(meta.diagnostic, /directory restore failed/);
});

test("hide refuses a parking root that resolves inside the live parent through a symlink", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tovu-directory-trash-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const liveParent = join(root, "plugins");
  const liveDir = join(liveParent, ID);
  await makeLive(liveDir);
  await mkdir(join(liveParent, "inner"));
  await symlink(join(liveParent, "inner"), join(root, "plugins-trash"));
  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY,
    locate: () => ({ liveParent, liveNames: [ID], parkedDir: join(root, "plugins-trash", ID) }),
  });

  await assert.rejects(adapter.hide(markerArgs()), /resolves inside live parent/);
  assert.equal(await pathExists(liveDir), true);
});

// L128 pins: exercise the shared staging lifecycle through real filesystem operations.
for (const operation of ["hide", "unhide"] as const) {
  for (const afterRename of [false, true]) {
    test(`${operation} rolls back every staged root when the second rename throws ${afterRename ? "after moving (reported, not fixed)" : "before moving"}`, async (t) => {
      const { liveParent, parkedDir } = await harness(t);
      const source = operation === "hide" ? liveParent : parkedDir;
      const destination = operation === "hide" ? parkedDir : liveParent;
      await mkdir(source, { recursive: true });
      for (const name of ["first", "second"]) await makeLive(join(source, name));
      const failure = new Error("staged move failed");
      const adapter = createDirectoryTrashAdapter({
        entityType: ENTITY,
        locate: () => ({ liveParent, parkedDir, liveNames: operation === "hide" ? ["first", "second"] : [] }),
      }, {
        rename: async (from, to) => {
          if (from === join(source, "second")) {
            if (afterRename) await fsPromises.rename(from, to);
            throw failure;
          }
          await fsPromises.rename(from, to);
        },
      });
      if (!afterRename) {
        await assert.rejects(adapter[operation](markerArgs()), (error) => error === failure);
      } else if (operation === "hide") {
        // moveDir's finally chmod still addresses the old path when the rename port moved then
        // threw. Its ENOENT masks the original error, which hide classifies as not-found.
        assert.deepEqual(await adapter.hide(markerArgs()), { ok: false, reason: "not-found" });
      } else {
        await assert.rejects(adapter.unhide(markerArgs()), { code: "ENOENT" });
      }
      for (const name of ["first", "second"]) {
        assert.equal(await readFile(join(source, name, "plugin.json"), "utf8"), "plugin-a");
        assert.equal(await pathExists(join(destination, name)), false);
      }
      assert.equal(await pathExists(parkedDir), operation === "unhide");
    });
  }
}

test("hide maps a vanished source to not-found after rolling back earlier roots", async (t) => {
  const { liveParent, parkedDir } = await harness(t);
  for (const name of ["first", "second"]) await makeLive(join(liveParent, name));
  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY, locate: () => ({ liveParent, parkedDir, liveNames: ["first", "second"] }),
  }, {
    rename: async (from, to) => {
      if (from === join(liveParent, "second")) throw Object.assign(new Error("vanished"), { code: "ENOENT" });
      await fsPromises.rename(from, to);
    },
  });
  assert.deepEqual(await adapter.hide(markerArgs()), { ok: false, reason: "not-found" });
  assert.equal(await pathExists(join(liveParent, "first")), true);
  assert.equal(await pathExists(parkedDir), false);
});

test("hide validates every listed source before staging any root", async (t) => {
  const { liveParent, parkedDir } = await harness(t);
  await makeLive(join(liveParent, "first"));
  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY, locate: () => ({ liveParent, parkedDir, liveNames: ["first", "missing"] }),
  });
  assert.deepEqual(await adapter.hide(markerArgs()), { ok: false, reason: "not-found" });
  assert.equal(await pathExists(join(liveParent, "first")), true);
  assert.equal(await pathExists(parkedDir), false);
});

test("unhide refuses an empty park and a destination collision even when locate lists no live names", async (t) => {
  const { liveParent, parkedDir } = await harness(t);
  await mkdir(parkedDir, { recursive: true });
  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY, locate: () => ({ liveParent, parkedDir, liveNames: [] }),
  });
  assert.deepEqual(await adapter.unhide(markerArgs()), { ok: false, reason: "not-found" });
  await makeLive(join(parkedDir, ID));
  await makeLive(join(liveParent, ID));
  assert.deepEqual(await adapter.unhide(markerArgs()), { ok: false, reason: "version-changed" });
  assert.equal(await pathExists(join(parkedDir, ID)), true);
});

test("hide accepts parking below a live child starting with two dots (reported, not fixed)", async (t) => {
  const { liveParent } = await harness(t);
  const parkedDir = join(liveParent, "..cache", "park");
  await makeLive(join(liveParent, ID));
  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY, locate: () => ({ liveParent, parkedDir, liveNames: [ID] }),
  });
  assert.deepEqual(await adapter.hide(markerArgs()), { ok: true, version: null });
  assert.equal(await readFile(join(parkedDir, ID, "plugin.json"), "utf8"), "plugin-a");
});

test("hide gives an empty existing park the minimum blocked count before considering missing live roots", async (t) => {
  const { liveParent, parkedDir } = await harness(t);
  await mkdir(parkedDir, { recursive: true });
  const adapter = createDirectoryTrashAdapter({
    entityType: ENTITY, locate: () => ({ liveParent, parkedDir, liveNames: ["missing"] }),
  });
  assert.deepEqual(await adapter.hide(markerArgs()), { ok: false, reason: "blocked", code: "ALREADY_IN_TRASH", count: 1 });
});

test("cross-filesystem refusal retains cause and restores the original directory mode", async t => {
  const { liveParent, liveDir, parkedDir } = await harness(t);
  await makeLive(liveDir);
  await chmod(liveDir, 0o500);
  const cause = Object.assign(new Error("cross-device canary"), { code: "EXDEV" });
  const adapter = createDirectoryTrashAdapter({ entityType: ENTITY, locate: () => ({ liveParent, parkedDir, liveNames: [ID] }) }, {
    rename: async () => { throw cause; },
  });
  await assert.rejects(adapter.hide(markerArgs()), error => error instanceof Error && error.cause === cause && /across filesystems/.test(error.message));
  assert.equal((await stat(liveDir)).mode & 0o777, 0o500);
  assert.equal(await pathExists(liveDir), true);
  await chmod(liveDir, 0o700); // so the harness can delete it
});

// Mutation: bind the host reporter's sink to `console.error(message, error)` (raw error) -> the secret assertion is RED.
test("the host rollback reporter logs the unhide failure with the error redacted, never the raw object", () => {
  const lines: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { lines.push(args); };
  try { reportDirectoryRollbackFailure({ error: new TypeError("EACCES token=fixture_secret") }); } finally { console.error = original; }
  assert.equal(lines.length, 1);
  assert.match(String(lines[0][0]), /^\[trash\] Could not unhide the directory after a failed removal\.( \(error ERR-[0-9A-F-]+\))?$/);
  assert.equal(JSON.stringify(lines[0]).includes("fixture_secret"), false);
});
