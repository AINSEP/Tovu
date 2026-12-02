import assert from "node:assert/strict";
import test from "node:test";
import type { MediaRecord } from "@jini-ai/cms/media";

import { describeEachDialect } from "../../kernel/__tests__/dialect-matrix.js";
import { SqlMediaRepo, type MediaChangeSink } from "../media-repo.js";

const WORKSPACE = "media-persistence";
const NOW = "2026-11-01T10:00:00.000Z";

function media({ id }: { id: string }, overrides: Partial<MediaRecord> = {}): MediaRecord {
  return {
    id, workspaceId: WORKSPACE, kind: "media", originalFilename: null,
    title: "Interview", slug: `interview-${id}`, alt: "An interview", caption: "Speaker", credit: "Reporter",
    source: { sha256: "a".repeat(64) }, status: "active", createdAt: NOW, updatedAt: NOW, version: 1,
    width: null, height: null, cssClass: null, htmlAttributes: null, captions: null,
    ...overrides,
  };
}

describeEachDialect("media persistence edge cases", {
  tables: ["media", "media_slug_history"], make: kernel => ({ kernel, repo: new SqlMediaRepo(kernel) }),
}, make => {
  for (const writer of ["save", "insertIfAbsent"] as const) {
    test(`${writer} persists captions; a versioned edit clears the label and then the track`, async () => {
      const { kernel, repo } = make();
      const original = media({ id: "captioned" }, {
        captions: { assetId: "english-vtt", srclang: "en-GB", label: "English captions" },
        description: "A reporter interviews the speaker.",
      });
      await repo[writer](original);
      assert.deepEqual(await new SqlMediaRepo(kernel).findById({ workspaceId: WORKSPACE, id: original.id }), original);

      const unlabeled = { ...original, version: 2, captions: { assetId: "french-vtt", srclang: "fr", label: null } };
      assert.deepEqual(await repo.saveIfVersion({ record: unlabeled, ifVersion: 1 }), { applied: true });
      assert.deepEqual(await repo.findBySlug({ workspaceId: WORKSPACE, slug: original.slug }), unlabeled);
      const cleared = { ...unlabeled, version: 3, captions: null };
      assert.deepEqual(await repo.saveIfVersion({ record: cleared, ifVersion: 2 }), { applied: true });
      assert.deepEqual(await new SqlMediaRepo(kernel).findById({ workspaceId: WORKSPACE, id: original.id }), cleared);
    });
  }

  test("legacy input without kind or filename persists as media and reports the default kind on each write", async () => {
    const { kernel } = make();
    const changes: Parameters<MediaChangeSink["changed"]>[0][] = [];
    const repo = new SqlMediaRepo(kernel, { changes: { changed: async change => { changes.push(change); } } });
    const { kind: _kind, originalFilename: _filename, ...legacy } = media({ id: "legacy-input" });
    await repo.save(legacy);
    const edited = { ...legacy, title: "Edited interview", version: 2, updatedAt: "2026-11-01T10:01:00.000Z" };
    assert.deepEqual(await repo.saveIfVersion({ record: edited, ifVersion: 1 }), { applied: true });
    assert.deepEqual(await new SqlMediaRepo(kernel).findById({ workspaceId: WORKSPACE, id: legacy.id }), {
      ...edited, kind: "media", originalFilename: null,
    });
    assert.deepEqual(changes, [
      { workspaceId: WORKSPACE, mediaId: legacy.id, kind: "media", marker: "v1:2026-11-01T10:00:00.000Z" },
      { workspaceId: WORKSPACE, mediaId: legacy.id, kind: "media", marker: "v2:2026-11-01T10:01:00.000Z" },
    ]);
  });

  test("creation retains private source and codec metadata without leaking it to a public sibling sharing bytes", async () => {
    const { kernel, repo } = make();
    const privateVideo = media({ id: "private" }, {
      source: { sha256: "a".repeat(64), contentType: "video/quicktime", videoCodec: "hevc",
        private: true, provenance: { kind: "upload", path: "private.mov" } },
    });
    const publicVideo = media({ id: "public" }, {
      source: { sha256: "a".repeat(64), contentType: "video/mp4", provenance: { kind: "upload", path: "public.mp4" } },
    });
    await repo.save(privateVideo);
    assert.deepEqual(await repo.insertIfAbsent(publicVideo), { applied: true });
    const reopened = new SqlMediaRepo(kernel);
    assert.deepEqual(await reopened.findById({ workspaceId: WORKSPACE, id: privateVideo.id }), privateVideo);
    assert.deepEqual(await reopened.findById({ workspaceId: WORKSPACE, id: publicVideo.id }), publicVideo);
  });

  for (const writer of ["save", "saveIfVersion"] as const) {
    test(`${writer} gives a legacy NULL slug a name without reserving the fallback id as a retired slug`, async () => {
      const { kernel, repo } = make();
      const original = media({ id: "unnamed" });
      await repo.save(original);
      await kernel.run(db => db.updateTable("media").set({ slug: null }).where("id", "=", original.id).execute());
      assert.equal((await repo.findById({ workspaceId: WORKSPACE, id: original.id }))?.slug, "unnamed");
      const renamed = { ...original, slug: "named-interview", version: 2 };
      if (writer === "save") await repo.save(renamed);
      else assert.deepEqual(await repo.saveIfVersion({ record: renamed, ifVersion: 1 }), { applied: true });
      assert.deepEqual(await repo.findBySlug({ workspaceId: WORKSPACE, slug: "named-interview" }), renamed);
      assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE, mediaId: original.id }), []);
      assert.equal(await repo.findBySlug({ workspaceId: WORKSPACE, slug: "unnamed" }), null);
    });
  }
});
