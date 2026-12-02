import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { rebuildImportDatabase } from "../site-portability.js";

const AT = "2030-01-01T00:00:00.000Z";
const DOCUMENT_SHA = "1".repeat(64), ORDINARY_SHA = "2".repeat(64);
const DOCUMENT_KEY = `ws/archive-source/blobs/11/${DOCUMENT_SHA}`;
const ORDINARY_KEY = `ws/archive-source/blobs/22/${ORDINARY_SHA}`;
const RECIPIENT_KEY = `ws/workspace-local/blobs/11/${DOCUMENT_SHA}`;

/** A shared blob has both a private document and an ordinary media user; the other blob is ordinary only. */
function sourceWithMedia(_required: Record<string, never>, _optional = {}) {
  const source = openContentDb({ filePath: ":memory:" });
  source.$client.prepare("INSERT INTO workspaces(id,slug,name,created_at) VALUES ('archive-source','export','Export',?)").run(AT);
  const blob = source.$client.prepare("INSERT INTO asset_blobs(id,workspace_id,sha256,storage_key,created_by_principal,created_at,status,document_owned) VALUES (?,'archive-source',?,?,'source',?,'active',?)");
  blob.run("shared-blob", DOCUMENT_SHA, DOCUMENT_KEY, AT, 1);
  blob.run("ordinary-blob", ORDINARY_SHA, ORDINARY_KEY, AT, 0);
  const media = source.$client.prepare("INSERT INTO media(id,workspace_id,kind,original_filename,title,alt,caption,credit,source_sha256,status,created_at,updated_at,version) VALUES (?,'archive-source',?,?,?,'','','',?,'active',?,?,1)");
  media.run("document", "document", "notes.md", "Notes", DOCUMENT_SHA, AT, AT);
  media.run("shared-media", "media", null, "Shared bytes", DOCUMENT_SHA, AT, AT);
  media.run("ordinary-media", "media", null, "Ordinary bytes", ORDINARY_SHA, AT, AT);
  const rendition = source.$client.prepare("INSERT INTO asset_renditions(id,workspace_id,asset_id,transform_name,version,storage_key,created_at) VALUES (?,'archive-source',?,'original',1,?,?)");
  rendition.run("document-original", "document", DOCUMENT_KEY, AT);
  rendition.run("shared-original", "shared-media", DOCUMENT_KEY, AT);
  rendition.run("ordinary-original", "ordinary-media", ORDINARY_KEY, AT);
  return source;
}

test("import remaps a document's shared blob and both original renditions while retaining ordinary blob keys", async t => {
  const source = sourceWithMedia({});
  t.after(() => source.$client.close());
  const before = source.$client.serialize();

  // Exercise the real isolated helper through its public host; never import its process entrypoint.
  const projection = await rebuildImportDatabase({ snapshot: before });
  const imported = new Database(projection.bytes);
  t.after(() => imported.close());

  assert.deepEqual(imported.prepare("SELECT id FROM workspaces").all(), [{ id: "workspace-local" }]);
  assert.deepEqual(imported.prepare("SELECT id,workspace_id,storage_key,document_owned FROM asset_blobs ORDER BY id").all(), [
    { id: "ordinary-blob", workspace_id: "workspace-local", storage_key: ORDINARY_KEY, document_owned: 0 },
    { id: "shared-blob", workspace_id: "workspace-local", storage_key: RECIPIENT_KEY, document_owned: 1 },
  ]);
  assert.deepEqual(imported.prepare("SELECT id,workspace_id,storage_key FROM asset_renditions ORDER BY id").all(), [
    { id: "document-original", workspace_id: "workspace-local", storage_key: RECIPIENT_KEY },
    { id: "ordinary-original", workspace_id: "workspace-local", storage_key: ORDINARY_KEY },
    { id: "shared-original", workspace_id: "workspace-local", storage_key: RECIPIENT_KEY },
  ]);
  assert.deepEqual(imported.prepare("SELECT id,workspace_id,kind FROM media ORDER BY id").all(), [
    { id: "document", workspace_id: "workspace-local", kind: "document" },
    { id: "ordinary-media", workspace_id: "workspace-local", kind: "media" },
    { id: "shared-media", workspace_id: "workspace-local", kind: "media" },
  ]);
  assert.deepEqual(projection.media.map(({ storageKey, destinationStorageKey }) => ({ storageKey, destinationStorageKey }))
    .sort((left, right) => left.storageKey.localeCompare(right.storageKey)), [
    { storageKey: DOCUMENT_KEY, destinationStorageKey: RECIPIENT_KEY },
    { storageKey: DOCUMENT_KEY, destinationStorageKey: RECIPIENT_KEY },
    { storageKey: DOCUMENT_KEY, destinationStorageKey: RECIPIENT_KEY },
    { storageKey: ORDINARY_KEY, destinationStorageKey: undefined },
    { storageKey: ORDINARY_KEY, destinationStorageKey: undefined },
  ]);
  assert.deepEqual(source.$client.serialize(), before, "import never rewrites the source snapshot");
});
