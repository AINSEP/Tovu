import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { MediaUploadSizeError, shouldTranscodeOnImport, uploadMedia, type MediaTranscoderPort } from "@jini-ai/cms/media";
import { MAX_UPLOAD_BYTES, VIDEO_UPLOAD_LIMIT_BYTES, uploadLimitFor } from "@tovu/contracts/upload-limits";
import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryBlobStore, InMemoryMediaRepo } from "@jini-ai/cms/media";
import { createDerivedMediaLink } from "@jini-ai/cms/media/site/derived-media-link";
import { withVideoConversionOnImport, type ImportVideoConversion } from "@jini-ai/cms/media/site/import-video-conversion";
import { createConvertingUploader } from "../import-video-conversion.js";
import { recordingIncidents } from "#src/server/__tests__/helpers/process-reporter-probe";
import { operatorVideoNote } from "../import-video-conversion.js";

/**
 * Owner rule 2026-10-31: a .mov/.m4v up to 50 MB is kept as it came; over 50 MB it is converted to a
 * web-safe MP4 and the original is kept. These tests inject a tiny threshold so the rule is exercised
 * with 24-byte files; the real 50 MiB figure belongs to Jini's `shouldTranscodeOnImport`.
 */

const WORKSPACE_ID = "ws-import";
const PRINCIPAL_ID = "owner-1";
const NOW = "2026-11-24T00:00:00.000Z";
// A genuine leading `ftyp isom` box, 24 bytes: sniffs as video/mp4 without being a playable file.
const VIDEO_BYTES = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom"), 0, 0, 2, 0, ...Buffer.from("isomiso2")]);
const CONVERTED = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypmp42"), 0, 0, 0, 0, ...Buffer.from("mp42isom")]);
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function harness() {
  let counter = 0;
  const deps = {
    createHash,
    clock: { nowMs: () => Date.parse(NOW), nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    mediaRepo: new InMemoryMediaRepo({}),
    blobRepo: new InMemoryAssetBlobRepo({}),
    renditionRepo: new InMemoryAssetRenditionRepo({}),
    blobStore: new InMemoryBlobStore(),
  };
  const storeUpload = (input: Parameters<typeof uploadMedia>[0]["input"]) => uploadMedia({ deps, input });
  return { deps, storeUpload };
}
type Harness = ReturnType<typeof harness>;

function fakeTranscoder(result: Awaited<ReturnType<MediaTranscoderPort["transcode"]>> | Error) {
  const calls: Uint8Array[] = [];
  const transcoder: MediaTranscoderPort = {
    async transcode({ input }) {
      calls.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { transcoder, calls };
}

function wired(h: Harness, transcoder: MediaTranscoderPort, optional: { thresholdBytes?: number } = {}) {
  const notes: Array<{ note: string; cause: unknown }> = [];
  const conversion: ImportVideoConversion = {
    deps: {
      ...h.deps,
      transcoder,
      linkDerivedMedia: createDerivedMediaLink({ mediaRepo: h.deps.mediaRepo, clock: h.deps.clock,
        description: ({ title }) => `Web-playable copy of "${title}".`,
        refusal: "The converted video could not be linked to its original, so it was not kept." }),
    },
    reportNote: (entry) => { notes.push(entry); },
    ...optional,
  };
  return { store: withVideoConversionOnImport({ storeUpload: h.storeUpload, conversion }), notes };
}

const videoUpload = (filename = "Clip.mov") => ({
  workspaceId: WORKSPACE_ID, bytes: VIDEO_BYTES, filename, contentType: "video/mp4", createdByPrincipal: PRINCIPAL_ID,
});

test("a video over the import threshold is converted: the original is kept and the copy points back at it", async () => {
  const h = harness();
  const { transcoder, calls } = fakeTranscoder({ ok: true, bytes: CONVERTED });
  const { store, notes } = wired(h, transcoder, { thresholdBytes: 23 });

  const { media } = await store(videoUpload());

  assert.equal(calls.length, 1, "the converter runs exactly once");
  assert.deepEqual(calls[0], VIDEO_BYTES, "it converts the bytes that were uploaded");
  const all = await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID });
  assert.equal(all.length, 2, "the original and one converted copy");
  const original = all.find((item) => item.id === media.id);
  assert.ok(original, "the upload still returns the original, not the copy");
  assert.equal(original.description ?? "", "", "the original is not edited");
  const copy = all.find((item) => item.id !== media.id)!;
  assert.equal(copy.description, 'Web-playable copy of "Clip".');
  assert.deepEqual(notes, []);
});

test("a video exactly at the threshold is kept as it came (the rule is strictly over)", async () => {
  const h = harness();
  const { transcoder, calls } = fakeTranscoder({ ok: true, bytes: CONVERTED });
  const { store } = wired(h, transcoder, { thresholdBytes: VIDEO_BYTES.byteLength });

  await store(videoUpload());

  assert.equal(calls.length, 0);
  assert.equal((await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID })).length, 1);
});

