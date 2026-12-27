/**
 * @file The public page of one published collection entry: its address, who has one, and the
 * post-shaped record the post renderer, SEO head and templates read. Every surface that links to or
 * lists an entry page (route, collection lists, sitemap, static export) asks here, so they agree.
 */
import type { PublicPostRecord } from "@jini-ai/cms/posts/post";
import type { ContentTypeRepoPort, ContentTypeListPort } from "@jini-ai/cms/content-types";
import { getEntryMeta } from "@jini-ai/cms/seo";
import type { EntryListPort, EntryRecord, EntryRepoPort } from "@jini-ai/cms/entries";
import { SYSTEM_CONTENT_TYPES } from "@jini-ai/cms/entries/site/system-content-types";
import {
  COLLECTION_DISPLAYABLE_FIELD_KINDS,
  humanizeFieldName,
  type ContentTypeRecord,
} from "@jini-ai/core/contracts/content-types";
import { widgetCollectionListPort } from "@jini-ai/cms/entries/site/public-list";
import { isNonArrayRecord } from "@jini-ai/core/records";
import type { JsonObject } from "@jini-ai/core/primitives";
type EntrySeoDeps = Parameters<typeof getEntryMeta>[0]["deps"];

/**
 * First address segments whose two-segment paths another route answers, so no entry can live there.
 * "post" and "page" are the built-in content kinds (plugins may not declare them either), and
 * `/page/<n>` is the numbered-listing route.
 */
const SEGMENTS_OF_OTHER_ROUTES: ReadonlySet<string> = new Set(["admin", "api", "internal", "products", "post", "page"]);

export function entryPublicPath({ type, slug }: { type: string; slug: string }, _optional: Record<string, never> = {}): string | null {
  if (SYSTEM_CONTENT_TYPES.includes(type) || SEGMENTS_OF_OTHER_ROUTES.has(type)) return null;
  // A browser folds "." and ".." segments away, so such a slug would address a different page.
  if (slug === "" || slug === "." || slug === "..") return null;
  return `/${type}/${encodeURIComponent(slug)}`;
}

/** The collection-list widgets' helpers, with each listed entry linked to its page. */
export const entryCollectionListPort: typeof widgetCollectionListPort = {
  ...widgetCollectionListPort,
  entryPublicHref: (type, slug) => entryPublicPath({ type, slug }),
};

function isLiveContentType({ contentType }: { contentType: ContentTypeRecord }): boolean {
  return contentType.status !== "tombstone" && !contentType.tombstonedAt;
}

export interface EntryPage {
  path: string;
  entry: EntryRecord;
  contentType: ContentTypeRecord;
}

/**
 * The page at `/type/slug`. "missing" is an entry address with nothing public at it (draft, trashed,
 * unknown slug), which gets the site's not-found page; null is not an entry address at all.
 */
export async function findEntryPage(
  { entryRepo, contentTypeRepo, workspaceId, type, slug }: {
    entryRepo: Pick<EntryRepoPort, "findBySlug">; contentTypeRepo: Pick<ContentTypeRepoPort, "findByKey">;
    workspaceId: string; type: string; slug: string;
  },
  _optional: Record<string, never> = {},
): Promise<EntryPage | "missing" | null> {
  const path = entryPublicPath({ type, slug });
  if (path === null) return null;
  const contentType = await contentTypeRepo.findByKey({ workspaceId, key: type });
  if (!contentType || !isLiveContentType({ contentType })) return null;
  const entry = await entryRepo.findBySlug({ workspaceId, type, slug });
  return entry?.status === "published" ? { path, entry, contentType } : "missing";
}

/** Every entry page of the workspace, for the sitemap and the static export. */
export async function listEntryPages(
  { entryRepo, contentTypeRepo, workspaceId }: {
    entryRepo: EntryListPort; contentTypeRepo: ContentTypeListPort; workspaceId: string;
  },
  _optional: Record<string, never> = {},
): Promise<EntryPage[]> {
  const [contentTypes, entries] = await Promise.all([
    contentTypeRepo.listByWorkspace({ workspaceId }),
    entryRepo.listByWorkspace({ workspaceId }, { status: "published" }),
  ]);
  const live = new Map(contentTypes.filter((contentType) => isLiveContentType({ contentType })).map((contentType) => [contentType.key, contentType]));
  return entries.flatMap((entry) => {
    const contentType = live.get(entry.type);
    const path = contentType ? entryPublicPath({ type: entry.type, slug: entry.slug }) : null;
    return contentType && path !== null ? [{ path, entry, contentType }] : [];
  });
}

