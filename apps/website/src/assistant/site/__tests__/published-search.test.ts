/**
 * @file The visitor search looks inside pages, and still only ever shows what an anonymous reader may see.
 *
 * The full-text index, publish rule and member policy are the real ones. Only the site search
 * provider, an external boundary, is stood in for.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PostRecord, PostRepoPort } from "@jini-ai/cms/posts/post";
import { InMemoryPostSearchIndex } from "@jini-ai/cms/posts/search-index.memory";

import { listPublishedPosts } from "#src/features/post/index";
import { openPostSearchScratch } from "#src/features/post/search-scratch-host";
import { createPublishedTextRanker, type VisitorSiteSearch } from "../published-search.js";
import { createSiteAssistantTools } from "../tools.js";
import { anonymousMemberAccess } from "./member-access.fixture.js";

function row({ slug, body }: { slug: string; body: string }, extra: Partial<PostRecord> = {}): PostRecord {
  return {
    id: `id-${slug}`,
    workspaceId: "ws",
    title: slug,
    slug,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: body }] }] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    deletedAt: null,
    ...extra,
  } as PostRecord;
}

const PHRASE = "quartz lantern";

const HIDDEN = [
  row({ slug: "a-draft", body: `secret draft ${PHRASE}` }, { status: "draft" }),
  row({ slug: "a-trashed", body: `secret trashed ${PHRASE}` }, { deletedAt: "2026-02-01T00:00:00.000Z" }),
  row({ slug: "a-scheduled", body: `secret scheduled ${PHRASE}` }, { publishAt: "2999-01-01T00:00:00.000Z" }),
  row({ slug: "a-members", body: `secret members ${PHRASE}` }, { memberAccessJson: '{"visibility":"members"}' }),
];

const OPENING = "Opening words that are far from the match. ".repeat(10);
const GUIDE = row({ slug: "lamp-guide", body: `${OPENING}The ${PHRASE} hangs by the door.` }, { kind: "page" });
const OTHER = row({ slug: "other", body: "Nothing relevant here." });

function repoOf({ rows }: { rows: readonly PostRecord[] }) {
  let lists = 0;
  const repo = {
    list: async () => { lists += 1; return [...rows]; },
    findById: async ({ id }: { id: string }) => rows.find((candidate) => candidate.id === id) ?? null,
  } as unknown as PostRepoPort;
  return { repo, lists: () => lists };
}

function toolsFor(
  { rows }: { rows: readonly PostRecord[] },
  { siteSearch, openScratch = openPostSearchScratch, reportError }: {
    siteSearch?: VisitorSiteSearch;
    openScratch?: typeof openPostSearchScratch;
    reportError?: (required: { error: unknown }) => void;
  } = {},
) {
  const { repo, lists } = repoOf({ rows });
  const postSearch = new InMemoryPostSearchIndex({ repo: repoOf({ rows }).repo, openScratch });
  const tools = createSiteAssistantTools({
    postRepo: repo,
    workspaceId: "ws",
    listPublishedPosts,
    memberAccess: anonymousMemberAccess(),
    rankByText: createPublishedTextRanker({ workspaceId: "ws", postSearch }, { siteSearch, reportError }),
  });
  return { tools, lists };
}

function siteSearchReturning({ ids }: { ids: readonly string[] | null }) {
  const asked: unknown[] = [];
  const siteSearch = {
    siteId: "site",
    workspaceId: "ws",
    ready: Promise.resolve(),
    service: {
      query: async (request: unknown, scope: unknown) => {
        asked.push([request, scope]);
        if (ids === null) return { status: "unavailable", reason: "not_configured" };
        return { status: "ok", providerId: "stub", page: { hits: ids.map((documentId) => ({
          key: { collection: "post", documentId }, snippet: "stale secret snippet",
        })) } };
      },
    },
  } as unknown as VisitorSiteSearch;
  return { siteSearch, asked };
}

describe("visitor page-text search", () => {
  it("finds a phrase that is only in the page text, with an excerpt, without loading the whole workspace", async () => {
    const { tools, lists } = toolsFor({ rows: [OTHER, GUIDE, ...HIDDEN] });
    const result = await tools.search_published_entries({ query: PHRASE });
    assert.deepEqual(result.entries.map((entry) => entry.slug), ["lamp-guide"]);
    assert.match(String(result.entries[0]?.excerpt), /^….*quartz lantern hangs by the door\.$/);
    assert.equal(lists(), 0);
  });

  it("never shows unpublished or members-only text, even when the ranking still names it", async () => {
    const rows = [GUIDE, ...HIDDEN];
    const { siteSearch } = siteSearchReturning({ ids: rows.map((candidate) => candidate.id).reverse() });
    const result = await toolsFor({ rows }, { siteSearch }).tools.search_published_entries({ query: PHRASE });
    assert.deepEqual(result.entries.map((entry) => entry.slug), ["lamp-guide"]);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  });

  it("keeps the site search service's order and asks it as an anonymous reader", async () => {
    const second = row({ slug: "second", body: `Another ${PHRASE}.` });
    const { siteSearch, asked } = siteSearchReturning({ ids: [second.id, GUIDE.id] });
    const result = await toolsFor({ rows: [GUIDE, second] }, { siteSearch }).tools.search_published_entries({ query: PHRASE });
    assert.deepEqual(result.entries.map((entry) => entry.slug), ["second", "lamp-guide"]);
    assert.deepEqual((asked[0] as unknown[])[1], { audiences: [] });
  });

  it("searches the published text itself when the service cannot answer", async () => {
    const { siteSearch } = siteSearchReturning({ ids: null });
    const result = await toolsFor({ rows: [OTHER, GUIDE] }, { siteSearch }).tools.search_published_entries({ query: PHRASE });
    assert.deepEqual(result.entries.map((entry) => entry.slug), ["lamp-guide"]);
  });

  it("finds a published entry by slug when the full-text index cannot open", async () => {
    const failure = new Error("Search index is unavailable");
    const errors: unknown[] = [];
    const { tools } = toolsFor({ rows: [GUIDE, OTHER] }, {
      openScratch: () => { throw failure; },
      reportError: ({ error }) => { errors.push(error); },
    });

    const result = await tools.search_published_entries({ query: "lamp-guide" });
    assert.deepEqual(result.entries.map(({ slug }) => slug), ["lamp-guide"], "the published slug remains searchable");
    assert.deepEqual(errors, [failure], "the index failure still reaches diagnostics");
  });

  it("still matches part of a slug when no page text matches, and nothing hidden", async () => {
    const { tools } = toolsFor({ rows: [GUIDE, ...HIDDEN] });
    const result = await tools.search_published_entries({ query: "amp-gu" });
    assert.deepEqual(result.entries.map((entry) => entry.slug), ["lamp-guide"]);
    assert.deepEqual((await tools.search_published_entries({ query: "secret" })).entries, []);
  });
});
