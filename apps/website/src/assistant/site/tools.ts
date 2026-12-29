/**
 * @file The public site assistant's entire tool surface (ADR-054).
 *
 * Reads of published content and live categories, plus published page actions. This file is the allowlist —
 * there is no registry lookup, no dynamic dispatch, and no path by which a tool not written here
 * becomes callable. That is deliberate: the visitor assistant runs for anonymous internet traffic,
 * and a surface you have to remember to restrict is one you will eventually forget to restrict.
 *
 * ## Published-only is a contract term, not a filter
 *
 * `PostStatus` is `"draft" | "published"`, and a row can independently carry a trash marker
 * (`PostRecord.deletedAt`). "Not a draft" is not the same as "public": a trashed row can still read
 * `status: "published"` (`PostRepoPort.softDelete` only stamps `deletedAt`; it does not touch
 * `status` — see that port's own doc). Every post/page read pins BOTH `status === "published"` AND
 * `!isTrashed(row)`.
 *
 * `PostRepoPort.list()` takes only
 * `{ workspaceId }` — it has no `status` parameter to push down into the query at all
 * (`PostRepoPort` keeps `findById`/`findBySlug`/`list` deliberately trash- and status-BLIND so
 * uniqueness checks and reverters elsewhere can see every row; see `post.ts`'s `PostRecord.deletedAt`
 * doc). That means the `status === "published" && !isTrashed(row)` predicate is not a second
 * belt-and-braces layer on top of a query-level one — it is the ONLY filter standing between
 * anonymous traffic and every draft/trashed row in the workspace. There is no query-level fallback
 * to lean on here.
 *
 * That predicate is not reimplemented in this file. `readAnonymousPublishedPosts()` calls
 * `deps.listPublishedPosts` — INJECTED (see `SiteAssistantToolDeps.listPublishedPosts`'s own doc),
 * not statically imported from `features/post` — but wired at the one production composition root
 * (`apps/website/src/server/runtime/composition/modules/site-assistant.ts`) to the real `features/post`'s own `listPublishedPosts`, the
 * SAME function `routes/site/pages.ts` calls to decide what a visitor's browser renders. "What is
 * publicly visible" has exactly one definition in this codebase; this file consumes it rather than
 * keeping a second copy that happens to agree today. A second copy is exactly how the assistant would
 * end up MORE permissive than the site it speaks for the first time someone adds a visibility
 * condition — scheduled publishing, per-post visibility, membership gating — to `listPublishedPosts`
 * alone: the site would start honoring it and a locally-reimplemented filter here would not, silently.
 * Membership is enforced separately by the members owner through readAnonymousPublishedPosts;
 * listPublishedPosts alone establishes live publish state, not anonymous authorization.
 * The injection exists ONLY to break a module cycle (`assistant/site/*` value-importing
 * `features/post` while `features/post/tool-registrations.ts` registers into `assistant` — see
 * `SiteAssistantToolDeps.listPublishedPosts`'s doc); it does not weaken this guarantee, because the
 * composition root still passes the real function, never a reimplementation. Note what this file
 * still deliberately does NOT do: call `deps.postRepo.list()` directly and filter (or trust a caller
 * to have filtered) — every post/page read goes through `readAnonymousPublishedPosts()`, which
 * delegates visibility to its shared owner. Category enumeration uses the site’s live taxonomy catalog,
 * because categories exist independently of whether any post/page has been published or tagged.
 */

import { MAX_POST_SEARCH_LIMIT } from "@jini-ai/cms/posts/search";
import type { PostRecord, PostRepoPort } from "@jini-ai/cms/posts/post";
import { listTaxonomiesWithTerms, type TaxonomyListPort, type TermListPort } from "@jini-ai/cms/taxonomy";
import { toSearchTerms } from "@jini-ai/cms/posts/search";
import { htmlToText } from "@jini-ai/platform/web";
import { readAnonymousPublishedAmong, readAnonymousPublishedPosts, type AnonymousPublishedPostDeps, type ListPublishedPosts } from "./public-content.js";
import type { RankPublishedPosts } from "./published-search.js";

/**
 * Structural signature matching `features/post/post.ts`'s real `listPublishedPosts` function.
 * Declared locally (rather than importing `typeof listPublishedPosts`) so this module's only tie to
 * `features/post` is the two `import type`s above (`PostRecord`/`PostRepoPort`, already erased at
 * runtime) — importing the FUNCTION as a value here is exactly the edge that would close the
 * `[assistant, features/post]` module cycle `check:architecture` flags (`assistant/site/*` both
 * value-importing `features/post` while `features/post/tool-registrations.ts` registers into
 * `assistant`). See `SiteAssistantToolDeps.listPublishedPosts`'s doc for how the real function still
 * reaches this file despite the type living here instead of being imported.
 */
