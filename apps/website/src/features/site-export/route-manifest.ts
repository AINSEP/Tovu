import { randomUUID } from "node:crypto";

import type { UUID } from "@jini-ai/core/primitives";

import type { PostRecord, PostRepoPort } from "@jini-ai/cms/posts/post";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { resolveActiveTheme, isStandaloneThemePage } from "#src/features/theme/index";
import { postPublicPath } from "#src/platform/routing/index";
import type { DiscoveredTheme } from "#src/features/theme/index";
import type { PresentationSettingsRepoPort } from "#src/features/presentation/index";
import type { RedirectRepoPort } from "@jini-ai/cms/redirects";
import type { ManifestRoute, ManifestSkip, RouteManifest } from "@jini-ai/devops/static-export/site/ports";
import { buildRouteManifest as buildWithSources } from "@jini-ai/devops/static-export/site/route-manifest";

/**
 * @file Tovu's route sources and policy for `@jini-ai/devops/static-export/site/route-manifest`,
 * shared by static export and theme previews.
 *
 * Inject `resolveActiveThemeId`, `listPublishedPosts` and `resolveStorefrontProducts` so the
 * manifest reads the same sources as the live routes without importing server composition.
 * Their closures are bound in `server/runtime/composition/memory-deps/route-deps/publish-export.ts`
 * and `server/runtime/composition/site-deps/route-deps-comments-plugins.ts`. Keep those seams:
 * this code originally lived under `platform/export/`, where direct feature imports closed
 * module cycles. It moved to `features/site-export/` in 2026-09; the host still owns
 * `resolveActiveTheme` and `isStandaloneThemePage`, while Jini owns route assembly and precedence.
 *
 * The one non-obvious piece of domain knowledge this file owns: a static theme's `pages/*.html`
 * folder (`DiscoveredTheme.pages`, `features/theme/theme.ts`) holds BOTH real standalone pages
 * (`about.html`, `pricing.html`, …) and content-embedding template shells a Post/Page picks via
 * `templateChoice` (`page-shell.html`, `blog-post.html`, …, declared in `theme.manifest.templates`).
 * Both live in the identical `Record<string, string>`, keyed the identical way (filename minus
 * `.html`) — nothing in the loaded theme shape distinguishes them by TYPE, only by which OTHER list
 * names them. Enumerating `theme.pages` without excluding `theme.manifest.templates` would offer a
 * template shell as if it were its own page route, but exporting it produces a
 * broken/incomplete document (a shell meant to have a Post's content substituted in, rendered with
 * none), not a second copy of a real page. Excluded here for that reason.
 */

/**
 * The structural slice the host binding reads. Avoid importing `server/routes/types.ts`'s
 * `RouteDeps`: even a type-only server edge couples this feature to the composition graph.
 * The nullary resolvers close over the host dependencies instead of accepting that broad type.
 * `resolveStorefrontProducts` is supplied by `@jini-ai/cms/public-http/routes/site/products`;
 * its narrower result here keeps route enumeration independent of storefront render context.
 */
export interface RouteManifestDeps {
  readonly workspaceId: UUID;
  readonly postRepo: PostRepoPort;
  readonly presentationRepo: PresentationSettingsRepoPort;
  readonly themes: DiscoveredTheme[];
  readonly redirectRepo: RedirectRepoPort;
  /** The same `resolveActiveThemeId` (`@jini-ai/cms/presentation/site/active-theme-id`) the live routes
   *  resolve the active theme with, injected rather than imported directly — see file header. */
  readonly resolveActiveThemeId: () => Promise<string>;
  /** The same `listPublishedPosts` (`#src/features/post/index`) the live routes render posts/pages
   *  with, injected rather than imported directly — see file header. */
  readonly listPublishedPosts: () => Promise<{ posts: PostRecord[] }>;
  readonly resolveStorefrontProducts: () => Promise<RouteManifestProduct[]>;
}

/**
 * The three fields passed to Jini's route builder. The full `SiteProduct` is owned by
 * `@jini-ai/cms/public-http/http/site/render-context`; keep this local structural slice so route
 * enumeration does not depend on the rest of the storefront rendering contract.
 */
export interface RouteManifestProduct {
  readonly id: string;
  /** The host's `productPaths.detail` policy uses the readable slug for the exported URL. */
  readonly slug: string;
  readonly title: string;
}

/** Base slug for the synthetic 404-probe route (`@jini-ai/devops/static-export/site/ports`'s `ManifestRoute.kind: "not-found"`
 *  doc) — a real-looking, `[a-z0-9-]+`-shaped slug chosen specifically to miss every real post,
 *  page, and theme page, so requesting it exercises the SAME "nothing matched" branch a genuinely
 *  broken visitor link would. */
