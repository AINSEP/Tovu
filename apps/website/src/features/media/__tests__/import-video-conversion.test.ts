import assert from "node:assert/strict";
import test from "node:test";
import { shouldTranscodeOnImport } from "@jini-ai/cms/media";
import { MAX_UPLOAD_BYTES, VIDEO_UPLOAD_LIMIT_BYTES, uploadLimitFor } from "@tovu/contracts/upload-limits";

test("the video cap sits above Jini's import threshold, so the conversion is reachable; images stay at the old cap", () => {
  // Pinned on purpose (owner 2026-11-24: video cap 500 MB). The conversion only runs for a video over
  // the threshold, so a video limit at or below it would silently make the hook dead code again.
  assert.equal(shouldTranscodeOnImport({ sizeBytes: MAX_UPLOAD_BYTES, contentType: "video/quicktime" }), false);
  assert.equal(shouldTranscodeOnImport({ sizeBytes: MAX_UPLOAD_BYTES + 1, contentType: "video/quicktime" }), true);
  assert.ok(uploadLimitFor({ contentType: "video/quicktime" }) > MAX_UPLOAD_BYTES, "a 60 MB video must pass the limit and reach the conversion");
  assert.equal(shouldTranscodeOnImport({ sizeBytes: VIDEO_UPLOAD_LIMIT_BYTES, contentType: "video/quicktime" }), true);
  assert.equal(uploadLimitFor({ contentType: "image/png" }), MAX_UPLOAD_BYTES);
});
