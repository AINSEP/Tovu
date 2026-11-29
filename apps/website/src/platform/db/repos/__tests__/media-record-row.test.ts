import assert from "node:assert/strict";
import test from "node:test";
import type { Selectable } from "kysely";

import type { MediaTable } from "../../content-database.generated.js";
import { toMediaRecord } from "../media-record-row.js";

const row: Selectable<MediaTable> = {
  id: "film-7", workspace_id: "library", created_by: null, kind: "media", original_filename: null,
  title: "An interview", slug: "interview", alt: "", caption: "", credit: "", source_sha256: "a".repeat(64),
  source_metadata_json: null, status: "active", created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-02-01T00:00:00.000Z", version: 2, width: null, height: null, css_class: null,
  html_attributes: null, captions_media_id: "english-track", captions_srclang: "en",
  captions_label: null, description: null,
};

test("a video needs both a captions asset and a language, but not a label", () => {
  assert.deepEqual(toMediaRecord(row).captions, { assetId: "english-track", srclang: "en", label: null });
  assert.equal(toMediaRecord({ ...row, captions_media_id: null }).captions, null);
  assert.equal(toMediaRecord({ ...row, captions_srclang: null }).captions, null);
});

test("a stored row maps every column, with the legacy fallbacks for an unattributed, pre-backfill media row", () => {
  assert.deepEqual(toMediaRecord(row), {
    id: "film-7", workspaceId: "library", kind: "media", originalFilename: null, title: "An interview", slug: "interview",
    alt: "", caption: "", credit: "", source: { sha256: "a".repeat(64) }, status: "active",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:00.000Z", version: 2, width: null, height: null,
    cssClass: null, htmlAttributes: null, captions: { assetId: "english-track", srclang: "en", label: null },
  });
  const legacy = toMediaRecord({ ...row, slug: null, kind: "unknown-kind" });
  assert.equal(legacy.slug, "film-7");
  assert.equal(legacy.kind, "media");
  assert.equal("createdBy" in legacy, false);
  assert.equal("description" in legacy, false);
});

test("an attributed document row keeps its creator, filename, source metadata, label and an explicitly cleared description", () => {
  const record = toMediaRecord({
    ...row, created_by: "owner-1", kind: "document", original_filename: "brief.pdf",
    source_metadata_json: JSON.stringify({ mimeType: "application/pdf", bytes: 12 }), captions_label: "English", description: "",
  });
  assert.equal(record.createdBy, "owner-1");
  assert.equal(record.kind, "document");
  assert.equal(record.originalFilename, "brief.pdf");
  assert.deepEqual(record.source, { sha256: "a".repeat(64), mimeType: "application/pdf", bytes: 12 });
  assert.deepEqual(record.captions, { assetId: "english-track", srclang: "en", label: "English" });
  assert.equal(record.description, "");
  assert.equal(toMediaRecord({ ...row, description: "A talk" }).description, "A talk");
});
