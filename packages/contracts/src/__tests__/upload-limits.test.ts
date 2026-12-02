import assert from "node:assert/strict";
import test from "node:test";
import * as packagedUploadLimits from "@tovu/contracts/upload-limits";
import { MAX_UPLOAD_BATCH_BYTES, MAX_UPLOAD_BYTES, VIDEO_UPLOAD_LIMIT_BYTES, uploadLimitFor, uploadLimitForFile } from "../upload-limits.js";

test("the shared upload limit is 50 MiB, and one chat message may carry two such files", () => {
  assert.equal(MAX_UPLOAD_BYTES, 50 * 1024 * 1024);
  assert.ok(MAX_UPLOAD_BATCH_BYTES >= 2 * MAX_UPLOAD_BYTES);
});

test("a chat message may carry one largest video plus one other full-size file, so the batch cap never refuses a file the per-file cap allows", () => {
  assert.equal(MAX_UPLOAD_BATCH_BYTES, VIDEO_UPLOAD_LIMIT_BYTES + MAX_UPLOAD_BYTES);
});

test("a file is held to the video limit by its type, or by its extension when the type is unknown (chat attachments upload as octet-stream)", () => {
  assert.equal(uploadLimitForFile({ name: "a", type: "video/mp4" }), VIDEO_UPLOAD_LIMIT_BYTES);
  for (const name of ["clip.mp4", "CLIP.MOV", "a.b.webm", "x.m4v"]) assert.equal(uploadLimitForFile({ name, type: "" }), VIDEO_UPLOAD_LIMIT_BYTES, name);
  for (const name of ["photo.png", "doc.pdf", "mp4", "video.mp4.txt", "noext"]) assert.equal(uploadLimitForFile({ name, type: "" }), MAX_UPLOAD_BYTES, name);
  assert.equal(uploadLimitForFile({ name: "clip.mp4", type: "image/png" }), VIDEO_UPLOAD_LIMIT_BYTES, "a declared image type does not hide a video extension from the server-side name check");
});

test("the content-type upload policy matches video MIME case-insensitively and keeps other files at 50 MiB", () => {
  assert.equal(uploadLimitFor({ contentType: "VIDEO/WEBM" }), 500 * 1024 * 1024);
  assert.equal(uploadLimitFor({ contentType: "application/video" }), 50 * 1024 * 1024);
});

// The public entry resolves to dist, the runtime artifact named in the coverage gap.
test("the packaged media caps are 50 MiB per non-video and 500 MiB per video, with a 550 MiB chat batch", () => {
  assert.equal(packagedUploadLimits.MAX_UPLOAD_BYTES, 52_428_800);
  assert.equal(packagedUploadLimits.VIDEO_UPLOAD_LIMIT_BYTES, 524_288_000);
  assert.deepEqual(packagedUploadLimits.UPLOAD_CAPS, { maxUploadBytes: 52_428_800, maxVideoUploadBytes: 524_288_000 });
  assert.equal(packagedUploadLimits.MAX_UPLOAD_BATCH_BYTES, 576_716_800);
});

test("the packaged MIME policy gives video types a larger cap case-insensitively and requires the video prefix", () => {
  for (const contentType of ["video/mp4", "VIDEO/WEBM", "Video/QuickTime"]) {
    assert.equal(packagedUploadLimits.uploadLimitFor({ contentType }), 524_288_000, contentType);
  }
  for (const contentType of ["", "image/png", "application/video", "x-video/mp4", "video"]) {
    assert.equal(packagedUploadLimits.uploadLimitFor({ contentType }), 52_428_800, contentType);
  }
});

test("a leading dot alone is not a video extension, but a filename before the dot enables each supported video extension", () => {
  for (const extension of ["mp4", "webm", "mov", "m4v"]) {
    assert.equal(packagedUploadLimits.uploadLimitForFile({ name: `.${extension}`, type: "" }), 52_428_800, extension);
    assert.equal(packagedUploadLimits.uploadLimitForFile({ name: `clip.${extension}`, type: "" }), 524_288_000, extension);
    assert.equal(packagedUploadLimits.uploadLimitForFile({ name: `clip.part.${extension.toUpperCase()}`, type: "" }), 524_288_000, extension);
  }
});

test("video MIME still grants the video cap when the filename has no usable video extension", () => {
  for (const name of [".mp4", "clip.txt", "clip.mp4.txt", "clip.", ""]) {
    assert.equal(packagedUploadLimits.uploadLimitForFile({ name, type: "VIDEO/MP4" }), 524_288_000, name);
    assert.equal(packagedUploadLimits.uploadLimitForFile({ name, type: "application/octet-stream" }), 52_428_800, name);
  }
});
