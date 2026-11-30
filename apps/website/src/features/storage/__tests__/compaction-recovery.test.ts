import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import type { SqliteCompactionMarker } from "@jini-ai/core/contracts/storage";
import { CONTENT_MIGRATIONS } from "#src/platform/db/migrations/index";
import { discardCompactionLeftovers, resolveCompactionAttention, resumeCompactionRestore, type DiscardCompactionLeftoversRequired } from "../compaction-recovery.js";
import { compactionRecoverySqlitePorts, nodeRestoreFs, siteRestoreJournal } from "../compaction-recovery-ports.js";
import type { MaintenanceLease, ResolveCompactionAttentionRequired, RestoreConfirmation, RestoreFs, RestoreJournalEntry } from "../compaction-recovery.types.js";

const KNOWN = CONTENT_MIGRATIONS.slice(0, 2).map((step) => step.id);
const MARKER_AT = 1000;

function writeDb(file: string, { rows, steps }: { rows: number; steps: readonly string[] }): void {
  const db = new Database(file);
  try {
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); CREATE TABLE tovu_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)");
    const note = db.prepare("INSERT INTO notes (body) VALUES (?)");
    for (let index = 0; index < rows; index += 1) note.run(`note ${index}`);
    const step = db.prepare("INSERT INTO tovu_migrations VALUES (?, ?, ?)");
    steps.forEach((id, index) => step.run(id, `sum-${id}`, `2026-01-0${index + 1}`));
  } finally { db.close(); }
}

/** A site whose compaction rewrite failed: the live file (5 rows) differs from the recovery copy (3 rows). */
async function site(t: test.TestContext, { copySteps = KNOWN }: { copySteps?: readonly string[] } = {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "tovu-restore-")));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "data"));
  const mainPath = path.join(dir, "data", "content.db");
  const copy = path.join(dir, "data", `pre-compact-content-${MARKER_AT}.db`);
  writeDb(copy, { rows: 3, steps: copySteps });
  writeDb(mainPath, { rows: 5, steps: KNOWN });
  let marker: SqliteCompactionMarker | undefined = { state: "needs-attention", recoveryCopyPath: copy, at: MARKER_AT, reason: "check failed" };
  const markerStore = { read: async () => marker, clear: async () => { events.push("marker-clear"); marker = undefined; } };
  const events: string[] = [];
  const lease = { attached: null as object | null, held: true, released: 0 };
  const claim = (): MaintenanceLease => ({ attached: lease.attached, isHeld: () => lease.held, release: () => { lease.released += 1; } });
  const oldIdentity = await nodeRestoreFs.identity(mainPath);
  const oldSha = await nodeRestoreFs.sha256(mainPath);
  const copySha = await nodeRestoreFs.sha256(copy);
  const confirmation: RestoreConfirmation = { action: "restore-copy", database: "content", markerAt: MARKER_AT, recoveryCopyPath: copy, mainIdentity: oldIdentity };
  const sqlite = compactionRecoverySqlitePorts({ database: "content" });
  const required: ResolveCompactionAttentionRequired = {
    dir, mainPath, confirmation, claim, marker: markerStore, journal: siteRestoreJournal({ dir, database: "content" }), fs: nodeRestoreFs,
    ...sqlite, holdCopy: ({ work }) => work(), now: () => 2000,
  };
  return { dir, mainPath, copy, required, lease, events, oldIdentity, oldSha, copySha, marker: () => marker };
}

const exists = (file: string) => nodeRestoreFs.exists(file);
const withFs = (required: ResolveCompactionAttentionRequired, patch: Partial<RestoreFs>): ResolveCompactionAttentionRequired => ({ ...required, fs: { ...nodeRestoreFs, ...patch } });