test("a big file that is not a video is never sent to the converter", async () => {
  const h = harness();
  const { transcoder, calls } = fakeTranscoder({ ok: true, bytes: CONVERTED });
  const { store } = wired(h, transcoder, { thresholdBytes: 10 });

  await store({ workspaceId: WORKSPACE_ID, bytes: PNG_BYTES, filename: "pixel.png", contentType: "image/png", createdByPrincipal: PRINCIPAL_ID });

  assert.equal(calls.length, 0);
  assert.equal((await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID })).length, 1);
});

test("with no ffmpeg the upload still succeeds, keeps only the original, and records a plain-words note", async () => {
  const h = harness();
  const message = "Video conversion needs ffmpeg on this computer.";
  const { transcoder } = fakeTranscoder({ ok: false, reason: "unavailable", message });
  const { store, notes } = wired(h, transcoder, { thresholdBytes: 10 });

  const { media } = await store(videoUpload());

  const all = await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID });
  assert.deepEqual(all.map((item) => item.id), [media.id], "no half-made copy is left behind");
  assert.equal(notes.length, 1);
  assert.match(notes[0]!.note, /saved as uploaded/);
  assert.ok(notes[0]!.note.includes(message), "the note says why, in the converter's own words");
});

test("an unexpected converter crash never fails the upload and the note carries no technical text", async () => {
  const h = harness();
  const crash = new Error("spawn ffmpeg ENOENT");
  const { transcoder } = fakeTranscoder(crash);
  const { store, notes } = wired(h, transcoder, { thresholdBytes: 10 });

  const { media } = await store(videoUpload());

  assert.deepEqual((await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID })).map((item) => item.id), [media.id]);
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.note, "The video was saved as uploaded, but a web-playable copy could not be made.");
  assert.equal(notes[0]!.cause, crash, "the real cause is handed to the operator port, not shown to the owner");
});

test("a failed store is not hidden and never reaches the converter", async () => {
  const h = harness();
  const { transcoder, calls } = fakeTranscoder({ ok: true, bytes: CONVERTED });
  const refusal = new Error("That file is 60 MB; the limit is 50 MB.");
  const conversion: ImportVideoConversion = { deps: { ...h.deps, transcoder, linkDerivedMedia: async () => {} }, reportNote: () => {}, thresholdBytes: 10 };
  const store = withVideoConversionOnImport({ storeUpload: async () => { throw refusal; }, conversion });

  await assert.rejects(store(videoUpload()), refusal);
  assert.equal(calls.length, 0);
});

test("with no conversion configured the store function is returned untouched", () => {
  const h = harness();
  assert.equal(withVideoConversionOnImport({ storeUpload: h.storeUpload, conversion: undefined }), h.storeUpload);
});

test("the video cap sits above Jini's import threshold, so the conversion is reachable; images stay at the old cap", () => {
  // Pinned on purpose (owner 2026-11-24: video cap 500 MB). The conversion only runs for a video over
  // the threshold, so a video limit at or below it would silently make the hook dead code again.
  assert.equal(shouldTranscodeOnImport({ sizeBytes: MAX_UPLOAD_BYTES, contentType: "video/quicktime" }), false);
  assert.equal(shouldTranscodeOnImport({ sizeBytes: MAX_UPLOAD_BYTES + 1, contentType: "video/quicktime" }), true);
  assert.ok(uploadLimitFor({ contentType: "video/quicktime" }) > MAX_UPLOAD_BYTES, "a 60 MB video must pass the limit and reach the conversion");
  assert.equal(shouldTranscodeOnImport({ sizeBytes: VIDEO_UPLOAD_LIMIT_BYTES, contentType: "video/quicktime" }), true);
  assert.equal(uploadLimitFor({ contentType: "image/png" }), MAX_UPLOAD_BYTES);
});

// B-VIDEO-NOTE.T: the request that stored the original carries the fixed code; the cause stays in the sink.
test("a failed video conversion returns the original and never serializes its cause", async () => {
  const h = harness();
  const canary = "CANARY-7f3 /opt/provider/ffmpeg said: quota exhausted";
  const { transcoder, calls } = fakeTranscoder(new Error(canary));
  const { store, notes } = wired(h, transcoder, { thresholdBytes: 10 });

  const result = await store(videoUpload());

  assert.equal(calls.length, 1, "the converter is attempted once");
  assert.ok(await h.deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: result.media.id }), "the original still resolves");
  assert.equal((result as { conversionNotice?: unknown }).conversionNotice, "web-copy-unavailable");
  assert.deepEqual(Object.keys(result).sort(), ["conversionNotice", "media"]);
  assert.ok(!JSON.stringify(result).includes("CANARY-7f3"), "the cause is never serialized into the result");
  assert.equal((notes[0]!.cause as Error).message, canary, "the cause reaches only the injected diagnostic sink");
});

