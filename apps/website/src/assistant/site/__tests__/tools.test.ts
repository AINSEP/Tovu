import { MAX_POST_SEARCH_LIMIT } from "@jini-ai/cms/posts/search";
import { anonymousMemberAccess } from "./member-access.fixture.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createSiteAssistantTools, SITE_ASSISTANT_TOOL_SCHEMAS, type SiteAssistantToolDeps } from "../tools.js";
import { readAnonymousPublishedPosts } from "../public-content.js";
import { listPublishedPosts } from "#src/features/post/index";

/**
 * The property under test is a security one: this surface is reachable by anonymous internet
 * traffic, so no tool may return anything that is not `status: "published"` and non-trashed.
 *
 * PostRepoPort.list has no status parameter and returns drafts/trashed rows as well as published
 * rows. The fake therefore follows that contract; every test proves the tool's own filtering.
 */

interface FakeRow {
  id: string;
  workspaceId: string;
  title: string;
  slug: string;
  bodyJson: unknown;
  bodyFormat?: "doc" | "html";
  bodyHtml?: string | null;
  memberAccessJson?: string | null;
  status: "draft" | "published";
  kind: "post" | "page";
  updatedAt: string;
  version: number;
  deletedAt?: string | null;
}

function row(partial: Partial<FakeRow> & { slug: string; status: FakeRow["status"] }): FakeRow {
  return {
    id: `id-${partial.slug}`,
    workspaceId: "ws",
    title: partial.slug,
    bodyJson: {},
    kind: "post",
    updatedAt: "2026-01-01",
    version: 1,
    deletedAt: null,
    ...partial,
  };
}

const ROWS: FakeRow[] = [
  row({ slug: "public-post", status: "published", title: "Public Post" }),
  row({ slug: "secret-draft", status: "draft", title: "Secret Draft" }),
  row({ slug: "taken-down", status: "published", title: "Taken Down", deletedAt: "2026-02-01" }),
  row({ slug: "public-page", status: "published", title: "Public Page", kind: "page" }),
];

// Generated ids and renamed taxonomies prevent a name/id shortcut from passing as category lookup.
const TAXONOMY = {
  taxonomies: { list: async () => [
    { id: "tx-topics", name: "Topics", hierarchical: true, status: "active", updatedAt: "2026-01-01", version: 1 },
    { id: "tx-tags", name: "Labels", hierarchical: false, status: "active", updatedAt: "2026-01-01", version: 1 },
    { id: "tx-trash", name: "Removed", hierarchical: true, status: "trash", updatedAt: "2026-01-01", version: 1 },
  ] },
  terms: { listByTaxonomy: async ({ taxonomyId }: { taxonomyId: string }) => [
    { taxonomyId: "tx-topics", name: "Travel", status: "active" },
    { taxonomyId: "tx-topics", name: "News", status: "active" },
    { taxonomyId: "tx-topics", name: "News", status: "active" },
    { taxonomyId: "tx-topics", name: "Removed category", status: "trash" },
    { taxonomyId: "tx-tags", name: "Tag only", status: "active" },
    { taxonomyId: "tx-trash", name: "Trashed taxonomy category", status: "active" },
  ].filter(term => term.taxonomyId === taxonomyId).map((term, index) => ({
    ...term, id: `term-${index}`, parentId: null, updatedAt: "2026-01-01", version: 1,
  })) },
};

/**
 * Shared deps base for every `createSiteAssistantTools` call below — `SiteAssistantToolDeps` now
 * injects `listPublishedPosts` (see `tools.ts`'s own doc for why), so every call site needs it. Uses
 * the REAL `features/post` export directly rather than a fake: test files are exempt from
 * `check:architecture`'s module-cycle graph (the reason this field is injected in production code at
 * all), and this file's whole point is proving the real predicate's behavior through this surface, so
 * substituting a fake here would test nothing.
 */