test("restore-copy publishes the copy, keeps the old file and the copy, and clears the marker", async (t) => {
  const s = await site(t);
  const outcome = await resolveCompactionAttention(s.required);
  assert.equal(outcome.status, "restored");
  if (outcome.status !== "restored") return;
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.copySha);
  // The preserved file is the OLD inode, so the swap "rename before link" is caught here.
  assert.equal(await nodeRestoreFs.identity(outcome.preservedPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(outcome.preservedPath), s.oldSha);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha, "the recovery copy is untouched");
  assert.equal(s.marker(), undefined);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.match(outcome.message, /nothing was deleted/);
  assert.equal(s.lease.released, 1);
});

test("failed restore preserves both copies and the attention marker", async (t) => {
  const s = await site(t);
  const required = { ...s.required, inspect: ({ path: file }: { path: string }) => (file.endsWith(".restore.partial") ? "failed" as const : s.required.inspect({ path: file })) };
  const outcome = await resolveCompactionAttention(required);
  assert.equal(outcome.status === "refused" && outcome.reason, "verify-failed");
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(s.marker()?.state, "needs-attention");
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.equal(await s.required.journal.read(), undefined);
});

test("refused while the site serves", async (t) => {
  const s = await site(t);
  s.lease.attached = { pid: 1 };
  const outcome = await resolveCompactionAttention(s.required);
  assert.equal(outcome.status === "refused" && outcome.reason, "running");
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(s.marker()?.state, "needs-attention");
});

test("refused while another connection holds a transaction", async (t) => {
  const s = await site(t);
  const other = new Database(s.mainPath);
  t.after(() => other.close());
  other.exec("BEGIN IMMEDIATE");
  const outcome = await resolveCompactionAttention(s.required);
  other.exec("ROLLBACK");
  assert.equal(outcome.status === "refused" && outcome.reason, "busy");
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(s.marker()?.state, "needs-attention");
});

test("copy with a newer migration than this binary is never published", async (t) => {
  const s = await site(t, { copySteps: [...KNOWN, "9999_from_a_newer_app"] });
  const outcome = await resolveCompactionAttention(s.required);
  assert.equal(outcome.status === "refused" && outcome.reason, "schema-unknown");
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await s.required.journal.read(), undefined);
});

test("staged bytes that differ from the copy are not published", async (t) => {
  const s = await site(t);
  const required = withFs(s.required, { copyExclusive: async (from, to) => {
    await nodeRestoreFs.copyExclusive(from, to);
    if (!to.endsWith(".restore.partial")) return;
    const bytes = await fs.readFile(to);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1]! + 1) % 256;
    await fs.writeFile(to, bytes);
  } });
  const outcome = await resolveCompactionAttention(required);
  assert.equal(outcome.status === "refused" && outcome.reason, "verify-failed");
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.equal(s.marker()?.state, "needs-attention");
});

test("main is never absent: crash after link and before rename leaves the old main serving", async (t) => {
  const s = await site(t);
  const crashing = withFs(s.required, { renameAtomic: async () => { throw new Error("power lost"); } });
  await assert.rejects(resolveCompactionAttention(crashing), /power lost/);
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity, "the live name still holds the old file");
  assert.equal((await s.required.journal.read() as { step: string }).step, "preserved");
  // A restore cannot start over an unfinished one.
  const blocked = await resolveCompactionAttention(s.required);
  assert.equal(blocked.status === "refused" && blocked.reason, "journal-pending");
  const resumed = await resumeCompactionRestore({ ...s.required, database: "content" });
  assert.equal(resumed.status === "refused" && resumed.reason, "verify-failed");
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.deepEqual((await fs.readdir(path.dirname(s.mainPath))).filter((name) => name.startsWith("failed-compact-")), []);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(s.marker()?.state, "needs-attention");
});

