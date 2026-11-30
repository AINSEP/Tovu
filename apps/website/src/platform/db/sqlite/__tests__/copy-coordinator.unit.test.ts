import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import type { DatabaseCopy } from "@jini-ai/db/sqlite";
import {
  createCopyCoordinator,
  listMigrationCopies,
  pruneMigrationCopies,
  quickCheckSqliteCopy,
  type DatabaseCopyFs,
  type PruneMigrationCopiesRequired,
  type ReadonlySqliteOpener,
} from "../copy-coordinator.js";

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

test("queued copy work survives a rejected predecessor while other ops folders remain independent", async () => {
  const coordinator = createCopyCoordinator({}, {});
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const failure = new Error("copy publication refused by the storage fixture");
  const first = coordinator.runExclusive({ opsDir: OPS, work: async () => {
    events.push("first");
    entered.resolve();
    await release.promise;
    throw failure;
  } });
  const rejected = assert.rejects(first, error => error === failure);
  await entered.promise;
  const queued = coordinator.withCopyPublication({ opsDir: `${OPS}${path.sep}.`, work: async () => {
    events.push("queued");
    return "published";
  } });
  assert.equal(await coordinator.runExclusive({ opsDir: path.join(OPS, "other"), work: async () => {
    events.push("other");
    return "independent";
  } }), "independent");
  assert.deepEqual(events, ["first", "other"], "same-folder work waits for the rejected caller to settle");
  release.resolve();
  await rejected;
  assert.equal(await queued, "published");
  assert.deepEqual(events, ["first", "other", "queued"]);
});

test("a rejected nested hold releases its count without releasing the outer copy hold", async () => {
  const coordinator = createCopyCoordinator({}, {});
  const file = path.join(OPS, A);
  const failure = new Error("restore verification refused by the storage fixture");
  const result = await coordinator.holdCopy({ path: file, work: async () => {
    assert.deepEqual([...coordinator.held()], [file]);
    await assert.rejects(coordinator.holdCopy({ path: `${OPS}${path.sep}.${path.sep}${A}`, work: async () => {
      assert.deepEqual([...coordinator.held()], [file]);
      throw failure;
    } }), error => error === failure);
    const snapshot = coordinator.held();
    assert.deepEqual([...snapshot], [file], "the outer restore still protects the copy after rejection");
    assert.ok(snapshot instanceof Set);
    snapshot.clear();
    assert.deepEqual([...coordinator.held()], [file], "callers cannot clear the coordinator's hold counts");
    return "restored";
  } });
  assert.equal(result, "restored");
  assert.deepEqual([...coordinator.held()], []);
});

test("listing skips non-files, unreadable entries, impossible stamps and foreign names, and adds sidecar bytes", async () => {
  const { fs } = fakeFs({
    [A]: { size: 100 },
    [`${A}-wal`]: { size: 7 },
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
