/**
 * @file Which page the visitor is asking from.
 *
 * The widget sends its page's slug. It is untrusted: it is shape-checked, then used only to look up a
 * row, and only that row's own slug reaches the model, after the same anonymous publish and
 * membership rule every visitor read applies. Anything else behaves as if no slug was sent.
 */
import { readAnonymousPublishedAmong, type AnonymousPublishedPostDeps } from "./public-content.js";

/** Wider than a new slug may be, so an older long slug still works. */
const MAX_PAGE_SLUG_CHARS = 200;
/** Letters, digits, `-` and `_` only (or the home entry's `/`): no spaces, quotes or punctuation. */
const PAGE_SLUG = /^(?:\/|[\p{L}\p{M}\p{N}_-]+)$/u;
const PAGE_TOOL = "get_published_entry";

export function readPageSlug({ value }: { value: unknown }, _options = {}): string | null {
  return typeof value === "string" && value.length <= MAX_PAGE_SLUG_CHARS && PAGE_SLUG.test(value) ? value : null;
}

export interface CurrentPageNoteInput {
  readonly deps: AnonymousPublishedPostDeps;
  readonly slug: string | null;
  /** The tools offered this turn; without the reading tool there is nothing to point at. */
  readonly toolNames: readonly string[];
}

/**
 * The sentence added to the instructions, or `""`.
 * A failed lookup costs the hint, never the visitor's answer.
 * @complexity One slug read plus the publish rule over that row.
 */
export async function currentPageNote(
  { deps, slug, toolNames }: CurrentPageNoteInput,
  { reportError }: { reportError?: (required: { error: unknown }) => void } = {},
): Promise<string> {
  if (slug === null || !toolNames.includes(PAGE_TOOL)) return "";
  try {
    const row = await deps.postRepo.findBySlug({ workspaceId: deps.workspaceId, slug });
    const [visible] = await readAnonymousPublishedAmong({ deps, candidates: row ? [row] : [] });
    if (!visible) return "";
    return `The visitor is on the published entry with slug ${JSON.stringify(visible.slug)}. When they say "this page", read it with ${PAGE_TOOL}.`;
  } catch (error) {
    reportError?.({ error });
    return "";
  }
}