test("crash after rename resumes to verification and clears the marker", async (t) => {
  const s = await site(t);
  const journal = s.required.journal;
  const crashing = { ...s.required, journal: { ...journal, write: async (entry: Parameters<typeof journal.write>[0]) => {
    if (entry.step === "published") throw new Error("power lost");
    await journal.write(entry);
  } } };
  await assert.rejects(resolveCompactionAttention(crashing), /power lost/);
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.copySha);
  assert.equal(s.marker()?.state, "needs-attention", "not cleared before verification");
  const resumed = await resumeCompactionRestore({ ...s.required, database: "content" });
  assert.equal(resumed.status, "restored");
  assert.equal(s.marker(), undefined);
  assert.equal(await s.required.journal.read(), undefined);
});

test("publish verification failure rolls back to the old inode", async (t) => {
  const s = await site(t);
  const required = { ...s.required, inspect: ({ path: file }: { path: string }) => (file === s.mainPath ? "failed" as const : s.required.inspect({ path: file })) };
  const outcome = await resolveCompactionAttention(required);
  assert.equal(outcome.status === "refused" && outcome.reason, "publish-verify-failed");
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(s.marker()?.state, "needs-attention");
  assert.equal(await s.required.journal.read(), undefined);
});

test("marker cleared only after the published file verifies", async (t) => {
  const s = await site(t);
  const required = withFs(s.required, { sha256: async (file) => { if (file === s.mainPath) s.events.push("verify-main"); return nodeRestoreFs.sha256(file); } });
  assert.equal((await resolveCompactionAttention(required)).status, "restored");
  assert.deepEqual(s.events, ["verify-main", "marker-clear"]);
});

test("lease lost or a reader arriving before the publishing rename publishes nothing", async (t) => {
  const s = await site(t);
  let checks = 0;
  const required = { ...s.required, claim: (): MaintenanceLease => ({ attached: null, isHeld: () => { checks += 1; return false; }, release: () => {} }) };
  const outcome = await resolveCompactionAttention(required);
  assert.equal(outcome.status === "refused" && outcome.reason, "running");
  assert.equal(checks, 1);
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  let admissions = 0;
  const busyLate = { ...s.required, admitStopped: (input: { path: string }) => (++admissions > 1 ? "busy" as const : s.required.admitStopped(input)) };
  const late = await resolveCompactionAttention(busyLate);
  assert.equal(late.status === "refused" && late.reason, "busy");
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
});

test("keep-current requires a fresh integrity check", async (t) => {
  const s = await site(t);
  const keep = { ...s.required, confirmation: { ...s.required.confirmation, action: "keep-current" as const } };
  const failing = await resolveCompactionAttention({ ...keep, inspect: () => "failed" });
  assert.equal(failing.status === "refused" && failing.reason, "verify-failed");
  assert.equal(s.marker()?.state, "needs-attention");
  const inspected: string[] = [];
  const kept = await resolveCompactionAttention({ ...keep, inspect: (input) => { inspected.push(input.path); return s.required.inspect(input); } });
  assert.equal(kept.status, "kept-current");
  assert.deepEqual(inspected, [s.mainPath]);
  assert.equal(s.marker(), undefined);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha, "keep-current removes nothing");
});

test("stale confirmation is refused", async (t) => {
  const s = await site(t);
  for (const confirmation of [
    { ...s.required.confirmation, markerAt: MARKER_AT + 1 },
    { ...s.required.confirmation, recoveryCopyPath: `${s.copy}.other` },
    { ...s.required.confirmation, mainIdentity: "0:0" },
  ]) {
    const outcome = await resolveCompactionAttention({ ...s.required, confirmation });
    assert.equal(outcome.status === "refused" && outcome.reason, "stale");
  }
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
});

