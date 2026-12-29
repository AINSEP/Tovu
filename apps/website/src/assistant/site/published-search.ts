/**
 * @file Ranks posts and pages by their page text for the public visitor assistant.
 *
 * Only ids leave this module, best match first. Visibility is NOT decided here: an index may lag the
 * database and knows nothing about who is asking, so the caller re-reads every id and applies the
 * anonymous rule (`public-content.ts`) to the current row before any of it reaches the model.
 *
 * The site's search service is preferred. A site without one (no provider configured, or one that
 * cannot answer right now) is searched through the content database's own full-text index, which
 * covers the page text without loading page bodies.
 */
import { searchAdminPosts, toSearchTerms, type PostSearchPort } from "@jini-ai/cms/posts/search";
import type { SearchService } from "@jini-ai/search";

/** The slice of the site's search runtime this reads. */
export interface VisitorSiteSearch {
  readonly siteId: string;
  readonly workspaceId: string;
  readonly ready: Promise<void>;
  readonly service: Pick<SearchService, "query">;
}

export type RankPublishedPosts = (required: { readonly query: string }) => Promise<readonly string[]>;

/** More than one answer shows, so entries dropped by the visibility rule still leave a full list. */
const MAX_CANDIDATES = 50;
const MAX_QUERY_CHARS = 256;

type ReportSearchError = (required: { readonly error: unknown }) => void;

interface RankerPorts {
  readonly workspaceId: string;
  readonly postSearch: PostSearchPort;
}

interface RankerOptions {
  readonly siteSearch?: VisitorSiteSearch;
  readonly reportError?: ReportSearchError;
}

/** `null` = the site has no search service that can answer, so the caller searches directly. */
async function rankBySiteSearch(
  { siteSearch, query }: { siteSearch: VisitorSiteSearch; query: string },
  { reportError }: { reportError?: ReportSearchError } = {},
): Promise<readonly string[] | null> {
  const { siteId, workspaceId } = siteSearch;
  try {
    await siteSearch.ready;
    const result = await siteSearch.service.query(
      { siteId, workspaceId, query: { text: query, collections: ["post", "page"], limit: MAX_CANDIDATES } },
      // A visitor's assistant is always anonymous, whoever is signed in on the page.
      { audiences: [] },
    );
    if (result.status !== "ok") return null;
    return result.page.hits
      .filter(({ key }) => key.collection === "post" || key.collection === "page")
      .map(({ key }) => key.documentId);
  } catch (error) {
    reportError?.({ error });
    return null;
  }
}

async function rankDirectly(
  { workspaceId, postSearch, query }: RankerPorts & { query: string },
  { reportError }: { reportError?: ReportSearchError } = {},
): Promise<readonly string[]> {
  // Punctuation alone has nothing to look up, and the domain search refuses it.
  if (toSearchTerms({ query }).length === 0) return [];
  try {
    const { hits } = await searchAdminPosts({
      deps: { search: postSearch },
      input: { workspaceId, query, status: "published", limit: MAX_CANDIDATES },
    });
    return hits.map((hit) => hit.id);
  } catch (error) {
    // A failed index must still allow the visitor tool's live published lookup.
    reportError?.({ error });
    return [];
  }
}

/**
 * @complexity One provider query, or one full-text index query; at most {@link MAX_CANDIDATES} ids.
 */
export function createPublishedTextRanker(ports: RankerPorts, options: RankerOptions = {}): RankPublishedPosts {
  const { siteSearch, reportError } = options;
  return async ({ query }) => {
    const text = query.slice(0, MAX_QUERY_CHARS);
    const ids = siteSearch ? await rankBySiteSearch({ siteSearch, query: text }, { reportError }) : null;
    return ids ?? rankDirectly({ ...ports, query: text }, { reportError });
  };
}