test("a converted, untouched, or non-video upload carries no conversion notice", async () => {
  for (const [upload, threshold] of [[videoUpload(), 10], [videoUpload(), VIDEO_BYTES.byteLength]] as const) {
    const h = harness();
    const { transcoder } = fakeTranscoder({ ok: true, bytes: CONVERTED });
    const { store } = wired(h, transcoder, { thresholdBytes: threshold });
    assert.ok(!("conversionNotice" in await store(upload)));
  }
  const h = harness();
  const { store } = wired(h, fakeTranscoder(new Error("never called")).transcoder, { thresholdBytes: 10 });
  assert.ok(!("conversionNotice" in await store({ workspaceId: WORKSPACE_ID, bytes: PNG_BYTES, filename: "pixel.png", contentType: "image/png", createdByPrincipal: PRINCIPAL_ID })));
});

test("Tovu's uploader without video options enforces the injected cap and preserves accepted bytes", async () => {
  for (const options of [undefined, { video: undefined }]) {
    const h = harness();
    const tooSmall = createConvertingUploader({ uploadDeps: h.deps, mediaRepo: h.deps.mediaRepo,
      clock: h.deps.clock, caps: { maxUploadBytes: 23 } }, options);
    await assert.rejects(tooSmall(videoUpload()), (error: unknown) => {
      assert.ok(error instanceof MediaUploadSizeError);
      assert.equal(error.message, "That file is 24 bytes; the limit is 23 bytes.");
      assert.equal(error.fileBytes, 24);
      assert.equal(error.limitBytes, 23);
      return true;
    });
    assert.deepEqual(await h.deps.blobRepo.list({ workspaceId: WORKSPACE_ID }), []);
    const store = createConvertingUploader({ uploadDeps: h.deps, mediaRepo: h.deps.mediaRepo,
      clock: h.deps.clock, caps: { maxUploadBytes: 24 } }, options);
    assert.deepEqual(await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);

    const result = await store(videoUpload());

    const rows = await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID });
    assert.deepEqual(rows.map(row => [row.id, row.title, row.createdBy, row.source.sha256]), [
      [result.media.id, "Clip", PRINCIPAL_ID, createHash("sha256").update(VIDEO_BYTES).digest("hex")],
    ]);
    assert.equal(Object.hasOwn(result, "conversionNotice"), false);
    const blob = await h.deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: result.media.source.sha256 });
    assert.ok(blob);
    assert.deepEqual(await h.deps.blobStore.get({ storageKey: blob.storageKey }), VIDEO_BYTES);
  }
});

test("Tovu's uploader links the converted copy using the original title and the injected clock", async () => {
  const h = harness();
  const { transcoder, calls } = fakeTranscoder({ ok: true, bytes: CONVERTED });
  const notes: Array<{ note: string; cause: unknown }> = [];
  const linkedAt = "2026-11-25T12:34:56.000Z";
  // Keep the link clock distinct from the upload clock so using the wrong clock is observable.
  const store = createConvertingUploader({ uploadDeps: h.deps, mediaRepo: h.deps.mediaRepo,
    clock: { nowMs: () => Date.parse(linkedAt) }, caps: { maxUploadBytes: 64 } }, {
    video: { ports: { transcoder }, thresholdBytes: 23, reportNote: entry => { notes.push(entry); } },
  });
  assert.deepEqual(await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);

  const result = await store(videoUpload('Summer "Holiday".mov'));

  assert.deepEqual(calls, [VIDEO_BYTES]);
  assert.deepEqual(notes, []);
  assert.equal(Object.hasOwn(result, "conversionNotice"), false);
  const original = await h.deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: result.media.id });
  assert.deepEqual(original, result.media, "linking the copy must not edit the original");
  assert.equal(original?.title, 'Summer "Holiday"');
  assert.equal(original?.description ?? "", "");
  assert.equal(original?.version, 1);
  assert.equal(original?.updatedAt, NOW);
  assert.equal(original?.source.sha256, createHash("sha256").update(VIDEO_BYTES).digest("hex"));
  const rows = await h.deps.mediaRepo.list({ workspaceId: WORKSPACE_ID });
  assert.equal(rows.length, 2);
  const copy = rows.find(row => row.id !== result.media.id);
  assert.ok(copy);
  assert.equal(copy.description, 'Web-playable copy of "Summer "Holiday"".');
  assert.equal(copy.updatedAt, linkedAt);
  assert.equal(copy.createdBy, PRINCIPAL_ID);
  assert.equal(copy.source.sha256, createHash("sha256").update(CONVERTED).digest("hex"));
  const blob = await h.deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: copy.source.sha256 });
  assert.ok(blob);
  assert.deepEqual(await h.deps.blobStore.get({ storageKey: blob.storageKey }), CONVERTED);
});

test("a skipped import conversion records the original cause", (t) => {
  t.mock.method(console, "warn", () => {});
  const { reporter, recorded } = recordingIncidents();
  const cause = new Error("converter crashed");

  operatorVideoNote({ reporter })({ note: "The video was kept as uploaded.", cause });

  assert.deepEqual(recorded, [cause]);
});
