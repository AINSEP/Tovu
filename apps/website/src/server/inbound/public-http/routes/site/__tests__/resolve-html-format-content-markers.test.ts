import assert from "node:assert/strict";
import test from "node:test";

import { trashAwareEntryRepo } from "#src/features/entries/__tests__/support/trash-aware-entry-repo";
import { InMemoryPostRepo } from "#src/features/post/index";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryTransformDefinitionRepo } from "#src/features/media/index";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import { MAX_CONTENT_EMBED_DEPTH, MAX_CONTENT_EMBED_FETCHES, resolveHtmlFormatContentMarkers } from "@jini-ai/cms/widgets/content-markers";
import { contentMarkerPorts } from "../pages/render-context/content-marker-ports.js";
import type { ContentMarkerResolutionDeps } from "../pages/render-context/deps.js";

/**
 * @file Guard 3 of the unified-content-marker design (`ADS-memory/reports/design/
 * 2026-08-11-unified-content-marker-and-templates.md`) — {@link resolveHtmlFormatContentMarkers}
 * must TERMINATE when a chain of `"html"`-format `content` embeds resolves back into itself, whether
 * directly (A embeds A) or through an intermediate (A embeds B embeds A).
 *
 * `MAX_HTML_EMBEDS_PER_PAGE` is a per-page COUNT and does not by itself bound a cycle — a page can
 * legally contain the SAME single marker that, once resolved, contains another one referencing back.
 * These tests exist because a per-page count alone would not have caught that: every scenario below
 * is exactly one marker per body, well under any per-page cap, yet would recurse forever without the
 * depth/budget guard this file certifies.
 *
 * Termination is proven with a real wall-clock timeout (`withTimeout`), not merely "the assertions
 * after the `await` ran" — a promise that never resolves would otherwise hang this test file (and,
 * per this session's own standing warning about `static-render.test.ts`, potentially the whole run)
 * rather than fail cleanly. `findById` call counting is the second, independent proof: it shows the
 * guard bounds actual DB work, not merely that the function eventually stops for some other reason.
 */

const WORKSPACE_ID = "ws-content-recursion";

