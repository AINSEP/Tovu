import { readOwnerChatAttachment as readChatAttachmentForOwner } from "#src/features/media/chat-attachment-reader-host";
import assert from "node:assert/strict";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { CHAT_ATTACHMENT_REF_PATTERN } from "@jini-ai/core/contracts/headless/chat-attachment";
import {
  chatAttachmentSidecarFileName,
  isChatAttachmentSidecarShape,
  resolveContainedAttachmentPath,
} from "@jini-ai/daemon/http";

/**
 * @file `readChatAttachmentForOwner` — the authorization and path-safety half of the chat-attachment
 * read-back route (`@jini-ai/cms/admin-http/routes/assistant/get-chat-attachment`, bound in
 * `server/runtime/composition/modules/assistant-attachment-read.ts`).
 *
 * Cases stage a REAL directory laid out the way `createDiskAttachmentStore` lays one out
 * with `retainAcrossRestarts` on: `<root>/.records/<reduced-id>.json` beside `<root>/<batch>/<file>`.
 * Symlink and inode cases in particular are staged on a real filesystem rather than faked, because
 * a fake cannot prove that `lstat`/`realpath` are the calls actually being made. The read-race cases
 * inject the open operation to swap the path or descriptor identity after those checks complete.
 *
 * WHAT MUST HOLD, one group per property:
 *   1. an owner reads their own attachment, and NOBODY else does — including the case that matters
 *      most, an attachment with no recorded owner at all, which must be readable by no one rather
 *      than by anyone;
 *   2. a `ref` can never be made to name a path outside the record directory;
 *   3. a FORGED sidecar — the interesting case, since anything with write access to the upload root
 *      can leave one — can never make this read a file outside its own batch directory;
 *   4. a file swapped, resized, or replaced by a symlink after registration is refused, and so is
 *      one whose parent directory became a symlink.
 *
 * Refusals are asserted by their internal `refusal` tag, which the HTTP layer never exposes —
 * asserting the tag is what makes "this specific check fired" observable at all. That the route
 * collapses all of them into one indistinguishable 404 is asserted separately, in
 * `server/__tests__/routes/get-chat-attachment-route.test.ts`.
 */

const OWNER = "principal-owner-1";
const OTHER = "principal-other-2";
const BATCH = "batch-0000-1111";
const REF = "attachment:11111111-2222-3333-4444-555555555555";
const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);

interface Staged {
  readonly uploadDirectory: string;
  readonly batchDirectory: string;
  readonly filePath: string;
  readonly sidecarDirectory: string;
}

/** Lays out one upload root exactly as the disk store does, writes `BYTES` as the attachment file,
 *  and returns the canonical paths. The root is canonicalized first because macOS's `tmpdir()` is
 *  itself a symlink (`/var` -> `/private/var`) — the real store records a canonical `filePath`, so
 *  a test that recorded the uncanonical one would be testing a layout that never occurs. */
async function stage(t: test.TestContext): Promise<Staged> {
  const uploadDirectory = await realpath(await mkdtemp(join(tmpdir(), "tovu-chat-attachment-")));
  t.after(() => rm(uploadDirectory, { recursive: true, force: true }));
  const batchDirectory = resolve(uploadDirectory, BATCH);
  const sidecarDirectory = resolve(uploadDirectory, ".records");
  await mkdir(batchDirectory, { recursive: true });
  await mkdir(sidecarDirectory, { recursive: true });
  const filePath = resolve(batchDirectory, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.bin");
  await writeFile(filePath, BYTES);
  return { uploadDirectory, batchDirectory, filePath, sidecarDirectory };
}

/** Writes the sidecar the real store would have written for the staged file, with `overrides`
 *  applied on top — which is how every forged-record case below is expressed. */
async function writeSidecar(
  staged: Staged,
  overrides: Record<string, unknown> = {},
  options: { ref?: string } = {}
): Promise<void> {
  const info = await lstat(staged.filePath);
  const record = {
    id: REF,
    filePath: staged.filePath,
    name: "hero.png",
    kind: "image",
    size: info.size,
    batchId: BATCH,
    dev: info.dev,
    ino: info.ino,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
    createdAt: Date.now(),
    ownerId: OWNER,
    ...overrides,
  };
  // Persisted format is specified independently of the reader helper.
  const fileName = options.ref === undefined
    ? "attachment_11111111-2222-3333-4444-555555555555.json"
    : chatAttachmentSidecarFileName({ ref: options.ref });
  await writeFile(resolve(staged.sidecarDirectory, fileName), JSON.stringify(record));
}

async function read(staged: Staged, input: { ref?: string; ownerId?: string } = {}) {
  return readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: input.ref ?? REF, ownerId: input.ownerId ?? OWNER }, {  });
}

