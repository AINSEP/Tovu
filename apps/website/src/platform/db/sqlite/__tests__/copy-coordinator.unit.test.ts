import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import type { DatabaseCopy } from "@jini-ai/db/sqlite";
import { createCopyCoordinator, quickCheckSqliteCopy, type DatabaseCopyFs } from "@jini-ai/db/sqlite";
import { listMigrationCopies, pruneMigrationCopies, sqliteCopyPorts, type PruneMigrationCopiesRequired, type ReadonlySqliteOpener } from "../copy-coordinator.js";

const OPS = path.resolve("/ops-unit");
const A = "pre-migrations-2026-01-02T03-04-05-006Z.db";
const B = "pre-migrations-2026-01-01T00-00-00-000Z.db";

type Entry = { size: number; file?: boolean } | "lstat-fails";

/** In-memory ops folder: every name is a path under OPS; `unlink` records and may fail with a code. */
function fakeFs(entries: Record<string, Entry>, { unlinkCode }: { unlinkCode?: string } = {}) {
  const unlinked: string[] = [];
  const fs: DatabaseCopyFs = {
    readdir: async () => Object.keys(entries).filter(name => !name.includes("-wal") && !name.includes("-shm")),
    lstat: async file => {
      const entry = entries[path.basename(file)];
      if (entry === undefined || entry === "lstat-fails") throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return { size: entry.size, isFile: () => entry.file ?? true };
    },
    unlink: async file => {
      unlinked.push(file);
      if (unlinkCode) throw Object.assign(new Error(unlinkCode), { code: unlinkCode });
    },
  };
  return { fs, unlinked };
}

function pruneArgs(fs: DatabaseCopyFs, overrides: Partial<PruneMigrationCopiesRequired> = {}): PruneMigrationCopiesRequired & { verified: string[] } {
  const verified: string[] = [];
  return {
    verified,
    opsDir: OPS,
    verify: async ({ path: file }) => { verified.push(file); return true; },
    held: () => new Set<string>(),
    listProtected: async () => [],
    fs,
    selectCopies: ({ copies, verifiedNewest }) => copies.filter(copy => copy.filePath !== verifiedNewest),
    ...overrides,
  };
}

test("overlapping holds on one copy keep it held until the last hold ends", async () => {
  const coordinator = createCopyCoordinator({}, {});
  const file = path.join(OPS, A);
  let releaseFirst!: () => void;
  const first = coordinator.holdCopy({ path: file, work: () => new Promise<string>(resolve => { releaseFirst = () => resolve("first"); }) });
  let heldInsideSecond: string[] = [];
  const second = coordinator.holdCopy({ path: file, work: async () => {
    heldInsideSecond = [...coordinator.held()];
    return "second";
  } });
  assert.equal(await second, "second");
  assert.deepEqual(heldInsideSecond, [file]);
  assert.deepEqual([...coordinator.held()], [file], "the first hold is still open after the second ended");
  releaseFirst();
  assert.equal(await first, "first");
  assert.deepEqual([...coordinator.held()], []);
});

test("listing skips non-files, unreadable entries, impossible stamps and foreign names, and adds sidecar bytes", async () => {
  const { fs } = fakeFs({
    [A]: { size: 100 },
    [`${A}-wal`]: { size: 7 },
    [`${A}\n`]: { size: 8 },
    [B]: { size: 50, file: false },
    "pre-migrations-2026-01-03T00-00-00-000Z.db": "lstat-fails",
    "pre-migrations-2026-13-45T00-00-00-000Z.db": { size: 9 },
    "notes.txt": { size: 1 },
  });
  assert.deepEqual(await listMigrationCopies({ opsDir: OPS, fs }), [
    { filePath: path.join(OPS, A), createdAt: Date.parse("2026-01-02T03:04:05.006Z"), bytes: 107 },
  ]);
});