function makeDeps(
  overrides: Partial<SiteAssistantToolDeps> & Pick<SiteAssistantToolDeps, "postRepo">,
): SiteAssistantToolDeps {
  return { workspaceId: "ws", listPublishedPosts, memberAccess: anonymousMemberAccess(), ...overrides };
}

/** `PostRepoPort.list()`'s real contract: every row in the workspace, unfiltered by status or
 *  trash state — see `tools.ts`'s file header for why this is the only shape worth faking. */
function fakePort(rows: FakeRow[] = ROWS) {
  const calls: unknown[] = [];
  return {
    calls,
    port: {
      list: async (params: { workspaceId: string }) => {
        calls.push(params);
        return rows as never;
      },
    },
  };
}

describe("site assistant tools", () => {
  describe("published-only enforcement", () => {
    it("scopes the list call to the configured workspace", async () => {
      const { calls, port } = fakePort();
      const tools = createSiteAssistantTools(makeDeps({ postRepo: port as never }));
      await tools.list_categories({});
      await tools.search_published_entries({});
      await tools.get_published_entry({ slug: "public-post" });
      assert.deepEqual(calls, [{ workspaceId: "ws" }, { workspaceId: "ws" }]);
    });

    it("never surfaces a draft from search", async () => {
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never }));
      const slugs = (await tools.search_published_entries({})).entries.map((e) => e.slug);
      assert.deepEqual(slugs.sort(), ["public-page", "public-post"]);
    });

    it("never surfaces a trashed post from search, even though its status still reads published", async () => {
      // `PostRepoPort.softDelete` only stamps `deletedAt` — it deliberately does not touch `status`
      // (see `post.ts`). A tool that checked `status` alone would leak this row.
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never }));
      const slugs = (await tools.search_published_entries({})).entries.map((e) => e.slug);
      assert.ok(!slugs.includes("taken-down"), "a trashed row must never resolve");
    });

    it("refuses to fetch a draft by slug even when the slug is guessed correctly", async () => {
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never }));
      const result = await tools.get_published_entry({ slug: "secret-draft" });
      assert.ok("error" in result, "a draft must never resolve");
    });

    it("gives a trashed post the same response as a nonexistent one", async () => {
      // Distinguishing them would confirm that hidden content exists to anyone who can guess a slug.
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never }));
      const takenDown = await tools.get_published_entry({ slug: "taken-down" });
      const neverExisted = await tools.get_published_entry({ slug: "no-such-slug-at-all" });
      assert.ok("error" in takenDown && "error" in neverExisted);
      assert.equal(
        (takenDown as { error: string }).error.replace("taken-down", "X"),
        (neverExisted as { error: string }).error.replace("no-such-slug-at-all", "X"),
      );
    });
  });

  describe("output shape", () => {
    it("search_published_entries says showing 20 of 101 and never counts hidden entries", async () => {
      const visible = Array.from({ length: 101 }, (_, index) => row({ slug: `match-${index}`, status: "published" }));
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort([
        ...visible,
        row({ slug: "match-draft", status: "draft" }),
        row({ slug: "match-trash", status: "published", deletedAt: "2026-02-01" }),
        row({ slug: "match-members", status: "published", memberAccessJson: '{"visibility":"members"}' }),
        row({ slug: "unrelated", status: "published" }),
      ]).port as never }));
      const result = await tools.search_published_entries({ query: "match-" });
      assert.deepEqual(result.entries.map(entry => entry.slug), visible.slice(0, 20).map(entry => entry.slug));
      assert.equal(result.truncated, true);
      assert.equal(result.more, "Showing 20 of 101 matching published entries. Narrow the search to see a different set.");
      const complete = await tools.search_published_entries({ query: "unrelated" });
      assert.equal(complete.truncated, false);
      assert.equal("more" in complete, false);
    });

    it("finds public body text beyond a full page of unavailable hits", async () => {
      const port = fakePort([row({ slug: "news", status: "published", bodyFormat: "html", bodyHtml: "<p>Summer fair</p>" })]).port;
      const tools = createSiteAssistantTools(makeDeps({
        postRepo: port as never,
        searchPublishedText: async () => Array.from({ length: MAX_POST_SEARCH_LIMIT }, (_, index) => `unavailable-${index}`),
      }));
      const result = await tools.search_published_entries({ query: "summer fair" });
      assert.deepEqual(result.entries.map(entry => entry.slug), ["news"]);
      assert.equal(result.truncated, false);
    });

    it("keeps only live anonymous index hits", async () => {
      const port = fakePort([
        ...ROWS,
        row({ slug: "members-only", status: "published", memberAccessJson: '{"visibility":"members"}' }),
      ]).port;
      const tools = createSiteAssistantTools(makeDeps({
        postRepo: port as never,
        searchPublishedText: async () => ["id-taken-down", "id-members-only", "id-secret-draft", "id-public-page"],
      }));

      const result = await tools.search_published_entries({ query: "body-only phrase" });
      assert.deepEqual(result.entries.map(entry => entry.slug), ["public-page"]);
      assert.equal(result.truncated, false);
    });

    it("never leaks internal identifiers into anything the model sees", async () => {
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never }));
      const [first] = (await tools.search_published_entries({ query: "public post" })).entries;
      assert.deepEqual(Object.keys(first).sort(), ["slug", "title", "type", "updatedAt"]);
      const detail = await tools.get_published_entry({ slug: "public-post" });
      assert.deepEqual(Object.keys(detail).sort(), ["slug", "text", "title", "type", "updatedAt"]);
    });

    it("matches titles and slugs case-insensitively and excludes nonmatches", async () => {
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort([
        ...ROWS,
        row({ slug: "opaque-slug", title: "Unique Heading", status: "published" }),
        row({ slug: "unique-address", title: "Different Title", status: "published" }),
      ]).port as never }));
      assert.deepEqual((await tools.search_published_entries({ query: "PAGE" })).entries.map((e) => e.slug), ["public-page"], "title matching is case insensitive");
      assert.deepEqual((await tools.search_published_entries({ query: "UNIQUE HEADING" })).entries.map((e) => e.slug), ["opaque-slug"], "the title match is preserved in the envelope");
      assert.deepEqual((await tools.search_published_entries({ query: "UNIQUE-ADDRESS" })).entries.map((e) => e.slug), ["unique-address"], "slug matching is case insensitive");
      assert.deepEqual(await tools.search_published_entries({ query: "no matching content" }), { entries: [], truncated: false }, "no matches return a complete empty envelope");
    });

    it("returns plain text from a Tiptap body, not the document tree", async () => {
      const port = fakePort([
        row({
          slug: "doc",
          status: "published",
          bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hello world" }] }] },
        }),
      ]).port;
      const tools = createSiteAssistantTools(makeDeps({ postRepo: port as never }));
      const result = await tools.get_published_entry({ slug: "doc" });
      assert.equal((result as { text: string }).text, "hello world");
    });

    it("returns the visible text of an html-format Page, whose bodyJson is an empty placeholder", async () => {
      // Every live Page is html-format. Reading only bodyJson returned "" for each one, and the
      // visitor model kept reading Page after Page until the tool-turn cap ended with no answer.
      const port = fakePort([row({ slug: "about", status: "published", kind: "page", bodyJson: {}, bodyFormat: "html",
        bodyHtml: "<style>.x{color:red}</style><h1>What Is Tovu?</h1><p>Tovu is a content platform you <em>own</em>.</p><script>alert(1)</script>" })]).port;
      const tools = createSiteAssistantTools(makeDeps({ postRepo: port as never }));
      const result = await tools.get_published_entry({ slug: "about" });
      assert.equal((result as { text: string }).text, "What Is Tovu? Tovu is a content platform you own.");
    });

    it("degrades to empty text on a malformed body rather than throwing", async () => {
      // bodyJson is typed `JsonObject` but rows written by older schema versions are real. A bad
      // body must cost the answer some detail, never fail the visitor's request.
      const port = fakePort([row({ slug: "bad", status: "published", bodyJson: "not-a-doc" })]).port;
      const tools = createSiteAssistantTools(makeDeps({ postRepo: port as never }));
      const result = await tools.get_published_entry({ slug: "bad" });
      assert.equal((result as { text: string }).text, "");
    });

    it("lists live taxonomy category names, excluding tags, trash and duplicate names", async () => {
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never, taxonomy: TAXONOMY }));
      assert.deepEqual(await tools.list_categories({}), ["News", "Travel"]);
    });

    it("returns no categories when only posts/pages exist, or when the site has tags only", async () => {
      for (const taxonomy of [undefined, { ...TAXONOMY, taxonomies: { list: async () => [] } },
        { ...TAXONOMY, taxonomies: { list: async () => (await TAXONOMY.taxonomies.list()).filter(tax => !tax.hierarchical) } },
        { ...TAXONOMY, terms: { listByTaxonomy: async () => [] } }]) {
        const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never, taxonomy }));
        assert.deepEqual(await tools.list_categories({}), []);
      }
      const schema = SITE_ASSISTANT_TOOL_SCHEMAS.find(schema => schema.name === "list_categories");
      assert.match(schema!.description, /taxonomy categor/);
      assert.doesNotMatch(schema!.description, /List the content types/);
    });
  });

  describe("input handling", () => {
    it("treats a missing or non-string slug as a validation error, not a lookup", async () => {
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort().port as never }));
      for (const input of [{}, { slug: 42 }, { slug: "   " }]) {
        const result = await tools.get_published_entry(input as never);
        assert.ok("error" in result, `input ${JSON.stringify(input)} must not resolve an entry`);
      }
    });

    it("caps search_published_entries at maxResults", async () => {
      const many = Array.from({ length: 5 }, (_, i) => row({ slug: `p${i}`, status: "published" }));
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort(many).port as never, maxResults: 2 }));
      const results = await tools.search_published_entries({});
      assert.equal(results.entries.length, 2, "search respects maxResults");
      assert.deepEqual(results.entries.map((e) => e.slug), ["p0", "p1"], "search preserves the first matching entries");
      assert.equal(results.truncated, true, "matches above the cap report truncation");
      const tailMatches = createSiteAssistantTools(makeDeps({ postRepo: fakePort([
        ...many,
        row({ slug: "title-one", title: "Tail Match", status: "published" }),
        row({ slug: "tail-match-two", title: "Unrelated", status: "published" }),
        row({ slug: "title-three", title: "Tail Match", status: "published" }),
      ]).port as never, maxResults: 2 }));
      const atCap = await tailMatches.search_published_entries({ query: "tail match" });
      assert.deepEqual(atCap.entries.map((e) => e.slug), ["title-one", "title-three"], "filtering happens before the result cap");
      assert.equal(atCap.truncated, false, "exactly maxResults matches after filtering are complete");
      assert.deepEqual((await tailMatches.search_published_entries({ query: "tail-match" })).entries.map((e) => e.slug), ["tail-match-two"], "slug matches survive filtering");
      assert.deepEqual(await tailMatches.search_published_entries({ query: "absent" }), { entries: [], truncated: false }, "an absent query match returns a complete empty envelope");
    });

    it("does not cap list_categories or get_published_entry, only the search list", async () => {
      // Search limits must not hide categories or a directly addressed entry.
      const many = Array.from({ length: 5 }, (_, i) => row({ slug: `p${i}`, status: "published", kind: i === 4 ? "page" : "post" }));
      const tools = createSiteAssistantTools(makeDeps({ postRepo: fakePort(many).port as never, maxResults: 1, taxonomy: TAXONOMY }));
      assert.deepEqual(await tools.list_categories({}), ["News", "Travel"]);
      const result = await tools.get_published_entry({ slug: "p4" });
      assert.ok(!("error" in result), "a slug outside the search cap must still resolve directly");
    });
  });
});