function siteFieldValues({ fieldsJson }: { fieldsJson: unknown }): Record<string, unknown> {
  const ext = isNonArrayRecord({ value: fieldsJson }) ? (fieldsJson as Record<string, unknown>).ext : undefined;
  const site = isNonArrayRecord({ value: ext }) ? (ext as Record<string, unknown>).site : undefined;
  return isNonArrayRecord({ value: site }) ? site as Record<string, unknown> : {};
}

/** The same fields a collection list shows, one paragraph each; an empty value prints nothing. */
function fieldParagraphs({ entry, contentType }: { entry: EntryRecord; contentType: ContentTypeRecord }): JsonObject[] {
  const values = siteFieldValues({ fieldsJson: entry.fieldsJson });
  return contentType.fields
    .filter((field) => COLLECTION_DISPLAYABLE_FIELD_KINDS.has(field.kind))
    .flatMap((field) => {
      const value = values[field.name];
      if (!["string", "number", "boolean"].includes(typeof value) || value === "") return [];
      return [{ type: "paragraph", content: [{ type: "text", text: `${humanizeFieldName({ name: field.name })}: ${String(value)}` }] }];
    });
}

function bodyNodes({ bodyJson }: { bodyJson: unknown }): JsonObject[] {
  const content = isNonArrayRecord({ value: bodyJson }) ? (bodyJson as Record<string, unknown>).content : undefined;
  return Array.isArray(content) ? content as JsonObject[] : [];
}

/**
 * An entry dressed as a post, so it renders through the post pipeline instead of a second renderer.
 * `templateChoice` names an optional per-type theme template (`entry-<type>`); a theme without one
 * falls back to its default post template.
 */
export function toEntryPageRecord({ entry, contentType }: { entry: EntryRecord; contentType: ContentTypeRecord }, _optional: Record<string, never> = {}): PublicPostRecord {
  return {
    id: entry.id,
    workspaceId: entry.workspaceId,
    title: entry.title,
    slug: entry.slug,
    kind: "post",
    status: "published",
    bodyFormat: "doc",
    bodyJson: { type: "doc", content: [...fieldParagraphs({ entry, contentType }), ...bodyNodes({ bodyJson: entry.bodyJson })] },
    bodyHtml: null,
    templateChoice: `entry-${entry.type}`,
    createdAt: entry.createdAt,
    publishAt: entry.publishedAt,
    updatedAt: entry.updatedAt,
    version: entry.version,
  };
}

/**
 * The SEO bindings read posts by id and address them at `/slug`. These serve the entry's own record
 * and address instead, so its title, canonical, robots and social tags come from the same evaluator.
 */
export function entryPageSeoDeps<SeoDeps extends EntrySeoDeps>({ seoDeps, record, path }: { seoDeps: SeoDeps; record: PublicPostRecord; path: string }, _optional: Record<string, never> = {}): SeoDeps {
  return {
    ...seoDeps,
    postRepo: { ...seoDeps.postRepo, findById: async () => record },
    urls: { postPublicPath: () => path, urlFor: async () => null },
  };
}

/** Adds entry pages to the sitemap, on the same noindex and canonical answers their own heads give. */
export function createEntrySitemapHook(
  { seoDeps, entryRepo, contentTypeRepo }: { seoDeps: EntrySeoDeps; entryRepo: EntryListPort; contentTypeRepo: ContentTypeListPort },
  _optional: Record<string, never> = {},
): { priority: number; handle: (ctx: { workspaceId: string; baseUrl: string }) => Promise<{ loc: string; lastmod: string }[]> } {
  return {
    priority: 100,
    handle: async ({ workspaceId, baseUrl }) => {
      const locations: { loc: string; lastmod: string }[] = [];
      for (const page of await listEntryPages({ entryRepo, contentTypeRepo, workspaceId })) {
        const record = toEntryPageRecord({ entry: page.entry, contentType: page.contentType });
        const bindings = entryPageSeoDeps({ seoDeps: baseUrl ? { ...seoDeps, renderBaseUrl: baseUrl } : seoDeps, record, path: page.path });
        const meta = await getEntryMeta({ deps: bindings, input: { workspaceId, entryId: record.id } });
        if (!meta.robots.noindex) locations.push({ loc: meta.canonical, lastmod: page.entry.updatedAt });
      }
      return locations;
    },
  };
}

/** The address and title of every entry page, the shape the static export enumerates. */
export async function listEntryPageLinks(
  deps: { entryRepo: EntryListPort; contentTypeRepo: ContentTypeListPort; workspaceId: string },
  _optional: Record<string, never> = {},
): Promise<{ path: string; title: string }[]> {
  return (await listEntryPages(deps)).map(({ path, entry }) => ({ path, title: entry.title }));
}