test("discard refuses while the marker still needs attention, and deletes only the confirmed files", async (t) => {
  const s = await site(t);
  const item = { path: s.copy, kind: "recovery-copy" as const, identity: await nodeRestoreFs.identity(s.copy), bytes: await nodeRestoreFs.size(s.copy) };
  const removed: string[] = [];
  const base = {
    dir: s.dir, items: [item], claim: s.required.claim, fs: nodeRestoreFs, marker: s.required.marker, holdCopy: s.required.holdCopy,
    unlink: async ({ path: file }: { path: string }) => { removed.push(file); await fs.unlink(file); },
  };
  const pending = await discardCompactionLeftovers({ ...base, confirmation: { paths: [s.copy], identities: [item.identity], markerState: "needs-attention" } });
  assert.equal(pending.status === "refused" && pending.reason, "needs-attention");
  assert.deepEqual(removed, []);
  await s.required.marker.clear();
  const stale = await discardCompactionLeftovers({ ...base, confirmation: { paths: [s.copy], identities: ["0:0"], markerState: "none" } });
  assert.equal(stale.status === "refused" && stale.reason, "stale");
  assert.deepEqual(removed, []);
  const done = await discardCompactionLeftovers({ ...base, confirmation: { paths: [s.copy], identities: [item.identity], markerState: "none" } });
  assert.equal(done.status, "discarded");
  assert.deepEqual(removed, [s.copy]);
  assert.equal(await exists(s.mainPath), true);
});

test("when hard links are unavailable a verified separate copy preserves the old database before publication", async t => {
  const s = await site(t);
  const required = withFs(s.required, {
    freeBytes: async directory => { assert.equal(directory, path.dirname(s.mainPath)); return 128 * 1024 * 1024; },
    link: async (from, to) => {
      assert.equal(from, s.mainPath);
      assert.equal(path.dirname(to), path.dirname(s.mainPath));
      assert.equal(await exists(to), false);
      return "unsupported";
    },
  });
  const outcome = await resolveCompactionAttention(required);
  assert.equal(outcome.status, "restored");
  assert.notEqual(await nodeRestoreFs.identity(outcome.preservedPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(outcome.preservedPath), s.oldSha);
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.copySha);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(s.marker(), undefined);
});

test("a corrupt fallback copy is removed and never replaces the live database", async t => {
  const s = await site(t);
  const preserved: string[] = [];
  const required = withFs(s.required, {
    freeBytes: async directory => { assert.equal(directory, path.dirname(s.mainPath)); return 128 * 1024 * 1024; },
    link: async () => "unsupported",
    copyExclusive: async (from, to) => {
      await nodeRestoreFs.copyExclusive(from, to);
      if (from === s.mainPath) {
        preserved.push(to);
        await fs.appendFile(to, "incorrect bytes");
      }
    },
    renameAtomic: async () => assert.fail("verification must precede publication"),
  });
  const outcome = await resolveCompactionAttention(required);
  assert.equal(outcome.status === "refused" && outcome.reason, "verify-failed");
  assert.equal(preserved.length, 1);
  assert.equal(await exists(preserved[0]!), false);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(s.marker()?.state, "needs-attention");
});

test("resume after a crash during staging clears only the partial file and unfinished journal", async t => {
  const s = await site(t);
  const stagedPath = `${s.mainPath}.restore.partial`;
  const failure = new Error("process interrupted while copying");
  const required = withFs(s.required, {
    freeBytes: async directory => { assert.equal(directory, path.dirname(s.mainPath)); return 128 * 1024 * 1024; },
    copyExclusive: async (from, to) => {
      assert.deepEqual([from, to], [s.copy, stagedPath]);
      await fs.writeFile(to, "unfinished snapshot");
      throw failure;
    },
  });
  await assert.rejects(resolveCompactionAttention(required), error => error === failure);
  assert.equal(await fs.readFile(stagedPath, "utf8"), "unfinished snapshot");
  const entry = await s.required.journal.read();
  assert.equal(typeof entry === "object" && entry.step, "staging");
  assert.deepEqual(await resumeCompactionRestore({ ...s.required, database: "content" }), {
    status: "refused", reason: "verify-failed",
    message: "The interrupted restore was rolled back. The current database was left in place and the recovery copy is kept; you can run the restore again.",
  });
  assert.equal(await exists(stagedPath), false);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(s.marker()?.state, "needs-attention");
});