// The structural port now lives with the shared anonymous read chokepoint in public-content.ts.

/** What a tool hands back to the model. Deliberately not `PostRecord` — that carries `workspaceId`,
 *  `version`, `ext`, and internal ids the model has no use for and that should not enter a prompt.
 *
 *  `updatedAt`, not `publishedAt`: `PostRecord` has no separate "when this was published" timestamp
 *  (only `status` and `updatedAt`). Calling this field `publishedAt` would tell the model something
 *  the database does not actually know — a post's `updatedAt` can move on any later edit, published
 *  or not, so this is honestly "last changed," not "went live." */
interface PublicEntrySummary {
  readonly slug: string;
  readonly title: string;
  readonly updatedAt: string;
  /** `PostRecord.kind` ("post" | "page"), a content type rather than a taxonomy category. */
  readonly type: string;
}

interface PublicSearchEntry extends PublicEntrySummary {
  /** A short piece of the page text around the match; only page-text search returns one. */
  readonly excerpt?: string;
}

interface PublicSearchResult {
  readonly entries: readonly PublicSearchEntry[];
  readonly truncated: boolean;
  readonly more?: string;
}

interface PublicEntryDetail extends PublicEntrySummary {
  /** Plain text, never the raw Tiptap JSON — the model gets prose, not a document tree. */
  readonly text: string;
  readonly truncated?: true;
}

export interface SiteAssistantToolDeps {
  readonly postRepo: PostRepoPort;
  readonly workspaceId: string;
  readonly memberAccess: AnonymousPublishedPostDeps["memberAccess"];
  /**
   * The real `features/post`'s own `listPublishedPosts` — injected rather than statically imported
   * (see this file's header for the security reasoning behind calling that exact function, and the
   * `ListPublishedPosts` type doc above for the module-cycle reason it is injected rather than
   * imported). Wired to the real implementation at the one production composition root,
   * `apps/website/src/server/runtime/composition/modules/site-assistant.ts`. Tests may pass the real `features/post` export directly (test
   * files are exempt from `check:architecture`'s module-cycle graph) or a fake with the same shape —
   * either way, this field is never reimplemented locally.
   */
  readonly listPublishedPosts: ListPublishedPosts;
  /** Workspace-scoped live taxonomy reads; omitted by standalone callers without taxonomy support.
   * Reuse Jini's read owner so category enumeration follows the site's taxonomy rather than post kinds. */
  readonly taxonomy?: { readonly taxonomies: TaxonomyListPort; readonly terms: TermListPort };
  /** Hard ceiling on rows returned by `search_published_entries`, applied after the published/trash
   *  filter and after the query-string match. A visitor cannot raise it. Not applied to
   *  `get_published_entry` (a single addressed lookup already returns at most one row, so a list
   *  ceiling has nothing to bound there) or `list_categories` (taxonomy enumeration is independent
   *  of the published-post search pool). */
  readonly maxResults?: number;
  /** Ordered, anonymous search hits. Null indicates that no index is available. */
  readonly rankByText?: RankPublishedPosts;
  readonly searchPublishedText?: (input: { query: string }) => Promise<readonly string[] | null>;

}

const DEFAULT_MAX_RESULTS = 20;
/** Per-entry character cap on extracted body text. A single very long post would otherwise dominate
 *  the context window and crowd out the visitor's actual question. */
const MAX_TEXT_CHARS = 4000;
const EXCERPT_CHARS = 200;
/** How much of the excerpt comes before the match, so it reads as part of a sentence. */
const EXCERPT_LEAD_CHARS = 60;

function toSummary(post: PostRecord): PublicEntrySummary {
  return { slug: post.slug, title: post.title, updatedAt: post.updatedAt, type: post.kind };
}

interface TextBudget { left: number; omitted: boolean }

/**
 * Depth-first text extraction from a Tiptap document. Deliberately tolerant: `PostRecord.bodyJson`
 * is typed as `JsonObject` but this runs against whatever is actually in the database, including
 * rows written by older schema versions or hand-edited — the type does not guarantee the shape.
 * Anything unrecognized contributes nothing rather than throwing — a malformed body must degrade to
 * a thinner answer, never to a failed request.
 */
/** True once an omission is known, or `node` is not a walkable object at all
 *  (`null`, a primitive). Split out purely to keep that function's complexity under the shop
 *  ceiling. */
function shouldSkipTextNode({ node, budget }: { node: unknown; budget: TextBudget }, _options = {}): boolean {
  return budget.omitted || node === null || typeof node !== "object";
}

/** Pushes one node's own `text` field onto `out`, capped by the remaining budget — a no-op for a
 *  node with no usable `text`. Split out of {@link extractText} purely to keep that function's
 *  complexity under the shop ceiling. Record an omission only when a node actually has text
 *  beyond the budget, so exact-length documents are not reported as truncated. */