const NOT_FOUND_PROBE_BASE = "tovu-export-404-check";

/**
 * Builds the full {@link RouteManifest} for one workspace: home, the convention routes
 * (`/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/feed.xml`), every published post/page, every theme-owned
 * static marketing page not shadowed by a post, the product grid + each product detail page (when
 * any product exists), every statically-enumerable (`exact`-match, `active`) redirect rule, and a
 * collision-checked 404 probe. `prefix`/`wildcard`/`regex` redirect rules — and the fact that Tovu
 * has no favicon/manifest route to enumerate at all — are recorded in `skipped` rather than
 * silently dropped: the redirect rules match a FAMILY of paths, not one enumerable path, so no
 * finite manifest entry can represent them; favicon/manifest are convention-addressed paths with no
 * backing route to find in the first place.
 *
 * Also resolves and returns `activeTheme` (id + on-disk `dir`) when a theme was found — the one
 * piece of theme-resolution state a caller outside this function needs (the exporter's
 * unreferenced-theme-file diff) without re-resolving "which theme is active" a third time.
 *
 * Never throws for "no theme installed" — that is a real, reportable state. Convention routes
 * remain in the manifest; a `skipped` entry explains the missing theme pages and posts. Other
 * errors (a repo failure, for instance) propagate uncaught, same as the live routes it mirrors.
 *
 * Sources return the complete collections for this operation; Jini owns their enumeration.
 * The host normalizes post override values and supplies theme, redirect and product policies.
 */
export async function buildRouteManifest(deps: RouteManifestDeps): Promise<RouteManifest> {
  const routes: ManifestRoute[] = [
    { path: "/", kind: "home", label: "home" },
    // Convention-addressed files: nothing in any rendered page LINKS to these — browsers and
    // crawlers request them by name — so the engine's crawl-based asset discovery pass
    // structurally cannot find them. All three are always-registered routes regardless of settings
    // (`registerSeoRobotsRoute`/`registerSeoSitemapRoute`/`registerLlmsTxtRoute`, mounted
    // unconditionally by `modules/seo.ts`; `sitemapEnabled` only gates whether `robots.txt`
    // ADVERTISES the sitemap URL, not whether `/sitemap.xml` itself responds), so — unlike
    // favicon/manifest below — they belong in the manifest proper rather than in `skipped`.
    { path: "/robots.txt", kind: "well-known", label: "robots.txt" },
    { path: "/sitemap.xml", kind: "well-known", label: "sitemap.xml" },
    { path: "/llms.txt", kind: "well-known", label: "llms.txt" },
    // RSS (`registerFeedRoute`, also mounted unconditionally by `modules/seo.ts`). Feed readers find
    // it through the `<link rel="alternate">` in every page head, but request it by name.
    { path: "/feed.xml", kind: "well-known", label: "feed.xml" },
  ];
  const skipped: ManifestSkip[] = [
    // Also convention-addressed and invisible to a crawl. This host policy records `/favicon.ico`
    // and web-app-manifest as absent, rather than routes the manifest failed to find.
    // Recorded so the export report names the gap rather than
    // looking complete — the fix, if wanted, is a product-level route, not an exporter change.
    {
      reason: "no-favicon-or-manifest-route",
      detail: "Tovu has no /favicon.ico or web-app-manifest route today — nothing to export for either convention",
    },
  ];

  let theme: DiscoveredTheme;
  return buildWithSources({
    sources: {
      readThemeAndPosts: async () => {
        const [activeThemeId, { posts: rows }] = await Promise.all([deps.resolveActiveThemeId(), deps.listPublishedPosts()]);
        // A stored NULL `overridesThemePage` means "not set", the same as an absent value (post wins).
        const posts = rows.map(({ overridesThemePage, ...row }) => ({ ...row, ...(overridesThemePage == null ? {} : { overridesThemePage }) }));
        const selected = resolveActiveTheme({ deps, activeThemeId });
        // Jini assembles theme/post routes with tri-state `overridesThemePage` precedence:
        // the post wins unless explicitly false. Keep absent and deliberately disabled themes
        // distinct so the report explains whether installing or reactivating a theme is needed.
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
      isStandaloneThemePage: ({ pageId }) => isStandaloneThemePage({ theme, pageId }),
      skipCopy: {
        absent: "no valid theme discovered for this workspace — theme pages and posts were not enumerated; convention routes remain in the manifest",
        deliberatelyOff: "this site has its theme turned off deliberately — theme pages and posts were not enumerated; convention routes remain in the manifest; reactivating a theme restores every theme-owned route",
        nonExactRedirect: ({ matchType, fromPattern, toTarget }) => `${matchType} rule '${fromPattern}' -> '${toTarget}' matches a family of paths, not one enumerable path`,
      },
    },
  });
}