test("recovery filesystem distinguishes an absent path from an unreadable path and never replaces an occupied alias", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recovery-fs-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const main = path.join(dir, "main.db");
  const alias = path.join(dir, "retained.db");
  await fs.writeFile(main, "live");
  await fs.writeFile(alias, "retained");
  assert.equal(await nodeRestoreFs.lstatKind(path.join(dir, "missing.db")), "missing");
  await assert.rejects(nodeRestoreFs.lstatKind(path.join(main, "not-a-child")), { code: "ENOTDIR" });
  await assert.rejects(nodeRestoreFs.link(main, alias), { code: "EEXIST" });
  assert.equal(await fs.readFile(alias, "utf8"), "retained");
  assert.equal(await fs.readFile(main, "utf8"), "live");
});

test("native link limitations are reported as unsupported so recovery can retain a verified copy", async t => {
  const calls: unknown[] = [];
  t.mock.method(fs, "link", async (from: string, to: string) => {
    calls.push([from, to]);
    throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
  });
  const from = path.resolve("fixture", "current.db");
  const to = path.resolve("fixture", "preserved.db");
  assert.equal(await nodeRestoreFs.link(from, to), "unsupported");
  assert.deepEqual(calls, [[from, to]]);
});

test("SQLite admission preserves an open failure rather than calling a missing database busy", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recovery-admission-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const missing = path.join(dir, "missing-content.db");
  const ports = compactionRecoverySqlitePorts({ database: "content" });
  assert.throws(() => ports.admitStopped({ path: missing }), {
    name: "SqliteError", code: "SQLITE_CANTOPEN", message: /unable to open database file/i,
  });
  assert.equal(await nodeRestoreFs.lstatKind(missing), "missing");
});

test('a marker that no longer needs attention refuses before claiming the website', async t => {
  const s = await site(t);
  await s.required.marker.clear();
  const result = await resolveCompactionAttention({ ...s.required,
    claim: () => assert.fail('a resolved marker must not claim the site'),
  });
  assert.deepEqual(result, { status: 'refused', reason: 'not-needs-attention', message: 'This database does not need a decision right now.' });
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
});

for (const margin of [-1, 0, 1]) {
  test(`staging requires copy size plus the configured disk reserve (margin ${margin})`, async t => {
    const s = await site(t);
    const reserveBytes = 37;
    const copyBytes = await nodeRestoreFs.size(s.copy);
    const required = withFs(s.required, { freeBytes: async directory => {
      assert.equal(directory, path.dirname(s.mainPath)); return copyBytes + reserveBytes + margin;
    } });
    const result = await resolveCompactionAttention(required, { reserveBytes });
    if (margin < 0) {
      assert.deepEqual(result, { status: 'refused', reason: 'low-disk', message: 'There is not enough free disk space to restore the copy. Free some space, then try again.' });
      assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
      assert.equal(s.marker()?.state, 'needs-attention');
    } else {
      assert.equal(result.status, 'restored');
      assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.copySha);
      assert.equal(s.marker(), undefined);
    }
    assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
    assert.equal(await s.required.journal.read(), undefined);
    assert.equal(s.lease.released, 1);
  });
}

test('unsupported links recheck disk space before copying the old database', async t => {
  const s = await site(t);
  const reserveBytes = 37;
  const oldSize = await nodeRestoreFs.size(s.mainPath);
  const copied: unknown[] = [];
  let budgets = 0;
  const required = withFs(s.required, {
    freeBytes: async () => ++budgets === 1 ? 128 * 1024 * 1024 : oldSize + reserveBytes - 1,
    link: async () => 'unsupported',
    copyExclusive: async (from, to) => { copied.push([from, to]); await nodeRestoreFs.copyExclusive(from, to); },
    renameAtomic: async () => assert.fail('insufficient preservation space must prevent publication'),
  });
  assert.deepEqual(await resolveCompactionAttention(required, { reserveBytes }), {
    status: 'refused', reason: 'low-disk', message: 'There is not enough free disk space to restore the copy. Free some space, then try again.',
  });
  assert.equal(budgets, 2);
  assert.deepEqual(copied, [[s.copy, `${s.mainPath}.restore.partial`]]);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(s.marker()?.state, 'needs-attention');
});

