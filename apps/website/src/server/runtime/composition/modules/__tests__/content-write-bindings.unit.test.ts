import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import { barePost } from "#src/server/inbound/admin-http/routes/posts/__tests__/preview-fixtures";
import { pageUpdateInverse, postCreateInput, postUpdateInverse } from "../content-write-bindings.js";

test("a post rollback restores undecided optional fields as null and keeps an absent extension bag absent", () => {
  for (const missing of [undefined, null]) {
    const prior = { ...barePost, templateChoice: missing, overridesThemePage: missing, publishAt: missing,
      featuredMediaId: missing, author: missing, showAuthor: missing } as PostRecord;
    assert.deepEqual(postUpdateInverse({ prior }), {
      title: "Draft title", slug: "draft-slug", bodyJson: { type: "doc", content: [] }, status: "draft",
      templateChoice: null, overridesThemePage: null, publishAt: null, featuredMediaId: null, author: null, showAuthor: false,
    });
    assert.deepEqual(pageUpdateInverse({ prior }), {
      title: "Draft title", slug: "draft-slug", bodyJson: { type: "doc", content: [] }, status: "draft",
      publishAt: null, featuredMediaId: null,
    });
  }
});

test("a post rollback preserves explicit false, scheduling, attribution and extension data", () => {
  const prior = { ...barePost, templateChoice: "article.html", overridesThemePage: false,
    publishAt: "2026-12-01T12:00:00.000Z", featuredMediaId: "media-7", author: "Ada", showAuthor: true,
    ext: { "word-count": { count: 73 } } } as PostRecord;
  const before = structuredClone(prior);
  assert.deepEqual(postUpdateInverse({ prior }), {
    title: "Draft title", slug: "draft-slug", bodyJson: { type: "doc", content: [] }, status: "draft",
    templateChoice: "article.html", overridesThemePage: false, publishAt: "2026-12-01T12:00:00.000Z",
    featuredMediaId: "media-7", author: "Ada", showAuthor: true, ext: { "word-count": { count: 73 } },
  });
  assert.deepEqual(pageUpdateInverse({ prior }), {
    title: "Draft title", slug: "draft-slug", bodyJson: { type: "doc", content: [] }, status: "draft",
    publishAt: "2026-12-01T12:00:00.000Z", featuredMediaId: "media-7",
  });
  assert.deepEqual(prior, before);
});

test("post creation keeps the full editor snapshot while taking identity and provenance from the host", () => {
  const body = {
    title: "Scheduled story", slug: "scheduled-story", bodyJson: { type: "doc", content: [] }, status: "draft",
    author: "Ada", showAuthor: false, templateChoice: "article.html", overridesThemePage: false,
    hideCoverImageInBody: true, publishAt: "2026-12-01T12:00:00.000Z", featuredMediaId: "media-7",
    workspaceId: "forged-workspace", actorId: "forged-actor", actor: { id: "forged-actor", kind: "system" }, analyticsSource: "forged",
  };
  const before = structuredClone(body);
  assert.deepEqual(postCreateInput({ body, workspaceId: "workspace-7", postId: "post-7", actorId: "owner-7" }), {
    workspaceId: "workspace-7", id: "post-7", actorId: "owner-7", actor: { id: "owner-7", kind: "user" }, analyticsSource: "admin",
    title: "Scheduled story", slug: "scheduled-story", bodyJson: { type: "doc", content: [] }, status: "draft",
    author: "Ada", showAuthor: false, templateChoice: "article.html", overridesThemePage: false,
    hideCoverImageInBody: true, publishAt: "2026-12-01T12:00:00.000Z", featuredMediaId: "media-7",
  });
  assert.deepEqual(body, before);
});
