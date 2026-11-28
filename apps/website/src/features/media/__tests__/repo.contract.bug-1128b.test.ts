import assert from "node:assert/strict";
import test from "node:test";
import { updateMediaMetadata, type MediaRecord } from "@jini-ai/cms/media";
import { freshSqliteContentKernel } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { SqlMediaRepo } from "#src/platform/db/repos/media-repo";

test("BUG Q-TB01-21: a pending slug edit preserves a concurrent caption edit", async t => {
  const kernel = freshSqliteContentKernel();
  t.after(() => kernel.close());
  const key = { workspaceId: "workspace-1", id: "photo" };
  const at = "2026-11-01T00:00:00.000Z";
  const clock = { nowMs: () => Date.parse(at) + 1000 };
  const initial: MediaRecord = { ...key, kind: "media", originalFilename: null, title: "Photo",
    slug: "photo", alt: "", caption: "Original caption", credit: "", source: { sha256: "a".repeat(64) },
    status: "active", createdAt: at, updatedAt: at, version: 1, width: null, height: null,
    cssClass: null, htmlAttributes: null };
  const repo = new SqlMediaRepo(kernel);
  await repo.save(initial);

  // Land the second edit while the first is resolving its slug, after its initial row read.
  let duringLookup = async () => {
    await updateMediaMetadata({ deps: { clock, mediaRepo: repo }, input: { ...key, caption: "New caption" } });
  };
  class InterleavedRepo extends SqlMediaRepo {
    override async findBySlug(input: Parameters<SqlMediaRepo["findBySlug"]>[0]) {
      const result = await super.findBySlug(input);
      const commit = duringLookup;
      duringLookup = async () => {};
      await commit();
      return result;
    }
  }
  await updateMediaMetadata({
    deps: { clock, mediaRepo: new InterleavedRepo(kernel) }, input: { ...key, slug: "renamed-photo" },
  });
  const stored = await repo.findById(key);
  assert.ok(stored);
  assert.deepEqual({ slug: stored.slug, caption: stored.caption, version: stored.version },
    { slug: "renamed-photo", caption: "New caption", version: 3 });
});