// ---------------------------------------------------------------------------
// 1. Ownership
// ---------------------------------------------------------------------------

test("read-chat-attachment: the recorded owner gets the exact bytes on disk", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);

  const result = await read(staged);
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.deepEqual(new Uint8Array(result.bytes), BYTES);
});

test("read-chat-attachment: distinct valid refs keep their bytes and owners separate", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const otherRef = "attachment:99999999-8888-7777-6666-555555555555";
  const otherBytes = new Uint8Array([11, 22, 33, 44]);
  const other = { ...staged, filePath: resolve(staged.batchDirectory, "ffffffff-eeee-dddd-cccc-bbbbbbbbbbbb.bin") };
  await writeFile(other.filePath, otherBytes);
  assert.equal(chatAttachmentSidecarFileName({ ref: otherRef }), "attachment_99999999-8888-7777-6666-555555555555.json");
  await writeSidecar(other, { id: otherRef, ownerId: OTHER }, { ref: otherRef });

  assert.deepEqual(await read(staged), { ok: true, bytes: Buffer.from(BYTES) });
  assert.deepEqual(await read(staged, { ref: otherRef, ownerId: OTHER }), { ok: true, bytes: Buffer.from(otherBytes) });
  assert.deepEqual(await read(staged, { ref: otherRef, ownerId: OWNER }), { ok: false, refusal: "not-owner" });
  assert.deepEqual(await read(staged, { ownerId: OTHER }), { ok: false, refusal: "not-owner" });
});

test("read-chat-attachment: legacy sidecars without timestamps remain readable without mutation", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged, { mtimeMs: undefined, ctimeMs: undefined });
  const sidecarPath = resolve(staged.sidecarDirectory, chatAttachmentSidecarFileName({ ref: REF }));
  const before = await readFile(sidecarPath, "utf8");

  assert.deepEqual(await read(staged), { ok: true, bytes: Buffer.from(BYTES) });
  assert.equal(await readFile(sidecarPath, "utf8"), before);
});

for (const timestamp of ["mtimeMs", "ctimeMs"] as const) {
  test(`read-chat-attachment: a changed ${timestamp} with matching device, inode and size is refused before open`, async (t) => {
    const staged = await stage(t);
    const info = await lstat(staged.filePath);
    await writeSidecar(staged, { [timestamp]: info[timestamp] - 1000 });
    let opened = false;

    const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async (filePath, flags) => { opened = true; return open(filePath, flags); } });

    assert.deepEqual(result, { ok: false, refusal: "integrity" });
    assert.equal(opened, false);
  });
}

test("read-chat-attachment: a DIFFERENT principal is refused their peer's attachment", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);

  const result = await read(staged, { ownerId: OTHER });
  assert.deepEqual(result, { ok: false, refusal: "not-owner" });
});

test("read-chat-attachment: an attachment with NO recorded owner is readable by nobody", async (t) => {
  const staged = await stage(t);
  // What every attachment registered before ownership existed looks like, and what any host that
  // wires no `resolveOwnerId` still produces. An absent owner must never become a wildcard.
  await writeSidecar(staged, { ownerId: undefined });

  assert.deepEqual(await read(staged), { ok: false, refusal: "not-owner" });
  assert.deepEqual(await read(staged, { ownerId: OTHER }), { ok: false, refusal: "not-owner" });
  assert.deepEqual(await read(staged, { ownerId: "" }), { ok: false, refusal: "not-owner" });
});