test("pruning removes nothing and verifies nothing when there is no copy or the anchor is not the newest", async () => {
  const empty = pruneArgs(fakeFs({}).fs);
  assert.deepEqual(await pruneMigrationCopies(empty), { removed: 0, freedBytes: 0 });
  const { fs, unlinked } = fakeFs({ [A]: { size: 10 }, [B]: { size: 20 } });
  const stale = pruneArgs(fs, { justWritten: path.join(OPS, B) });
  assert.deepEqual(await pruneMigrationCopies(stale), { removed: 0, freedBytes: 0 });
  assert.deepEqual([empty.verified, stale.verified, unlinked], [[], [], []]);
});

test("pruning removes an older copy with its sidecars, anchored on a verified justWritten copy", async () => {
  const { fs, unlinked } = fakeFs({ [A]: { size: 10 }, [B]: { size: 20 }, [`${B}-shm`]: { size: 3 } });
  const args = pruneArgs(fs, { justWritten: path.join(OPS, A) });
  assert.deepEqual(await pruneMigrationCopies(args), { removed: 1, freedBytes: 23 });
  assert.deepEqual(args.verified, [path.join(OPS, A)]);
  const old = path.join(OPS, B);
  assert.deepEqual(unlinked, [old, `${old}-wal`, `${old}-shm`]);
});

test("an aborted pass and a copy held after selection are both skipped", async () => {
  const { fs, unlinked } = fakeFs({ [A]: { size: 10 }, [B]: { size: 20 } });
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await pruneMigrationCopies(pruneArgs(fs), { signal: aborted.signal }), { removed: 0, freedBytes: 0 });
  let calls = 0;
  // Selection (via listProtected/held) sees nothing held; the per-victim check then sees the copy held.
  const heldLater = pruneArgs(fs, { held: () => (++calls > 1 ? new Set([path.join(OPS, B)]) : new Set<string>()) });
  assert.deepEqual(await pruneMigrationCopies(heldLater), { removed: 0, freedBytes: 0 });
  assert.equal(calls, 2);
  assert.deepEqual(unlinked, []);
});

test("a victim the selector returns without listed bytes counts as removed with zero freed bytes", async () => {
  const { fs, unlinked } = fakeFs({ [A]: { size: 10 } });
  const bare: DatabaseCopy = { filePath: path.join(OPS, B), createdAt: 0 };
  const args = pruneArgs(fs, { selectCopies: () => [bare] });
  assert.deepEqual(await pruneMigrationCopies(args), { removed: 1, freedBytes: 0 });
  assert.equal(unlinked[0], bare.filePath);
});

test("an unlink failure other than a missing file propagates out of the pass", async () => {
  const { fs, unlinked } = fakeFs({ [A]: { size: 10 }, [B]: { size: 20 } }, { unlinkCode: "EACCES" });
  await assert.rejects(pruneMigrationCopies(pruneArgs(fs)), { code: "EACCES" });
  assert.deepEqual(unlinked, [path.join(OPS, B)]);
});

test("quick_check is true only for an exact ok and false when the copy cannot be opened", async () => {
  const opened: Array<{ file: string; options: unknown }> = [];
  let closed = 0;
  const openWith = (answer: unknown): ReadonlySqliteOpener => (file, options) => {
    opened.push({ file, options });
    return { pragma: () => answer, prepare: () => { throw new Error("unused"); }, close: () => { closed += 1; } };
  };
  assert.equal(await quickCheckSqliteCopy({ path: "/c.db", open: openWith("ok") }), true);
  assert.equal(await quickCheckSqliteCopy({ path: "/c.db", open: openWith("*** in database main ***") }), false);
  assert.equal(closed, 2);
  assert.deepEqual(opened[0], { file: "/c.db", options: { readonly: true, fileMustExist: true } });
  const refuse: ReadonlySqliteOpener = () => { throw new Error("SQLITE_NOTADB"); };
  assert.equal(await quickCheckSqliteCopy({ path: "/torn.db", open: refuse }), false);
});

test("a missing ops folder lists nothing while any other read error propagates", async () => {
  const failing = (code: string): Pick<DatabaseCopyFs, "readdir" | "lstat"> => ({
    readdir: async () => { throw Object.assign(new Error(code), { code }); },
    lstat: async () => { throw new Error("unused"); },
  });
  assert.deepEqual(await listMigrationCopies({ opsDir: OPS, fs: failing("ENOENT") }), []);
  await assert.rejects(listMigrationCopies({ opsDir: OPS, fs: failing("EACCES") }), { code: "EACCES" });
});

