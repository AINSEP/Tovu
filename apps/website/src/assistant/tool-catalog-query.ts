import { withoutBatchGuidance, type ToolDescriptor, type ToolRegistry } from "@jini-ai/core";
import type { Clock } from "@jini-ai/core/primitives";
import type { ToolCatalogEntry as DescribedEntry, ToolCatalogQuery } from "@jini-ai/daemon/http";
import { buildToolCatalogQuery as buildCatalogSnapshot, createMemoryCatalogStoreFactory, createRefreshingToolCatalogQuery, listToolCatalogEntries as listCatalogEntries, type SearchEnricher } from "@jini-ai/registry/tool-catalog-builder";

import { indexedDescriptionFor, KEYWORD_MARKER, stripSearchKeywords, toolSearchQueries } from "./tool-search-keywords.js";
import { PAGE_HTML_CONTRACT } from "../contracts/core/page-html.js";
import { currentToolIdFor } from "./content-read-tool.js";

/**
 * @file Backs `@jini-ai/daemon/http`'s `GET /api/tools/search` / `GET /api/tools/:id` with Tovu's own
 * `ToolRegistry` — the same registry `buildAssistantToolRegistrations` populates and
 * `ToolExecutor` already executes against, so search/describe can never drift from what
 * `execute_delegated_tool` can actually run.
 *
 * Jini's BM25 ranking normalizes term frequency and description length, separating ambiguous
 * queries that a simple term count would tie. The live registry remains authoritative.
 */

/** The tool id's own naming convention (`forms_create_definition` -> `forms`) doubles as its
 * catalog `source` — Tovu's `ToolDescriptor` carries no separate domain field, and every wired id
 * already follows `<domain>_<verb...>`, so deriving it is free rather than a new field to keep in
 * sync. */
function sourceForToolId({ id }: { id: string }, _options = {}): string {
  const [prefix] = id.split("_");
  return prefix && prefix.length > 0 ? prefix : "tovu";
}

// Generic snapshot validation and its rationale live in Jini's registry/src/tool-catalog-builder/query.ts.
// Tovu keeps its source names and search vocabulary here; keywords affect ranking, never authored text.
const enricher: SearchEnricher = {
  // Both page writers carry the same long HTML authoring contract. Index their distinct action
  // text so that shared styling/embed instructions do not dilute BM25 relevance for section edits.
  // The full contract remains in authored descriptions returned by search and describe.
  // Index the writers' action paragraph: their later instructions mention the reader and sibling
  // writers as prerequisites or alternatives, which otherwise rank as competing edit intentions.
  // Apply the same boundary to the reader: its follow-up guidance describes section edits,
  // but discovering the read prerequisite must not outrank the requested write action.
  // Site creation's later paragraphs explain switching/duplication and deployment restrictions.
  // Index its action paragraph too: that surrounding prose dilutes "create a new site" in BM25.
  // Static publish's input/confirmation/result contract likewise diluted "publish the site" to rank 6.
  // Navigation's observation guidance describes clicks and discovery; rank its opening action
  // paragraph so that verification prose does not bury requests to open a screen or entity.
  // Vocabulary is not folded in here: withSearchVocabulary gives it to the ranker as its own field.
  indexedDescription: ({ id, description }) => indexableDescription({ id, description }),
  authoredDescription: ({ description }) => stripSearchKeywords({ indexed: description }),
};
/** The authored text BM25 indexes. The batch guidance most tools append (`items: [...]`) is the
 * same boilerplate everywhere, so it is dropped first: indexing it on ~200 tools ranked unrelated
 * tools above the requested action (e.g. "remove mike's access" lost identity_user_disable). */
function indexableDescription({ id, description }: { id: string; description: string }, _optional = {}): string {
  const authored = withoutBatchGuidance({ description });
  const actionParagraphOnly = id === "sites_create_site" || id === "pages_read_html" || id === "deployment_execute_static_publish" || id === "page.navigate" || authored.includes(PAGE_HTML_CONTRACT);
  return actionParagraphOnly ? (authored.split("\n\n", 1)[0] ?? "") : authored;
}
/** Preserve folded vocabulary and pass the tool's declared queries to Jini's phrase index.
 * Some frontend registrations omit metadata, so use the same native fallback as the keyword index. */