test("read-chat-attachment: an ownerless record does not match a caller with no principal id either", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged, { ownerId: undefined });

  // The one input a bare `record.ownerId !== ownerId` comparison answers YES to: `undefined` does
  // equal `undefined`. `ownerId` is typed `string`, so this violates the contract on purpose —
  // that is the point. A check that cannot be reached through well-typed input is still worth
  // having when the failure it prevents is "hand someone else's upload to an unidentified caller".
  const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: undefined as unknown as string }, {  });

  assert.deepEqual(result, { ok: false, refusal: "not-owner" });
});

test("read-chat-attachment: ownership is decided before the attachment file is read at all", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  // The file is gone, so an implementation that read bytes before checking the owner would report
  // an integrity failure here instead of a refusal — a difference only this ordering produces.
  await rm(staged.filePath);

  assert.deepEqual(await read(staged, { ownerId: OTHER }), { ok: false, refusal: "not-owner" });
});

test("read-chat-attachment: a ref with no sidecar at all is not found", async (t) => {
  const staged = await stage(t);

  assert.deepEqual(await read(staged), { ok: false, refusal: "no-record" });
});

// ---------------------------------------------------------------------------
// 2. The ref can never name a path
// ---------------------------------------------------------------------------

test("read-chat-attachment: every traversal-shaped ref is refused as malformed", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);

  const hostile = [
    "attachment:../../../etc/passwd",
    "../../../etc/passwd",
    "attachment:/etc/passwd",
    "/etc/passwd",
    "attachment:..",
    "attachment:.",
    // Express decodes `:ref` before a handler sees it, so this is the shape a percent-encoded
    // `%2F`/`%2E%2E` request actually arrives as.
    "attachment:aaaaaaaa/../../../etc/passwd",
    "attachment:aaaaaaaa\\..\\..\\windows",
    "attachment:aaaaaaaa.json",
    "attachment:short",
    "attachment:",
    "",
    `attachment:${"a".repeat(81)}`,
  ];
  for (const ref of hostile) {
    assert.deepEqual(await read(staged, { ref }), { ok: false, refusal: "malformed-ref" }, `ref: ${ref}`);
  }
});

test("read-chat-attachment: the ref pattern admits no path separator, dot, or NUL", () => {
  for (const ref of ["attachment:aaaaaaaa/bbbb", "attachment:aaaaaaaa.bbbb", "attachment:aaaaaaaa\\bbbb", "attachment:aaaa\0aaaa"]) {
    assert.equal(CHAT_ATTACHMENT_REF_PATTERN.test(ref), false, `ref: ${ref}`);
  }
  assert.equal(CHAT_ATTACHMENT_REF_PATTERN.test(REF), true);
});

test("read-chat-attachment: a sidecar filename is not enough — the record must claim the same id", async (t) => {
  const staged = await stage(t);
  // The filename is a LOSSY reduction of an id (`:` becomes `_`), so `attachment:x` and
  // `attachment_x` reduce to the same file. Without the id re-check, one would serve the other's
  // bytes.
  await writeSidecar(staged, { id: "attachment:99999999-9999-9999-9999-999999999999" });

  assert.deepEqual(await read(staged), { ok: false, refusal: "record-unreadable" });
});

test("read-chat-attachment: a sidecar that is not JSON, or not the right shape, is refused", async (t) => {
  const staged = await stage(t);
  await writeFile(resolve(staged.sidecarDirectory, chatAttachmentSidecarFileName({ ref: REF })), "{not json");
  assert.deepEqual(await read(staged), { ok: false, refusal: "no-record" });

  await writeFile(resolve(staged.sidecarDirectory, chatAttachmentSidecarFileName({ ref: REF })), JSON.stringify({ id: REF }));
  assert.deepEqual(await read(staged), { ok: false, refusal: "record-unreadable" });
});

