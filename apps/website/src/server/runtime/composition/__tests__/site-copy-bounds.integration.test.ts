import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./site-copy.fixture.js";
import { fixtureManifest } from "#src/features/site-backup/__tests__/archive.fixture";
import { parseArchiveManifest } from "#src/features/site-backup/archive-manifest";

test("large preview reads metadata without fetching media or expanding past run reports", async t => {
  const { deps, h, post, upload } = await fixture(t);
  const insert = h.db.$client.prepare("INSERT INTO posts (id,workspace_id,title,slug,body_json,status,kind,updated_at,version) SELECT ?,workspace_id,title,?,body_json,status,kind,updated_at,1 FROM posts WHERE id='post-0'");
  for (let i = 0; i < 1000; i++) insert.run("story-" + i, "story-" + i);
  const incoming = await upload();
  const get = t.mock.method(deps.blobStore, "get");
  const put = t.mock.method(deps.blobStore, "putIfAbsent");
  const history = t.mock.method(deps.publishContentRunRepo, "findById");
  const { rows } = await post("site-imports/" + incoming.importId + "/update/plan");
  assert.equal(rows.filter((row: { state: string }) => row.state === "new").length, 1000);
  assert.equal(get.mock.callCount(), 0);
  assert.equal(put.mock.callCount(), 0);
  assert.equal(history.mock.callCount(), 0);
});

test("legacy manifests have no copy identity, damaged declarations are refused", async t => {
  const { importFixture } = await import("#src/features/site-backup/__tests__/import.fixture");
  const { plan } = await importFixture(t);
  const files = new Map(plan.bufferedFiles?.map(file => [file.path, file.content]));
  assert.ok(plan.database, "The plan must include the database");
  files.set("content.db", plan.database.bytes);
  const legacy = fixtureManifest({ plan, files });
  const parse = (value: string) => parseArchiveManifest({ bytes: Buffer.from(value), schema: plan.schema });
  assert.equal(parse(legacy).site.copyId, undefined);
  const damaged = JSON.parse(legacy);
  damaged.site.copyId = "bad-id";
  assert.throws(() => parse(JSON.stringify(damaged)), { code: "INVALID_ARCHIVE" });
});