function pushExtractedText({ record, out, budget }: { record: Record<string, unknown>; out: string[]; budget: TextBudget }, _options = {}): void {
  if (typeof record.text !== "string" || record.text.length === 0) return;
  const slice = record.text.slice(0, budget.left);
  budget.omitted = slice.length < record.text.length;
  budget.left -= slice.length;
  if (slice.length > 0) out.push(slice);
}

function extractText({ node }: { node: unknown }, { out = [], budget = { left: MAX_TEXT_CHARS, omitted: false } }: { out?: string[]; budget?: TextBudget } = {}): string[] {
  if (shouldSkipTextNode({ node: node, budget: budget })) return out;

  if (Array.isArray(node)) {
    for (const child of node) extractText({ node: child }, { out: out, budget: budget });
    return out;
  }

  const record = node as Record<string, unknown>;
  pushExtractedText({ record: record, out: out, budget: budget });
  if (Array.isArray(record.content)) extractText({ node: record.content }, { out: out, budget: budget });
  return out;
}

/** Visible prose of one entry, capped at `maxChars`. An `"html"`-format Page keeps only
 *  an empty `bodyJson` placeholder, so its prose must come from `bodyHtml` — reading `bodyJson` there
 *  handed the model empty text for every Page, and it re-read Page after Page until the tool-turn cap
 *  ended the visitor's turn with no answer. Jini's extractor rather than `features/post`'s twin
 *  because a value import from `features/post` would close the module cycle described above.
 *  @complexity O(n) in the body's node count or HTML length. */
function entryText({ post }: { post: PostRecord }, { maxChars = MAX_TEXT_CHARS }: { maxChars?: number } = {}): { text: string; truncated: boolean } {
  const budget: TextBudget = { left: maxChars, omitted: false };
  const prose = post.bodyFormat === "html"
    ? htmlToText({ html: post.bodyHtml ?? "" }).replace(/\s+/g, " ").trim()
    : extractText({ node: post.bodyJson }, { budget }).join(" ").trim();
  // The per-node budget does not count the join separators, so cap the joined prose as the html branch does.
  return { text: prose.slice(0, maxChars), truncated: budget.omitted || prose.length > maxChars };
}

/** The text around the first match of the whole query, else of one of its words, else the opening.
 *  Built from the current published row, never from an index, which may hold older text.
 *  @complexity O(n·t) in the text length and the query's word count. */