test("read-chat-attachment: the shape check rejects a non-object, a wrong field type, and a non-string owner", () => {
  const valid = { id: "a", filePath: "b", name: "c", kind: "image", size: 1, batchId: "d", dev: 2, ino: 3, createdAt: 4 };
  assert.equal(isChatAttachmentSidecarShape({ raw: valid }), true);
  assert.equal(isChatAttachmentSidecarShape({ raw: { ...valid, ownerId: "who" } }), true);
  assert.equal(isChatAttachmentSidecarShape({ raw: { ...valid, ownerId: 7 } }), false);
  assert.equal(isChatAttachmentSidecarShape({ raw: { ...valid, size: "1" } }), false);
  assert.equal(isChatAttachmentSidecarShape({ raw: { ...valid, mtimeMs: 1, ctimeMs: 2 } }), true);
  for (const timestamp of ["mtimeMs", "ctimeMs"]) {
    for (const malformed of ["1", null, {}]) {
      assert.equal(isChatAttachmentSidecarShape({ raw: { ...valid, [timestamp]: malformed } }), false);
    }
  }
  assert.equal(isChatAttachmentSidecarShape({ raw: null }), false);
  assert.equal(isChatAttachmentSidecarShape({ raw: "a string" }), false);
});

// ---------------------------------------------------------------------------
// 3. A forged sidecar cannot escape the upload root
// ---------------------------------------------------------------------------

test("read-chat-attachment: a forged sidecar naming a file outside the upload root is refused", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged, { filePath: "/etc/hosts" });

  assert.deepEqual(await read(staged), { ok: false, refusal: "record-outside-upload-root" });
});

test("read-chat-attachment: a forged sidecar cannot climb out with `..` in filePath or batchId", async (t) => {
  const staged = await stage(t);

  await writeSidecar(staged, { filePath: join(staged.batchDirectory, "..", "..", "passwd") });
  assert.deepEqual(await read(staged), { ok: false, refusal: "record-outside-upload-root" });

  await writeSidecar(staged, { batchId: "../../etc" });
  assert.deepEqual(await read(staged), { ok: false, refusal: "record-outside-upload-root" });

  await writeSidecar(staged, { batchId: "a.b" });
  assert.deepEqual(await read(staged), { ok: false, refusal: "record-outside-upload-root" });
});

test("read-chat-attachment: containment is parent-EQUALITY — a nested path inside the batch is still refused", async (t) => {
  const staged = await stage(t);
  const nested = resolve(staged.batchDirectory, "deeper");
  await mkdir(nested, { recursive: true });
  const nestedFile = resolve(nested, "x.bin");
  await writeFile(nestedFile, BYTES);
  await writeSidecar(staged, { filePath: nestedFile });

  // "Is somewhere under the batch directory" would accept this; "is directly inside it" does not,
  // which is the same stronger test `AttachmentStore.register` applies to an upload path.
  assert.deepEqual(await read(staged), { ok: false, refusal: "record-outside-upload-root" });
});

test("read-chat-attachment: containment resolution is pure and rejects the same records without any disk", () => {
  const root = "/srv/site/uploads/chat-attachments";
  const base = { id: REF, filePath: `${root}/${BATCH}/f.bin`, size: 1, batchId: BATCH, dev: 1, ino: 2 };
  assert.equal(resolveContainedAttachmentPath({ record: base, canonicalUploadDirectory: root }), `${root}/${BATCH}/f.bin`);
  assert.equal(resolveContainedAttachmentPath({ record: { ...base, filePath: "/etc/hosts" }, canonicalUploadDirectory: root }), undefined);
  assert.equal(resolveContainedAttachmentPath({ record: { ...base, batchId: "../etc" }, canonicalUploadDirectory: root }), undefined);
  assert.equal(resolveContainedAttachmentPath({ record: { ...base, batchId: "short" }, canonicalUploadDirectory: root }), undefined);
  assert.equal(resolveContainedAttachmentPath({ record: { ...base, filePath: `${root}/f.bin` }, canonicalUploadDirectory: root }), undefined);
});

// ---------------------------------------------------------------------------
// 4. The file must still be the file registration accepted
// ---------------------------------------------------------------------------