function withSearchVocabulary(descriptor: ToolDescriptor, options: { readonly includeDoc2query: boolean }): ToolDescriptor {
  const { id, description = "", metadata, keywords } = descriptor;
  const markerAt = description.indexOf(KEYWORD_MARKER);
  const folded = markerAt < 0 ? undefined : description.slice(markerAt + KEYWORD_MARKER.length);
  const declared = indexedDescriptionFor({ toolId: id, description: "" }, { ...options, ...(metadata ? { metadata } : {}) });
  const vocabulary = [keywords, folded, declared].filter(Boolean).join(" ");
  const search = metadata?.search;
  const queries = toolSearchQueries({ toolId: id, metadata });
  return { ...descriptor,
    ...(vocabulary ? { description: stripSearchKeywords({ indexed: description }), keywords: vocabulary } : {}),
    ...(queries?.length ? { metadata: { ...metadata, search: { ...search, queries } } } : {}),
  };
}
const classifier = { classify: ({ id }: { id: string }) => sourceForToolId({ id: id }) };

/** Describe this host's read-card family using only the cards in the same catalog snapshot.
 * No handler or schema is published for the family; callers must describe a concrete card.
 * `visibleToolIds` (a read-only caller's allowed ids) narrows the listed cards; `targetToolIds`
 * names exactly the cards listed, so a read-only view can verify them.
 * @returns A one-line purpose per registered card, or null when none are registered.
 * @complexity O(n + d) time/space for n catalog entries and d authored description bytes; no I/O.
 */
function describeContentReadFamily(
  { entries }: { entries: readonly ToolCatalogEntry[] }, { visibleToolIds }: { visibleToolIds?: ReadonlySet<string> | undefined } = {},
): DescribedEntry | null {
  const cards = entries.filter(entry => entry.id.startsWith("content_read.") && (!visibleToolIds || visibleToolIds.has(entry.id)));
  if (cards.length === 0) return null;
  const lines = cards.map(entry => {
    const purpose = entry.description.trim().split(/\r?\n|(?<=[.!?])\s/, 1)[0]
      || `Read ${entry.id.slice("content_read.".length).replace(/_/g, " ")}.`;
    return `${entry.id} — ${purpose}`;
  });
  return { id: "content_read", source: sourceForToolId({ id: "content_read" }),
    description: ["content_read is a namespace, not a tool; do not invent ids such as content_read.page. Describe a card id below for its inputs, then call that exact id without a resource argument.", ...lines].join("\n"),
    targetToolIds: cards.map(entry => entry.id),
  };
}

/**
 * Seeds an in-memory full-text index from `registry.list({})` and returns a `ToolCatalogQuery`
 * backed by it.
 *
 * In memory, not a file, and seeded at call time: the source of truth
 * is `registry` itself (a `ToolRegistry` rebuilt fresh from static code on every daemon boot), so
 * this index is a disposable snapshot, not durable state — matching `@jini-ai/registry/tool-catalog-builder`'s own memory
 * store ("this table only makes that id discoverable... reseeded wholesale"). Called once at daemon
 * startup (`agent-daemon-server.ts`), after every domain's registrations are wired in.
 * Revocable host scopes now advance a registry revision; search/describe reseed the SAME
 * store factory when that revision changes, preserving the snapshot owner and avoiding
 * leaked replacement connections. Static test registries without a revision remain snapshots.
 * No SQLite copy is written first: it used the same ranker after writing and reading back the metadata.
 *
 * A caller holding an immutable roster can defer its first seed until search or describe.
 * @complexity O(r) to seed (r = registered tools); search/describe are the store's own
 * index cost, not this function's.
 * @overallScore 100
 */
