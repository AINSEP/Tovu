import { randomUUID } from "node:crypto";

import type { UUID } from "@jini-ai/core/primitives";

import type { PostRecord } from "@jini-ai/cms/posts/post";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { resolveActiveTheme, isStandaloneThemePage } from "#src/features/theme/index";
import { postPublicPath } from "#src/platform/routing/index";
import type { DiscoveredTheme } from "#src/features/theme/index";
import type { RedirectRepoPort } from "@jini-ai/cms/redirects";
import type { ManifestRoute, ManifestSkip, RouteManifest } from "@jini-ai/devops/static-export/site/ports";
import { buildRouteManifest as buildWithSources } from "@jini-ai/devops/static-export/site/route-manifest";

/** Host ports shared by export and preview; composition binds the live route readers. */
export interface RouteManifestDeps {
  readonly workspaceId: UUID;
  readonly themes: DiscoveredTheme[];
  readonly redirectRepo: RedirectRepoPort;
  /** Use the live route selection through injected readers. */
  readonly resolveActiveThemeId: () => Promise<string>;
  readonly listPublishedPosts: () => Promise<{ posts: PostRecord[] }>;
  /** The published collection entry pages; a host with no collections omits it. */
  readonly listPublishedEntryPages?: () => Promise<{ path: string; title: string }[]>;
  readonly resolveStorefrontProducts: () => Promise<RouteManifestProduct[]>;
}

/** Local structural slice avoids importing the server's render context. */
interface RouteManifestProduct {
  readonly slug: string;
  readonly title: string;
}

/** A collision-checked missing-page request exercises the site's real 404 branch. */
const NOT_FOUND_PROBE_BASE = "tovu-export-404-check";

/**
 * Jini enumerates the host sources; missing and deliberately disabled themes remain distinct.
 * @complexity One pass over published posts, entries, theme pages, products and active redirect rules.
 */
export async function buildRouteManifest(deps: RouteManifestDeps, _optional: Record<string, never> = {}): Promise<RouteManifest> {
  const routes: ManifestRoute[] = [
    { path: "/", kind: "home", label: "home" },
    // Crawlers request these always-mounted convention routes without following a page link.
    { path: "/robots.txt", kind: "well-known", label: "robots.txt" },
    { path: "/sitemap.xml", kind: "well-known", label: "sitemap.xml" },
    { path: "/llms.txt", kind: "well-known", label: "llms.txt" },
    { path: "/feed.xml", kind: "well-known", label: "feed.xml" },
  ];
  const skipped: ManifestSkip[] = [
    // No route backs these convention addresses; retain an explicit gap in the report.
    {
      reason: "no-favicon-or-manifest-route",
      detail: "Tovu has no /favicon.ico or web-app-manifest route today — nothing to export for either convention",
    },
  ];
  let theme: DiscoveredTheme;
  const manifest = await buildWithSources({
    sources: {
      readThemeAndPosts: async () => {
        const [activeThemeId, { posts: rows }] = await Promise.all([deps.resolveActiveThemeId(), deps.listPublishedPosts()]);
        // A stored NULL `overridesThemePage` means "not set", the same as an absent value (post wins).
        const posts = rows.map(({ overridesThemePage, ...row }) => ({ ...row, ...(overridesThemePage == null ? {} : { overridesThemePage }) }));
        const selected = resolveActiveTheme({ deps, activeThemeId });
        // Preserve absent/off states. Jini excludes template shells through the host predicate below.
        if (selected === NO_THEME_ID) return { theme: { kind: "deliberately-off" }, posts };
        if (selected === null) return { theme: { kind: "absent" }, posts };
        theme = selected;
        return { theme: { kind: "selected", identity: { id: theme.manifest.id, dir: theme.dir, apiVersion: theme.manifest.apiVersion }, tier: theme.manifest.tier, pages: Object.keys(theme.pages) }, posts };
      },
      listProducts: () => deps.resolveStorefrontProducts(),
      listActiveRedirects: () => deps.redirectRepo.list({ workspaceId: deps.workspaceId, status: "active" }),
    },
    policy: {
      initialRoutes: routes,
      initialSkips: skipped,
      probeBase: NOT_FOUND_PROBE_BASE,
      probeSuffix: () => randomUUID().slice(0, 8),
      postPath: postPublicPath,
      productPaths: { list: "/products", detail: ({ slug }) => `/products/${slug}` },
      // Template shells share the pages directory but cannot render as independent pages.
      isStandaloneThemePage: ({ pageId }) => isStandaloneThemePage({ theme, pageId }),
      skipCopy: {
        absent: "no valid theme discovered for this workspace — only '/' and the 404 probe could be enumerated",
        deliberatelyOff: "this site has its theme turned off deliberately — only '/' and the 404 probe could be enumerated; reactivating a theme restores every theme-owned route",
        nonExactRedirect: ({ matchType, fromPattern, toTarget }) => `${matchType} rule '${fromPattern}' -> '${toTarget}' matches a family of paths, not one enumerable path`,
      },
    },
  });
  return addEntryRoutes({ manifest, entries: await deps.listPublishedEntryPages?.() ?? [] });
}

/**
 * Jini has no entry source, so entry pages join its manifest here. Like posts they are listed only
 * under a selected theme, and an address a redirect already claims stays the redirect's.
 */
function addEntryRoutes({ manifest, entries }: { manifest: RouteManifest; entries: { path: string; title: string }[] }): RouteManifest {
  if (manifest.activeTheme === undefined) return manifest;
  const claimed = new Set(manifest.routes.map((route) => route.path));
  const added: ManifestRoute[] = entries.filter(({ path }) => !claimed.has(path)).map(({ path, title }) => ({ path, kind: "post", label: title }));
  return { ...manifest, routes: [...manifest.routes, ...added] };
}