test('resume rolls back a fully staged copy while the original database is still live', async t => {
  const s = await site(t);
  const failure = new Error('interrupted before preserving the original');
  const required = withFs(s.required, {
    freeBytes: async () => 128 * 1024 * 1024,
    link: async () => { throw failure; },
  });
  await assert.rejects(resolveCompactionAttention(required), error => error === failure);
  const entry = await s.required.journal.read();
  assert.equal(typeof entry === 'object' && entry.step, 'staged');
  assert.equal(await nodeRestoreFs.sha256(`${s.mainPath}.restore.partial`), s.copySha);
  assert.deepEqual(await resumeCompactionRestore({ ...s.required, database: 'content' }), {
    status: 'refused', reason: 'verify-failed',
    message: 'The interrupted restore was rolled back. The current database was left in place and the recovery copy is kept; you can run the restore again.',
  });
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(s.marker()?.state, 'needs-attention');
  assert.equal(s.lease.released, 2);
});

test('resume with no journal or a damaged journal never claims or modifies the database', async t => {
  const s = await site(t);
  const required = { ...s.required, database: 'content' as const, claim: () => assert.fail('no actionable journal must not claim') };
  assert.deepEqual(await resumeCompactionRestore(required), { status: 'nothing-pending' });
  const file = path.join(s.dir, 'ops', 'compaction-restore.json');
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, '{broken');
  assert.deepEqual(await resumeCompactionRestore(required), {
    status: 'refused', reason: 'journal-pending', message: 'The restore record is damaged. It needs a person: compare the database, the preserved file and the recovery copy.',
  });
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
  assert.equal(s.marker()?.state, 'needs-attention');
});

for (const suffix of ['-wal', '-shm']) {
  test(`a recovery copy with a ${suffix} sidecar is not a whole snapshot`, async t => {
    const s = await site(t);
    await fs.writeFile(`${s.copy}${suffix}`, 'pending journal bytes');
    assert.deepEqual(await resolveCompactionAttention(s.required), {
      status: 'refused', reason: 'copy-not-whole', message: 'The recovery copy is incomplete or damaged, so nothing was changed.',
    });
    assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
    assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
    assert.equal(await fs.readFile(`${s.copy}${suffix}`, 'utf8'), 'pending journal bytes');
    assert.equal(await s.required.journal.read(), undefined);
    assert.equal(s.marker()?.state, 'needs-attention');
  });
}

test('a missing recovery copy refuses without staging or clearing the pending decision', async t => {
  const s = await site(t);
  await fs.unlink(s.copy);
  assert.deepEqual(await resolveCompactionAttention(s.required), {
    status: 'refused', reason: 'copy-missing', message: 'The recovery copy is missing, so nothing was changed.',
  });
  assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(s.marker()?.state, 'needs-attention');
});

for (const failure of ['integrity', 'ledger'] as const) {
  test(`an unreadable source ${failure} refuses before staging`, async t => {
    const s = await site(t);
    const required: ResolveCompactionAttentionRequired = {
      ...s.required,
      inspect: input => failure === 'integrity' && input.path === s.copy ? 'failed' : s.required.inspect(input),
      readLedger: input => failure === 'ledger' && input.path === s.copy ? { kind: 'unreadable' } : s.required.readLedger(input),
    };
    assert.deepEqual(await resolveCompactionAttention(required), failure === 'integrity'
      ? { status: 'refused', reason: 'copy-not-whole', message: 'The recovery copy is incomplete or damaged, so nothing was changed.' }
      : { status: 'refused', reason: 'schema-unknown', message: 'The recovery copy comes from a newer version of this app, so it was not restored. Update the app first.' });
    assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
    assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
    assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
    assert.equal(await s.required.journal.read(), undefined);
    assert.equal(s.marker()?.state, 'needs-attention');
  });
}