function excerptOf({ post, query }: { post: PostRecord; query: string }): string {
  const { text } = entryText({ post }, { maxChars: Number.MAX_SAFE_INTEGER });
  const haystack = text.toLowerCase();
  const found = [query.toLowerCase(), ...toSearchTerms({ query })]
    .map((needle) => haystack.indexOf(needle))
    .find((at) => at >= 0);
  const start = Math.max(0, (found ?? 0) - EXCERPT_LEAD_CHARS);
  const end = start + EXCERPT_CHARS;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/** Ranked page-text matches, or `null` when nothing public matched and titles/slugs should be tried
 *  (they also match part of a word, which a full-text index does not).
 *  @complexity One ranking query and at most one indexed row read per candidate. */
async function searchPageText(
  { deps, rank, query, limit }: { deps: SiteAssistantToolDeps; rank: RankPublishedPosts; query: string; limit: number },
): Promise<PublicSearchResult | null> {
  const ids = await rank({ query });
  const rows = await Promise.all(ids.map((id) => deps.postRepo.findById({ workspaceId: deps.workspaceId, id })));
  const matched = await readAnonymousPublishedAmong({ deps, candidates: rows.filter((row): row is PostRecord => row !== null) });
  if (matched.length === 0) return null;
  const truncated = matched.length > limit;
  const entries = matched.slice(0, limit).map((post) => ({ ...toSummary(post), excerpt: excerptOf({ post, query }) }));
  return {
    entries,
    truncated,
    ...(truncated ? { more: `Showing the ${entries.length} best matches. Narrow the search to see a different set.` } : {}),
  };
}

/** A full index page can omit public body matches because visibility is checked after ranking. */
function localPublishedMatches({ entries, query, indexed }: {
  entries: readonly PostRecord[]; query: string; indexed: readonly string[] | null;
}): readonly PostRecord[] {
  if (!query) return entries;
  const scanBodies = indexed === null || indexed.length >= MAX_POST_SEARCH_LIMIT;
  const term = query.toLowerCase();
  return entries.filter(entry => entry.title.toLowerCase().includes(term) || entry.slug.toLowerCase().includes(term)
    || (scanBodies && entryText({ post: entry }).text.toLowerCase().includes(term)));
}

function visibleIndexedEntries<T extends { id: string }>({ entries, indexed }: { entries: readonly T[]; indexed: readonly string[] | null }): T[] {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  return (indexed ?? []).flatMap(id => {
    const entry = byId.get(id);
    return entry ? [entry] : [];
  });
}

export function createSiteAssistantTools(deps: SiteAssistantToolDeps, _options = {}) {
  const limit = deps.maxResults ?? DEFAULT_MAX_RESULTS;

  return {
    /**
     * Before indexed body search, this tool used only the local scan.
     * Substring match over title and slug. Not a ranked search engine — it is the honest primitive
     * available without adding an index, and calling it `search` in the model-facing schema while
     * it does substring matching is fine as long as this comment exists. If it needs to be better,
     * that is a real feature, not a tweak here.
     * Published index hits now supplement the local scan after the same anonymous visibility check.
     */
    async search_published_entries(input: { query?: unknown }, _optional = {}): Promise<PublicSearchResult> {
      const query = typeof input?.query === "string" ? input.query.trim().slice(0, 256) : "";
      if (query && deps.rankByText) {
        const ranked = await searchPageText({ deps, rank: deps.rankByText, query, limit });
        if (ranked) return ranked;
      }
      const [entries, indexed] = await Promise.all([
        readAnonymousPublishedPosts({ deps }),
        query && deps.searchPublishedText ? deps.searchPublishedText({ query }) : null,
      ]);
      const indexedEntries = visibleIndexedEntries({ entries, indexed });
      const localMatches = localPublishedMatches({ entries, query, indexed });
      // Recheck all indexed hits against the same live anonymous publication read as direct lookups.
      const matched = [...new Set([...indexedEntries, ...localMatches])];
      const results = matched.slice(0, limit).map(toSummary);
      // An anonymous count must use the same visibility decision as returned rows.
      const truncated = matched.length > limit;
      const more = `Showing ${results.length} of ${matched.length} matching published entries. Narrow the search to see a different set.`;
      return { entries: results, truncated, ...(truncated ? { more } : {}) };
    },

    /**
     * Resolved by slug against the SAME published-only read as everything else, rather than by id
     * via a direct `findById`. A slug is what a visitor can legitimately know; an id lookup would
     * accept an identifier they could only have obtained from somewhere they should not have been,
     * and would need its own status/trash check that could drift from the one above.
     */
    async get_published_entry(input: { slug?: unknown }): Promise<PublicEntryDetail | { error: string }> {
      const slug = typeof input?.slug === "string" ? input.slug.trim() : "";
      if (slug.length === 0) return { error: "slug is required" };

      const entries = await readAnonymousPublishedPosts({ deps });
      const found = entries.find((e) => e.slug === slug);
      // Same response for "does not exist" and "exists but is not published/is trashed" —
      // distinguishing them would confirm the existence of hidden content to anyone who can guess a
      // slug.
      if (!found) return { error: `no published entry with slug "${slug}"` };

      const { text, truncated } = entryText({ post: found });
      return { ...toSummary(found), text, ...(truncated ? { truncated: true } : {}) };
    },

    /**
     * Returns live category names; hierarchical taxonomies are category-style, flat ones are tags.
     * Never infer categories from post/page kinds: a site can publish both without any categories.
     * Missing taxonomy support or an empty catalog returns []; read errors propagate to the registry.
     * @complexity O(t + n + c log c) time, O(t + n) space for t taxonomies, n terms, c category names;
     * Jini performs one taxonomy read and one term read per taxonomy, never per published post.
     */
    async list_categories(_required: Record<string, never>, _optional = {}): Promise<readonly string[]> {
      if (!deps.taxonomy) return [];
      const { items } = await listTaxonomiesWithTerms(deps.taxonomy);
      const categories = items
        .filter(({ taxonomy }) => taxonomy.hierarchical && taxonomy.status !== "trash")
        .flatMap(({ terms }) => terms.filter(term => term.status !== "trash").map(term => term.name));
      return [...new Set(categories)].sort();
    },


  };
}

/** Model-facing schemas. Kept beside the implementations so a tool cannot be described to the model
 *  in terms the implementation does not honor. */
export const SITE_ASSISTANT_TOOL_SCHEMAS = [
  {
    name: "search_published_entries",
    description:
      "Search this site's published posts and pages by title, slug or page text. Returns summaries only, at most 20 by default; when truncated, more reports the matching published count and asks you to narrow the search. Omit query to list published entries.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Text to match against titles, slugs or published content." } },
    },
  },
  {
    name: "get_published_entry",
    description: "Read up to 4,000 characters of one published entry by slug. A truncated result has truncated: true.",
    parameters: {
      type: "object",
      properties: { slug: { type: "string", description: "The entry's URL slug." } },
      required: ["slug"],
    },
  },
  {
    name: "list_categories",
    description: "List this site's live taxonomy category names, not content types or tags. An empty list means this site has no categories.",
    parameters: { type: "object", properties: {} },
  },
] as const;