it("quarantines malformed membership fields without silently dropping neighboring public posts", async () => {
  const { calls, port } = fakePort([
    row({ slug: "legacy-public", status: "published", memberAccessJson: null }),
    // A corrupt column value can cross the repository's static string type; zero is especially
    // important because the members parser alone would interpret a falsy raw value as public.
    row({ slug: "invalid-column", status: "published", memberAccessJson: 0 as unknown as string }),
    row({ slug: "decoded-null", status: "published", memberAccessJson: "null" }),
    row({ slug: "bad-json", status: "published", memberAccessJson: "{" }),
    row({ slug: "explicit-public", status: "published", memberAccessJson: '{"visibility":"public"}' }),
  ]);
  const posts = await readAnonymousPublishedPosts({ deps: makeDeps({ postRepo: port as never }) });
  assert.deepEqual(posts.map(post => post.slug).sort(), ["explicit-public", "legacy-public"]);
  assert.deepEqual(calls, [{ workspaceId: "ws" }]);
});

it("a failed workspace read is not reported to callers as an empty site", async () => {
  const deps = makeDeps({ postRepo: { list: async () => { throw new Error("published catalog unavailable"); } } as never });
  await assert.rejects(readAnonymousPublishedPosts({ deps }), { name: "Error", message: "published catalog unavailable" });
});