for (const ledger of ['unreadable', 'changed'] as const) {
  test(`a staged copy with a ${ledger} migration ledger is removed without publication`, async t => {
    const s = await site(t);
    const outcome = await resolveCompactionAttention({ ...s.required,
      fs: { ...nodeRestoreFs, freeBytes: async () => 128 * 1024 * 1024 },
      readLedger: input => input.path.endsWith('.restore.partial')
        ? ledger === 'unreadable' ? { kind: 'unreadable' } : { kind: 'ok', steps: [{ id: KNOWN[0]!, checksum: 'different-applied-migration' }] }
        : s.required.readLedger(input),
    });
    assert.deepEqual(outcome, { status: 'refused', reason: 'verify-failed', message: 'The restored file did not match the recovery copy, so it was not used. Nothing was deleted.' });
    assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
    assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
    assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
    assert.equal(await s.required.journal.read(), undefined);
    assert.equal(s.marker()?.state, 'needs-attention');
  });
}

for (const suffix of ['-wal', '-shm']) {
  test(`a live ${suffix} appearing at publication prevents the restore`, async t => {
    const s = await site(t);
    const outcome = await resolveCompactionAttention(withFs(s.required, {
      freeBytes: async () => 128 * 1024 * 1024,
      exists: file => file === `${s.mainPath}${suffix}` ? Promise.resolve(true) : nodeRestoreFs.exists(file),
      renameAtomic: async () => assert.fail('a live journal must prevent publication'),
    }));
    assert.deepEqual(outcome, { status: 'refused', reason: 'busy', message: 'Another program has this database open. Close it, then try again.' });
    assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
    assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
    assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
    assert.equal(await s.required.journal.read(), undefined);
  });
}

test('a main-file identity change after staging invalidates the approval before publication', async t => {
  const s = await site(t);
  let mainReads = 0;
  const outcome = await resolveCompactionAttention(withFs(s.required, {
    freeBytes: async () => 128 * 1024 * 1024,
    identity: file => file === s.mainPath && ++mainReads > 1 ? Promise.resolve('changed-inode') : nodeRestoreFs.identity(file),
    renameAtomic: async () => assert.fail('a stale confirmed inode must not be replaced'),
  }));
  assert.deepEqual(outcome, { status: 'refused', reason: 'stale', message: 'The database changed after you confirmed. Open the storage panel again and review it.' });
  assert.equal(await nodeRestoreFs.identity(s.mainPath), s.oldIdentity);
  assert.equal(await exists(`${s.mainPath}.restore.partial`), false);
  assert.equal(await s.required.journal.read(), undefined);
  assert.equal(s.marker()?.state, 'needs-attention');
});

for (const step of ['staged', 'preserved', 'published'] as const) {
  test(`resume leaves ambiguous ${step} files for the owner instead of guessing`, async t => {
    const s = await site(t);
    const stagedPath = `${s.mainPath}.restore.partial`;
    await fs.writeFile(stagedPath, 'unclaimed partial bytes');
    const entry: RestoreJournalEntry = { v: 1, database: 'content', step, mainPath: s.mainPath, stagedPath,
      preservedPath: path.join(s.dir, 'absent-preserved.db'), recoveryCopyPath: s.copy, sha256: s.copySha,
      ledgerDigest: 'proof-not-used-for-ambiguous-files', oldMainIdentity: step === 'staged' ? 'another-old-inode' : s.oldIdentity,
      stagedIdentity: step === 'published' ? null : 'another-staged-inode', at: 2000 };
    await s.required.journal.write(entry);
    assert.deepEqual(await resumeCompactionRestore({ ...s.required, database: 'content' }), {
      status: 'refused', reason: 'journal-pending',
      message: `The restore needs a person: compare ${s.mainPath}, ${entry.preservedPath} and ${s.copy}. Nothing was changed.`,
    });
    assert.equal(await nodeRestoreFs.sha256(s.mainPath), s.oldSha);
    assert.equal(await nodeRestoreFs.sha256(s.copy), s.copySha);
    assert.equal(await fs.readFile(stagedPath, 'utf8'), 'unclaimed partial bytes');
    assert.deepEqual(await s.required.journal.read(), entry);
    assert.equal(s.lease.released, 1);
  });
}