test("read-chat-attachment: a file replaced by a symlink after registration is refused", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const outside = resolve(staged.uploadDirectory, "..", "outside-target.txt");
  await writeFile(outside, "secret");
  t.after(() => rm(outside, { force: true }));
  await rm(staged.filePath);
  await symlink(outside, staged.filePath);

  // `lstat().isFile()` is false for a symlink, so this never follows it.
  assert.deepEqual(await read(staged), { ok: false, refusal: "integrity" });
});

test("read-chat-attachment: a symlink swapped in between validation and open is refused", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const secretPath = resolve(staged.uploadDirectory, "secret.txt");
  await writeFile(secretPath, "private bytes");
  let opens = 0;
  let openedPath: string | undefined;
  let openedFlags: number | undefined;
  const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async (filePath, flags) => {
      opens++;
      openedPath = filePath;
      openedFlags = flags;
      await rm(filePath);
      await symlink(secretPath, filePath);
      return open(filePath, flags);
    } });
  assert.equal(opens, 1);
  assert.equal(openedPath, staged.filePath);
  assert.equal(openedFlags, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  assert.deepEqual(result, { ok: false, refusal: "integrity" });
});

test("read-chat-attachment: changed descriptor identity is refused before reading and always closed", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const validated = await lstat(staged.filePath);
  // Also covers platforms without O_NOFOLLOW and swaps of a parent directory: fstat sees the
  // replacement's identity even when open follows a link successfully.
  for (const replacement of [
    { dev: validated.dev + 1 },
    { ino: validated.ino + 1 },
    { size: validated.size + 1 },
    { mtimeMs: validated.mtimeMs + 1000 },
    { ctimeMs: validated.ctimeMs + 1000 },
    { isFile: () => false },
  ]) {
    const calls: string[] = [];
    const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async () => {
        calls.push("open");
        return {
          stat: async () => { calls.push("stat"); return { ...validated, isFile: () => true, ...replacement }; },
          read: async () => assert.fail("unverified descriptor must not be read"),
          readFile: async () => { calls.push("read"); return Buffer.from("private bytes"); },
          close: async () => { calls.push("close"); },
        };
      } });
    assert.deepEqual(result, { ok: false, refusal: "integrity" });
    assert.deepEqual(calls, ["open", "stat", "close"]);
  }
});

test("read-chat-attachment: a path swap after fstat cannot redirect the descriptor read", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const secretPath = resolve(staged.uploadDirectory, "secret.txt");
  await writeFile(secretPath, "private bytes");
  const calls: string[] = [];
  const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async (filePath, flags) => {
      calls.push("open");
      const handle = await open(filePath, flags);
      return {
        stat: async () => {
          calls.push("stat");
          const info = await handle.stat();
          await rm(filePath);
          await symlink(secretPath, filePath);
          return info;
        },
        read: options => handle.read(options),
        readFile: async () => { calls.push("read"); return handle.readFile(); },
        close: async () => { calls.push("close"); await handle.close(); },
      };
    } });
  assert.ok(result.ok);
  assert.deepEqual(new Uint8Array(result.bytes), BYTES);
  assert.deepEqual(calls, ["open", "stat", "read", "close"]);
});

test("read-chat-attachment: descriptor stat and read failures still close the handle", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const info = await lstat(staged.filePath);
  for (const failAt of ["stat", "read"]) {
    const failure = new Error(`${failAt} failed`);
    let closed = false;
    await assert.rejects(readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async () => ({
        stat: async () => {
          if (failAt === "stat") throw failure;
          return info;
        },
        read: async () => assert.fail("preview mode does not read a prefix"),
        readFile: async () => { throw failure; },
        close: async () => { closed = true; },
      }) }), failure);
    assert.equal(closed, true);
  }
});

test("read-chat-attachment: a size change during the descriptor read is refused", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const info = await lstat(staged.filePath);
  let closed = false;
  const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async () => ({
      stat: async () => info,
      read: async () => assert.fail("preview mode does not read a prefix"),
      readFile: async () => Buffer.from([...BYTES, 9]),
      close: async () => { closed = true; },
    }) });
  assert.deepEqual(result, { ok: false, refusal: "integrity" });
  assert.equal(closed, true);
});