it("caps nested document text at 4000 characters including the separators", async () => {
  // The inserted space must count toward the model-facing text cap, not just the stored text.
  const prefix = "a".repeat(3997);
  const port = fakePort([row({ slug: "long-doc", status: "published", bodyJson: { content: [
    null, 17, { text: "" }, { text: prefix }, { content: [{ text: "XYZtail" }, { text: "omit me" }] },
  ] } })]).port;
  const tools = createSiteAssistantTools(makeDeps({ postRepo: port as never }));
  const result = await tools.get_published_entry({ slug: "long-doc" });
  assert.deepEqual(result, { slug: "long-doc", title: "long-doc", updatedAt: "2026-01-01", type: "post", text: prefix + " XY", truncated: true });
});

it("reports omitted text in an HTML entry but leaves an exactly full response unmarked", async () => {
  const text = "a".repeat(4000);
  const port = fakePort([
    row({ slug: "long-html", status: "published", kind: "page", bodyFormat: "html", bodyHtml: `<p>${text}tail</p>` }),
    row({ slug: "exact-html", status: "published", kind: "page", bodyFormat: "html", bodyHtml: `<p>${text}</p>` }),
  ]).port;
  const tools = createSiteAssistantTools(makeDeps({ postRepo: port as never }));
  const summary = { updatedAt: "2026-01-01", type: "page", text };
  assert.deepEqual(await tools.get_published_entry({ slug: "long-html" }), {
    ...summary, slug: "long-html", title: "long-html", truncated: true,
  });
  assert.deepEqual(await tools.get_published_entry({ slug: "exact-html" }), {
    ...summary, slug: "exact-html", title: "exact-html",
  });
});

it("does not read the document placeholder when an HTML entry has no HTML", async () => {
  const port = fakePort([row({ slug: "empty-html", status: "published", kind: "page", bodyFormat: "html",
    bodyHtml: null, bodyJson: { text: "stale placeholder" } })]).port;
  const tools = createSiteAssistantTools(makeDeps({ postRepo: port as never }));
  assert.deepEqual(await tools.get_published_entry({ slug: "empty-html" }), {
    slug: "empty-html", title: "empty-html", updatedAt: "2026-01-01", type: "page", text: "",
  });
});
