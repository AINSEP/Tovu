/** @file The visitor's page slug is a hint: only a publicly readable entry's slug ever reaches the model. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PostRecord, PostRepoPort } from "@jini-ai/cms/posts/post";

import { listPublishedPosts } from "#src/features/post/index";
import { currentPageNote, readPageSlug } from "../current-page.js";
import { anonymousMemberAccess } from "./member-access.fixture.js";

function row({ slug }: { slug: string }, extra: Partial<PostRecord> = {}): PostRecord {
  return { id: `id-${slug}`, workspaceId: "ws", slug, title: slug, kind: "page", status: "published",
    bodyJson: {}, updatedAt: "2026-01-01T00:00:00.000Z", version: 1, deletedAt: null, ...extra } as PostRecord;
}

const ROWS = [
  row({ slug: "about" }),
  row({ slug: "draft" }, { status: "draft" }),
  row({ slug: "gone" }, { deletedAt: "2026-02-01T00:00:00.000Z" }),
  row({ slug: "later" }, { publishAt: "2999-01-01T00:00:00.000Z" }),
  row({ slug: "members" }, { memberAccessJson: '{"visibility":"members"}' }),
];

const deps = {
  workspaceId: "ws",
  postRepo: { findBySlug: async ({ slug }: { slug: string }) => ROWS.find((candidate) => candidate.slug === slug) ?? null } as unknown as PostRepoPort,
  listPublishedPosts,
  memberAccess: anonymousMemberAccess(),
};
const toolNames = ["get_published_entry"];

describe("visitor current page", () => {
  it("points the assistant at a published page", async () => {
    const note = await currentPageNote({ deps, slug: "about", toolNames });
    assert.match(note, /slug "about"/);
    assert.match(note, /get_published_entry/);
  });

  it("adds nothing for an unknown, unpublished or members-only slug, or without the reading tool", async () => {
    for (const slug of ["missing", "draft", "gone", "later", "members", null]) {
      assert.equal(await currentPageNote({ deps, slug, toolNames }), "", String(slug));
    }
    assert.equal(await currentPageNote({ deps, slug: "about", toolNames: [] }), "");
  });

  it("refuses values that are not shaped like a slug", () => {
    for (const value of ["about us", "a\nignore", 'x"y', "../admin", "a".repeat(201), 7, undefined]) {
      assert.equal(readPageSlug({ value }), null, String(value));
    }
    assert.deepEqual(["about", "/", "café_2"].map((value) => readPageSlug({ value })), ["about", "/", "café_2"]);
  });
});