test("a verifier that throws counts as an unrecoverable anchor and removes nothing", async () => {
  const { fs, unlinked } = fakeFs({ [A]: { size: 10 }, [B]: { size: 20 } });
  const args = pruneArgs(fs, { verify: async () => { throw new Error("SQLITE_CORRUPT"); } });
  assert.deepEqual(await pruneMigrationCopies(args), { removed: 0, freedBytes: 0 });
  assert.deepEqual(unlinked, []);
});

test("a failed held restore releases the copy before the next publication", async () => {
  const coordinator = createCopyCoordinator({}, {});
  const file = path.join(OPS, B);
  const failure = new Error("restore read failed");
  let heldDuringRestore: string[] = [];

  await assert.rejects(coordinator.holdCopy({ path: file, work: async () => {
    heldDuringRestore = [...coordinator.held()];
    throw failure;
  } }), error => error === failure);

  assert.deepEqual(heldDuringRestore, [file]);
  assert.deepEqual([...coordinator.held()], []);
  // w2-209 cut withCopyPublication (a pure forward); runExclusive is the same publication lane.
  const result = await coordinator.runExclusive({ opsDir: OPS, work: async () => {
    return { held: [...coordinator.held()], published: "replacement" };
  } });
  assert.deepEqual(result, { held: [], published: "replacement" });
});

test("quick_check read failure closes its read-only handle and reports the copy unrecoverable", async () => {
  const calls: unknown[] = [];
  const failure = new Error("malformed database page");
  const open: ReadonlySqliteOpener = (file, options) => {
    calls.push({ file, options });
    return {
      pragma: (source, pragmaOptions) => { calls.push({ source, options: pragmaOptions }); throw failure; },
      prepare: () => { throw new Error("quick_check must use pragma"); },
      close: () => { calls.push("closed"); },
    };
  };

  assert.equal(await quickCheckSqliteCopy({ path: "/copies/unreadable.db", open }), false);
  assert.deepEqual(calls, [
    { file: "/copies/unreadable.db", options: { readonly: true, fileMustExist: true } },
    { source: "quick_check", options: { simple: true } },
    "closed",
  ]);
});

test("copy ports verify the requested copy without opening a missing journal", async () => {
  const calls: unknown[] = [];
  const copies = createCopyCoordinator({}, {});
  const ports = sqliteCopyPorts({
    copies, journalPath: "/copies/missing-journal.db",
    exists: file => { calls.push({ exists: file }); return false; },
    open: (file, options) => {
      calls.push({ file, options });
      return {
        pragma: (source, pragmaOptions) => { calls.push({ source, options: pragmaOptions }); return "ok"; },
        prepare: () => { throw new Error("a missing journal must not be queried"); },
        close: () => { calls.push("closed"); },
      };
    },
  });

  assert.equal(ports.copies, copies);
  assert.equal(await ports.verify({ path: "/copies/chosen.db" }), true);
  assert.deepEqual(await ports.listProtected(), []);
  assert.deepEqual(calls, [
    { file: "/copies/chosen.db", options: { readonly: true, fileMustExist: true } },
    { source: "quick_check", options: { simple: true } },
    "closed",
    { exists: "/copies/missing-journal.db" },
  ]);
});

test("non-file sidecars contribute no bytes while both regular sidecars are counted", async () => {
  const { fs } = fakeFs({
    [A]: { size: 100 }, [`${A}-wal`]: { size: 7 }, [`${A}-shm`]: { size: 11 },
    [B]: { size: 50 }, [`${B}-wal`]: { size: 999, file: false }, [`${B}-shm`]: { size: 888, file: false },
  });

  assert.deepEqual(await listMigrationCopies({ opsDir: OPS, fs }), [
    { filePath: path.join(OPS, A), createdAt: Date.parse("2026-01-02T03:04:05.006Z"), bytes: 118 },
    { filePath: path.join(OPS, B), createdAt: Date.parse("2026-01-01T00:00:00.000Z"), bytes: 50 },
  ]);
});