for (const invalid of ['marker-state', 'no-items', 'path-count', 'path-order', 'confirmed-identity', 'missing-file', 'changed-file'] as const) {
  test(`discard rechecks ${invalid} before deleting any confirmed file`, async () => {
    const items = ['first', 'middle', 'last'].map(name => ({ path: `/site/${name}.db`, kind: 'recovery-copy' as const, identity: `inode:${name}`, bytes: 17 }));
    const remaining = new Map(items.map(item => [item.path, item.identity]));
    const paths = items.map(item => item.path);
    const identities = items.map(item => item.identity);
    if (invalid === 'path-count') paths.pop();
    if (invalid === 'path-order') [paths[0], paths[1]] = [paths[1]!, paths[0]!];
    if (invalid === 'confirmed-identity') identities[1] = 'outdated-inode';
    const reads: string[] = [];
    const deletes: string[] = [];
    let releases = 0;
    const required: DiscardCompactionLeftoversRequired = {
      dir: '/site', items: invalid === 'no-items' ? [] : items,
      confirmation: { paths, identities, markerState: invalid === 'marker-state' ? 'converted' : 'none' },
      claim: () => ({ attached: null, isHeld: () => true, release: () => { releases++; } }),
      marker: { read: async () => undefined },
      fs: {
        exists: async file => { reads.push(file); return !(invalid === 'missing-file' && file === '/site/middle.db'); },
        identity: async file => invalid === 'changed-file' && file === '/site/middle.db' ? 'changed-inode' : remaining.get(file)!,
      },
      holdCopy: async ({ work }) => work(),
      unlink: async ({ path: file }) => { deletes.push(file); remaining.delete(file); },
    };
    assert.deepEqual(await discardCompactionLeftovers(required), {
      status: 'refused', reason: 'stale', message: 'The database changed after you confirmed. Open the storage panel again and review it.',
    });
    assert.deepEqual(deletes, []);
    assert.deepEqual([...remaining], [['/site/first.db', 'inode:first'], ['/site/middle.db', 'inode:middle'], ['/site/last.db', 'inode:last']]);
    assert.equal(releases, 1);
    if (invalid === 'missing-file' || invalid === 'changed-file') assert.deepEqual(reads, ['/site/first.db', '/site/middle.db']);
  });
}

test('discard refuses a running site before reading its marker or deleting leftovers', async () => {
  let releases = 0;
  const result = await discardCompactionLeftovers({
    dir: '/site', items: [{ path: '/site/copy.db', kind: 'recovery-copy', identity: '1:2', bytes: 23 }],
    confirmation: { paths: ['/site/copy.db'], identities: ['1:2'], markerState: 'none' },
    claim: () => ({ attached: { pid: 42 }, isHeld: () => false, release: () => { releases++; } }),
    marker: { read: async () => assert.fail('running site must not read maintenance state') },
    fs: { identity: async () => assert.fail('running site must not read files'), exists: async () => assert.fail('running site must not read files') },
    holdCopy: async () => assert.fail('running site must not start deletion'),
    unlink: async () => assert.fail('running site must not delete'),
  });
  assert.deepEqual(result, { status: 'refused', reason: 'running', message: 'The site is running. Stop it, then try again.' });
  assert.equal(releases, 1);
});