function postRecord(overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "a",
    workspaceId: WORKSPACE_ID,
    title: "Entity",
    slug: "entity",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "html",
    bodyHtml: "",
    status: "published",
    kind: "page",
    updatedAt: "2026-08-11T00:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

/** Wraps `InMemoryPostRepo.findById` to count real lookups — the guard-3 budget's own claim ("bounds
 * total DB work") is only proven by watching the call count, not by watching wall-clock time alone. */
function countingPostRepo(rows: PostRecord[]): { repo: InMemoryPostRepo; callCount: () => number } {
  const repo = new InMemoryPostRepo({}, { initialRows: rows });
  let calls = 0;
  const originalFindById = repo.findById.bind(repo);
  repo.findById = async (required) => {
    calls += 1;
    return originalFindById(required);
  };
  return { repo, callCount: () => calls };
}

function deps(postRepo: InMemoryPostRepo): ContentMarkerResolutionDeps {
  return {
    workspaceId: WORKSPACE_ID,
    postRepo,
    entryRepo: trashAwareEntryRepo(),
    mediaRepo: new InMemoryVersionedMediaRepo({}),
    mediaContentTypeStore: new InMemoryMediaContentTypeStore(),
    transformDefinitionRepo: new InMemoryTransformDefinitionRepo({}, { initialRows: [] }),
  };
}

/** Proves TERMINATION with a real deadline — a promise that never settles fails this immediately
 * instead of hanging the test run, per this session's own standing warning about a prior hang. */
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not terminate within ${ms}ms — guard 3 regression`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

test("GUARD 3: a self-referencing body (A embeds A) terminates", async () => {
  const { repo, callCount } = countingPostRepo([
    postRecord({ id: "a", bodyHtml: `<div data-embed-config='{"type":"content","id":"a"}'></div>` }),
  ]);

  const startHtml = `<main data-embed-config='{"type":"content","id":"a"}'></main>`;
  const result = await withTimeout(
    resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: startHtml, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } }),
    5000,
    "self-referencing resolution"
  );

  assert.equal(typeof result, "string");
  assert.ok(callCount() <= MAX_CONTENT_EMBED_DEPTH + 1, `expected bounded fetch count, got ${callCount()}`);
});

test("GUARD 3: a mutually-referencing chain (A embeds B, B embeds A) terminates", async () => {
  const { repo, callCount } = countingPostRepo([
    postRecord({ id: "a", bodyHtml: `<div data-embed-config='{"type":"content","id":"b"}'></div>` }),
    postRecord({ id: "b", bodyHtml: `<div data-embed-config='{"type":"content","id":"a"}'></div>` }),
  ]);

  const startHtml = `<main data-embed-config='{"type":"content","id":"a"}'></main>`;
  const result = await withTimeout(
    resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: startHtml, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } }),
    5000,
    "mutually-referencing resolution"
  );

  assert.equal(typeof result, "string");
  assert.ok(callCount() <= MAX_CONTENT_EMBED_DEPTH + 1, `expected bounded fetch count, got ${callCount()}`);
  assert.equal(callCount(), MAX_CONTENT_EMBED_DEPTH + 1);
  assert.equal(result,
    "<main>" + "<div>".repeat(MAX_CONTENT_EMBED_DEPTH) +
    '<div class="widget widget-placeholder" aria-hidden="true"></div>' +
    "</div>".repeat(MAX_CONTENT_EMBED_DEPTH) + "</main>");
});

test("GUARD 3: depth alone bounds a self-reference to a FIXED fetch count, never growing with more recursion", () => {
  // A precise version of the termination proof above: for a SINGLE self-referencing marker at every
  // level (no branching), the depth cap alone determines the fetch count — this pins the exact number
  // rather than only an upper bound, so a regression that silently widened the cap would be caught
  // even if it were still finite (and therefore invisible to the timeout-based tests alone).
  //
  // The count is MAX_CONTENT_EMBED_DEPTH + 1, not MAX_CONTENT_EMBED_DEPTH: one recursive fetch per
  // depth level (0 through MAX_CONTENT_EMBED_DEPTH - 1) PLUS one more when the deepest level's still-
  // unresolved marker reaches that level's own `resolveHtmlPageEmbeds` call (every successful splice
  // step also resolves the OTHER marker types in its nested html, and the cut-off marker is still
  // sitting right there) — `resolveContentTypeEmbeds` (`resolver-service.ts`) re-fetches it once more
  // to learn it is still `"html"`-format and degrade it, logging the "reached the registry resolver
  // instead of the recursive pre-splice pass" warning. That extra fetch is a fixed, one-time cost at
  // the boundary, not a further per-level multiplier — it does not change with depth or fan-out.
  return (async () => {
    const { repo, callCount } = countingPostRepo([
      postRecord({ id: "a", bodyHtml: `<div data-embed-config='{"type":"content","id":"a"}'></div>` }),
    ]);
    await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: `<main data-embed-config='{"type":"content","id":"a"}'></main>`, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } });
    assert.equal(callCount(), MAX_CONTENT_EMBED_DEPTH + 1, `expected a fixed fetch count, got ${callCount()}`);
  })();
});

test("GUARD 3 (resource bound): a WIDE branching structure exceeding the fetch budget is capped, not exponential", async () => {
  // The scenario depth-limiting alone does NOT bound: many DISTINCT ids at one level, each also
  // branching. Without the shared budget, a full-depth traversal of an N-way branch could fetch up to
  // N^depth entities. Every row here is a leaf (bodyFormat "html", empty body) so nothing recurses
  // past this one level — the budget must still cap the FIRST level's fan-out at
  // MAX_CONTENT_EMBED_FETCHES, proving the cap is a real ceiling and not merely "happened to be small
  // enough this time".
  const branchCount = MAX_CONTENT_EMBED_FETCHES + 25;
  const rows: PostRecord[] = [];
  let startHtml = "";
  for (let i = 0; i < branchCount; i += 1) {
    const id = `leaf-${i}`;
    rows.push(postRecord({ id, bodyHtml: "<p>leaf</p>" }));
    startHtml += `<div data-embed-config='{"type":"content","id":"${id}"}'></div>`;
  }
  const { repo, callCount } = countingPostRepo(rows);

  const result = await withTimeout(
    resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: startHtml, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } }),
    5000,
    "wide-branch resolution"
  );

  assert.equal(callCount(), MAX_CONTENT_EMBED_FETCHES, "the shared budget must cap total fetches, not the branch count");
  assert.equal((result.match(/<p>leaf<\/p>/g) ?? []).length, MAX_CONTENT_EMBED_FETCHES);
  for (let i = MAX_CONTENT_EMBED_FETCHES; i < branchCount; i++) {
    assert.ok(result.includes(`data-embed-config='{"type":"content","id":"leaf-${i}"}'`));
  }
});

test("a non-recursive, non-cyclic html-format reference resolves normally and splices real content in", async () => {
  const { repo } = countingPostRepo([postRecord({ id: "a", bodyHtml: "<p>Real spliced content</p>" })]);

  const result = await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: `<main data-embed-config='{"type":"content","id":"a"}'></main>`, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } });

  assert.ok(result.includes("Real spliced content"), "a genuinely resolvable html-format reference must still work");
  assert.ok(!result.includes("data-embed-config"), "the resolved marker must be inert to a later re-scan (withInnerContentFinal)");
});

test("a doc-format reference is left untouched for the registry resolver, not consumed by this recursive pass", () => {
  return (async () => {
    const { repo, callCount } = countingPostRepo([
      postRecord({ id: "doc-1", bodyFormat: "doc", bodyHtml: null }),
    ]);

    const startHtml = `<main data-embed-config='{"type":"content","id":"doc-1"}'></main>`;
    const result = await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: startHtml, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } });

    assert.equal(result, startHtml, "a doc-format target must be left exactly as authored by this pass");
    assert.equal(callCount(), 1, "one fetch to LEARN it is doc-format, then it is left alone — no further recursion");
  })();
});

// S3 (2026-09-23 widget-attrs plan) — the html-format pre-pass previously collected `m.id` only, so a
// slug-only reference to an html-format page fell through to the registry resolver, which bails for
// html-format entities (`resolveContentTypeEmbeds`'s own doc), rendering the REQ-28 placeholder
// instead of the real spliced content. This pins the fix at the seam that was missing the slug key.
test("a slug-only reference to an html-format page is spliced by this recursive pass, the same as an id-based one", async () => {
  const { repo } = countingPostRepo([postRecord({ id: "a", slug: "our-story", bodyHtml: "<p>Real spliced content</p>" })]);

  const result = await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: `<main data-embed-config='{"type":"content","slug":"our-story"}'></main>`, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } });

  assert.ok(result.includes("Real spliced content"), "a slug-addressed html-format reference must resolve exactly like an id-addressed one");
  assert.ok(!result.includes("data-embed-config"), "the resolved marker must be inert to a later re-scan (withInnerContentFinal)");
});

test("a mixed body -- one resolvable content marker, one referencing an id that doesn't exist at all, and one non-content marker type -- only splices the resolvable one", async () => {
  // Exercises three branches the single-marker tests above never reach together:
  //   - `!entity` (the `missing-id` marker's `findPublishedPostById` call returns null outright,
  //     not merely a non-html-format hit like the doc-format test above)
  //   - `marker.type !== "content"` in the final `substituteMarkers` pass (the "menu" marker)
  //   - both arms of that pass's `replacement === undefined ? undefined : ...` ternary in ONE
  //     call: "a" gets a real replacement, "missing-id" and the menu marker do not.
  const { repo } = countingPostRepo([postRecord({ id: "a", bodyHtml: "<p>Real spliced content</p>" })]);

  const startHtml = [
    `<div data-embed-config='{"type":"content","id":"a"}'></div>`,
    `<div data-embed-config='{"type":"content","id":"missing-id"}'></div>`,
    `<div data-embed-config='{"type":"menu","id":"some-menu"}'></div>`,
  ].join("");

  const result = await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: startHtml, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } });

  assert.ok(result.includes("Real spliced content"), "the resolvable marker must still splice in");
  assert.ok(
    result.includes(`data-embed-config='{"type":"content","id":"missing-id"}'`),
    "a reference to an id that doesn't exist at all must be left exactly as authored, for the registry resolver's own REQ-28 placeholder"
  );
  assert.ok(
    result.includes(`data-embed-config='{"type":"menu","id":"some-menu"}'`),
    "a non-content marker type must be left completely untouched by this content-only pass"
  );
});

// Review of S3 (2026-09-23): the doc-format sibling override (`pendingContentOverride`) matches a
// slug-only ref by the previewed row's slug, but this html-format pass's `pendingHtmlOverride`
// matched by id only — so the template preview of an html-format page showed the SAVED body for a
// slug-only marker naming that same page, while a doc-format page showed the pending edit.
test("pendingHtmlOverride matches a slug-only ref by the previewed row's slug, the same way pendingContentOverride does", async () => {
  const { repo } = countingPostRepo([postRecord({ id: "a", slug: "our-story", bodyHtml: "<p>Saved body</p>" })]);

  const result = await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: `<main data-embed-config='{"type":"content","slug":"our-story"}'></main>`, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } }, { pendingHtmlOverride: { id: "a", slug: "our-story", bodyHtml: "<p>Pending unsaved body</p>" } });

  assert.ok(result.includes("Pending unsaved body"), "the operator's pending body must win for a slug-only ref naming the previewed row");
  assert.ok(!result.includes("Saved body"));
});

test("pendingHtmlOverride never matches by slug a marker that carries an id — id stays authoritative", async () => {
  const { repo } = countingPostRepo([
    postRecord({ id: "a", slug: "our-story", bodyHtml: "<p>Row A</p>" }),
    postRecord({ id: "b", slug: "other", bodyHtml: "<p>Row B</p>" }),
  ]);

  const result = await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: `<main data-embed-config='{"type":"content","id":"b","slug":"our-story"}'></main>`, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } }, { pendingHtmlOverride: { id: "a", slug: "our-story", bodyHtml: "<p>Pending A</p>" } });

  assert.equal(result, "<main><p>Row B</p></main>");
});

test("GUARD 2 (slug twin): a slug naming a DRAFT html-format page is not spliced by this pass", async () => {
  const { repo } = countingPostRepo([postRecord({ id: "d", slug: "draft-page", status: "draft", bodyHtml: "<p>Draft secret</p>" })]);

  const result = await resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: `<main data-embed-config='{"type":"content","slug":"draft-page"}'></main>`, depth: 0, budget: { remaining: MAX_CONTENT_EMBED_FETCHES } });

  assert.ok(!result.includes("Draft secret"));
});


test("GUARD 3: nested branches share the recursive splice budget", async () => {
  const width = 40;
  const rows: PostRecord[] = [];
  let startHtml = "";
  for (let branch = 0; branch < 2; branch++) {
    let bodyHtml = "";
    for (let leaf = 0; leaf < width; leaf++) {
      const id = `branch-${branch}-leaf-${leaf}`;
      rows.push(postRecord({ id, bodyHtml: `<p>${id}</p>` }));
      bodyHtml += `<div data-embed-config='{"type":"content","id":"${id}"}'></div>`;
    }
    rows.push(postRecord({ id: `branch-${branch}`, bodyHtml }));
    startHtml += `<section data-embed-config='{"type":"content","id":"branch-${branch}"}'></section>`;
  }
  const { repo, callCount } = countingPostRepo(rows);
  const budget = { remaining: MAX_CONTENT_EMBED_FETCHES };
  const result = await withTimeout(resolveHtmlFormatContentMarkers({ ports: contentMarkerPorts({ deps: deps(repo) }), html: startHtml, depth: 0, budget }), 5000, "nested branches");
  assert.equal(budget.remaining, 0);
  // Two parent fetches use the same allowance as their children. The registry then fetches
  // the remaining html-format leaves once to render placeholders, without recursing into them.
  assert.equal((result.match(/<p>branch-\d-leaf-\d+<\/p>/g) ?? []).length, MAX_CONTENT_EMBED_FETCHES - 2);
  assert.equal((result.match(/widget-placeholder/g) ?? []).length, 2 * width - (MAX_CONTENT_EMBED_FETCHES - 2));
  assert.equal(callCount(), 2 + 2 * width);
});

test("content-marker reads preserve authored HTML and inline scripts by either id or slug", async () => {
  const html = '<section>Authored content</section><script>window.carouselReady = true;</script>';
  const repo = new InMemoryPostRepo({}, { initialRows: [postRecord({ id: "html-id", slug: "html-slug", bodyHtml: html })] });
  const ports = contentMarkerPorts({ deps: deps(repo) });
  assert.equal(await ports.readPublishedHtml({ ref: { by: "id", id: "html-id" } }), html);
  assert.equal(await ports.readPublishedHtml({ ref: { by: "slug", slug: "html-slug" } }), html);
});

test("content-marker reads cannot splice drafts, another workspace's HTML, doc bodies or missing records", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [
    postRecord({ id: "draft-id", slug: "draft-slug", status: "draft", bodyHtml: "<p>Private draft</p>" }),
    postRecord({ id: "foreign-id", slug: "foreign-slug", workspaceId: "another-workspace", bodyHtml: "<p>Private workspace</p>" }),
    postRecord({ id: "doc-id", slug: "doc-slug", bodyFormat: "doc", bodyHtml: "<p>Stale HTML</p>" }),
  ] });
  const ports = contentMarkerPorts({ deps: deps(repo) });
  for (const [id, slug] of [["draft-id", "draft-slug"], ["foreign-id", "foreign-slug"], ["doc-id", "doc-slug"], ["missing-id", "missing-slug"]]) {
    assert.equal(await ports.readPublishedHtml({ ref: { by: "id", id } }), undefined, id);
    assert.equal(await ports.readPublishedHtml({ ref: { by: "slug", slug } }), undefined, slug);
  }
});