test("read-chat-attachment: a file reached through a SYMLINKED batch directory is refused, even with matching dev/ino/size", async (t) => {
  const staged = await stage(t);
  const realBatch = resolve(staged.uploadDirectory, "real-batch");
  await mkdir(realBatch, { recursive: true });
  await writeFile(resolve(realBatch, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.bin"), BYTES);
  await rm(staged.batchDirectory, { recursive: true });
  await symlink(realBatch, staged.batchDirectory);
  // Recorded AFTER the swap, so the identity is the one `lstat` reports THROUGH the symlink: a
  // regular file with matching device, inode and size. `lstat` does not follow a symlinked PARENT
  // — only the final component is left unfollowed — so every other check in the gate passes and
  // the canonical-path comparison is the only one that can still refuse.
  //
  // This construction exists because the obvious version of this test (swap the directory, leave a
  // DIFFERENT file behind) is caught by the inode comparison instead, and so passes just as well
  // against an implementation with no `realpath` call at all — proven by mutating it away.
  await writeSidecar(staged);

  assert.deepEqual(await read(staged), { ok: false, refusal: "integrity" });
});

test("read-chat-attachment: a file that changed size, changed inode, or vanished is refused", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);

  await writeFile(staged.filePath, new Uint8Array([...BYTES, 9]));
  assert.deepEqual(await read(staged), { ok: false, refusal: "integrity" }, "appended");

  await writeSidecar(staged, { ino: 999999999 });
  assert.deepEqual(await read(staged), { ok: false, refusal: "integrity" }, "different inode");

  await writeSidecar(staged, { dev: 999999999 });
  assert.deepEqual(await read(staged), { ok: false, refusal: "integrity" }, "different device");

  await writeSidecar(staged);
  await rm(staged.filePath);
  assert.deepEqual(await read(staged), { ok: false, refusal: "integrity" }, "vanished");
});

test("read-chat-attachment: an upload directory that does not exist is not found, not a crash", async (t) => {
  const staged = await stage(t);
  await rm(staged.uploadDirectory, { recursive: true, force: true });

  assert.deepEqual(await read(staged), { ok: false, refusal: "no-record" });
});

test('read-chat-attachment: the video preview size cap refuses an owned file before payload read', async t => {
  const staged = await stage(t);
  await writeSidecar(staged);
  assert.deepEqual(await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { maxBytes: BYTES.byteLength - 1 }), { ok: false, refusal: 'too-large' });
  const accepted = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { maxBytes: BYTES.byteLength });
  assert.equal(accepted.ok, true);
  if (accepted.ok) assert.deepEqual(new Uint8Array(accepted.bytes), BYTES);
});

// ---------------------------------------------------------------------------
// Branch pins: owner, size-cap and sidecar-path boundaries
// ---------------------------------------------------------------------------

test("read-chat-attachment: an empty caller id never matches a record whose owner is also empty", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged, { ownerId: "" });
  assert.deepEqual(await read(staged, { ownerId: "" }), { ok: false, refusal: "not-owner" });
});

/** Writes raw sidecar JSON text, for numbers `JSON.stringify` cannot produce (an overflowing literal). */
async function writeRawSidecar({ staged, sizeLiteral }: { staged: Staged; sizeLiteral: string }, _options = {}): Promise<void> {
  const info = await lstat(staged.filePath);
  await writeFile(resolve(staged.sidecarDirectory, "attachment_11111111-2222-3333-4444-555555555555.json"),
    `{"id":${JSON.stringify(REF)},"filePath":${JSON.stringify(staged.filePath)},"name":"v.mp4","kind":"video","size":${sizeLiteral},` +
    `"batchId":"${BATCH}","dev":${info.dev},"ino":${info.ino},"createdAt":1,"ownerId":"${OWNER}"}`);
}

test("read-chat-attachment: the size cap refuses a recorded size that overflows to Infinity", async (t) => {
  const staged = await stage(t);
  await writeRawSidecar({ staged, sizeLiteral: "1e999" });
  assert.deepEqual(await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { maxBytes: 1_000_000 }),
    { ok: false, refusal: "too-large" });
});