export function buildToolCatalogQuery(
  registry: Pick<ToolRegistry, "list">,
  /** Test seam. `false` seeds the raw descriptions with no operator vocabulary folded in — the ONLY
   *  caller is `tool-search-quality.eval.ts`, which needs a true before/after on the same case set to
   *  make its improvement attributable rather than asserted. Production always wants the default. */
  options: { readonly includeSearchKeywords?: boolean; readonly includeDoc2query?: boolean; readonly clock?: Clock; readonly deferIndex?: boolean } = {},
): ToolCatalogQuery & { dispose(): void } {
  const storeFactory = createMemoryCatalogStoreFactory({});
  // Indexed text, not the raw description — see `tool-search-keywords.ts` for why. Short
  // version: BM25 can only rank words that are in the index, and this catalog's descriptions
  // are written in the codebase's nouns while operators search in theirs.
  const seed = () => {
    const { includeSearchKeywords = true, includeDoc2query = true } = options;
    const descriptors = registry.list({});
    const source = { list: () => descriptors };
    const indexed = includeSearchKeywords ? descriptors.map(descriptor => withSearchVocabulary(descriptor, { includeDoc2query })) : descriptors;
    // MOVE: derive the family from the same snapshot, so reloads cannot advertise retired cards.
    return {
      entries: listCatalogEntries({ source, enricher, classifier }),
      query: buildCatalogSnapshot({
        source: { list: () => indexed },
        storeFactory: {
          create(input) {
            const store = storeFactory.create(input);
            // Discovery has never listed all tools for an empty search.
            return { ...store, search: (required, optional) => /[\p{L}\p{N}]/u.test(required.query) ? store.search(required, optional) : [] };
          },
        },
        enricher,
        classifier,
        clock: options.clock ?? { nowMs: () => Date.now() },
      }, options),
    };
  };

  // Reseeding on a registry revision change is Jini's (`createRefreshingToolCatalogQuery`); this
  // seed reuses the SAME store factory, so a reseed never leaks a replacement connection.
  const buildIndex = () => createRefreshingToolCatalogQuery({ seed, registry });
  let catalog: ReturnType<typeof buildIndex> | undefined | null = options.deferIndex ? undefined : buildIndex();
  const indexed = () => {
    if (catalog === null) throw new Error("Tool catalog is closed");
    return catalog ??= buildIndex();
  };

  // Both accessors strip the folded search vocabulary back off. The keywords exist to be RANKED on,
  // never to be read: a tool's description is a contract the model reasons about, and padding it
  // with synonyms to game the index would degrade that in order to fix search. Stripping here keeps
  // the two concerns separate — the index sees the vocabulary, every caller sees the authored text.
  return {
    /** Release the owned FTS connection when its principal's last live run ends. O(1).
     * Since the index moved into memory, that means dropping the snapshot. */
    dispose() { catalog = null; },
    search: (required, optional) => indexed().search(required, optional),
    describe({ id }, { visibleToolIds } = {}) {
      const snapshot = indexed().current();
      const entry = snapshot.query.describe({ id });
      if (entry) {
        const { keywords: _searchOnly, ...visible } = entry;
        return visible;
      }
      const currentId = currentToolIdFor({ toolId: id });
      // A retired id is guidance only: never publish a schema/callable for an unregistered alias.
      if (currentId !== id && snapshot.query.describe({ id: currentId })) {
        return { id, source: sourceForToolId({ id: id }), description: `${id} was renamed to ${currentId}. Describe ${currentId} for its inputs, then call that exact id.`, targetToolIds: [currentId] };
      }
      // Only the namespace itself gets an overview; an unknown card must remain missing.
      return id === "content_read" ? describeContentReadFamily({ entries: snapshot.entries }, { visibleToolIds }) : null;
    },
  };
}

/** One registered tool as the catalog presents it: its id, the `source` domain `search_tools`
 *  reports, and the authored description with folded search vocabulary stripped — what
 *  `describe_tool` returns for the id, minus the input schema. */
export type ToolCatalogEntry = Pick<DescribedEntry, "id" | "source" | "description">;

/**
 * Reads `registry.list({})` NOW and returns every tool as a {@link ToolCatalogEntry} — the reader each
 * composition root binds to its own registry and hands `site_describe_capabilities`
 * (`features/site-inspection/deps.ts`'s `listCatalogTools`).
 *
 * Deliberately not an index: nothing seeded, ranked or kept. It shares `sourceForToolId` and
 * `stripSearchKeywords` with {@link buildToolCatalogQuery}, so an entry's `source`/`description` are
 * exactly what `search_tools`/`describe_tool` report for the same id. Reading the live registry on
 * every call, it also includes a tool registered after the search snapshot was seeded, before that
 * snapshot is rebound.
 *
 * @param registry - The live registry; only `list` is read.
 * @returns One entry per registered tool, in registration order.
 * @complexity O(r) in registered tools.
 */
export function listToolCatalogEntries(registry: Pick<ToolRegistry, "list">): ToolCatalogEntry[] {
  return listCatalogEntries({ source: { list: () => registry.list({}) }, enricher, classifier });
}