test("read-chat-attachment: the size cap refuses a recorded size that overflows to -Infinity", async (t) => {
  const staged = await stage(t);
  await writeRawSidecar({ staged, sizeLiteral: "-1e999" });
  assert.deepEqual(await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { maxBytes: 1_000_000 }),
    { ok: false, refusal: "too-large" });
});

test("read-chat-attachment: an upload root reached through a symlink is canonicalized before containment", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged);
  const link = `${staged.uploadDirectory}-link`;
  await symlink(staged.uploadDirectory, link);
  t.after(() => rm(link, { force: true }));
  const result = await readChatAttachmentForOwner({ uploadDirectory: link, ref: REF, ownerId: OWNER }, {  });
  assert.equal(result.ok, true);
});

test("read-chat-attachment: the size cap refuses a negative recorded size", async (t) => {
  const staged = await stage(t);
  await writeSidecar(staged, { size: -1 });
  assert.deepEqual(await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { maxBytes: 1_000_000 }),
    { ok: false, refusal: "too-large" });
});

test("read-chat-attachment: without a cap, an implausible recorded size fails the integrity gate instead", async (t) => {
  const staged = await stage(t);
  await writeRawSidecar({ staged, sizeLiteral: "1e999" });
  assert.deepEqual(await read(staged), { ok: false, refusal: "integrity" });
});

test("read-chat-attachment: an infinite cap cannot admit non-finite recorded metadata", async (t) => {
  const staged = await stage(t);
  await writeRawSidecar({ staged, sizeLiteral: "1e999" });
  let opened = false;
  const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async (filePath, flags) => { opened = true; return open(filePath, flags); }, maxBytes: Infinity });
  assert.deepEqual(result, { ok: false, refusal: "too-large" });
  assert.equal(opened, false);
});

test("read-chat-attachment: no ref, however hostile, maps to a sidecar outside the sidecar directory", () => {
  const sidecarDirectory = resolve("/uploads", ".records");
  for (const ref of ["", ".", "..", "../../etc/passwd", "a/b", "a\\b", "x\0y", "attachment:..", ".json", "%2e%2e%2f"]) {
    const sidecarPath = resolve(sidecarDirectory, chatAttachmentSidecarFileName({ ref }));
    assert.equal(dirname(sidecarPath), sidecarDirectory, `ref ${JSON.stringify(ref)} escaped to ${sidecarPath}`);
  }
});

test("read-chat-attachment: L033 retains the explicit sidecar-parent guard before loading records", async () => {
  // The current filename mapper makes this refusal redundant. This is a source-preservation pin,
  // not a claim of reachable branch coverage: the guard must survive future mapper changes.
  const source = await readFile(new URL(import.meta.resolve("@jini-ai/daemon/http").replace(/[^/]+$/, "attachment-owner-read.js")), "utf8");
  const guard = source.indexOf('if (dirname(sidecarPath) !== sidecarDirectory)');
  const load = source.indexOf("const loaded = await loadSidecar(", guard);
  assert.ok(guard >= 0, "the independent sidecar-parent guard must remain explicit");
  assert.ok(load > guard, "containment must be checked before reading the sidecar");
  assert.match(source.slice(guard, load), /return refuse\("malformed-ref"\)/);
});


test("production binding requests no-follow and closes the checked descriptor", async t => {
  const staged = await stage(t);
  await writeSidecar(staged);
  let flagsSeen: number | undefined;
  let closed = false;
  const result = await readChatAttachmentForOwner({ uploadDirectory: staged.uploadDirectory, ref: REF, ownerId: OWNER }, { openFile: async (filePath, flags) => {
      flagsSeen = flags;
      const handle = await open(filePath, flags);
      return { stat: () => handle.stat(), read: options => handle.read(options), readFile: () => handle.readFile(), close: async () => { closed = true; await handle.close(); } };
    } });
  assert.equal(flagsSeen, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  assert.ok(result.ok);
  assert.equal(closed, true);
});
