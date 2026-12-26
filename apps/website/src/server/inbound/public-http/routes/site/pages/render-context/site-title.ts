import { buildWidgetHostPorts, READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { createPublicPostReader } from "@jini-ai/cms/posts/post-read";
import type { ContentMarkerResolutionDeps } from "./deps.js";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { resolveSiteTimeZoneSafely } from "@jini-ai/cms/widgets/date-label";
import { resolveSiteTitle } from "@jini-ai/cms/settings/site/site-title";
import { siteTitleHostBindings } from "#src/features/settings/site-title-legacy";
import type { RouteDeps } from "#src/server/routes/types";
import { publicPostRepo } from "#src/features/post/public-reads";

type SiteTitleRenderDeps = Pick<RouteDeps, "workspaceId" | "settingsRepo" | "siteTitlePreservationStore" | "workspaceRepo" | "siteDisplayName">;

/**
 * SPEC-050: the site title every public render in this file, `products.ts`, and the templated
 * theme preview shows, read through `core.site.title`'s one resolver. Replaces the `SITE_TITLE`
 * literal this file used to export, and is exported for the same reason that constant was
 * (2026-08-12, `.liquid` Preview-tab fix): a template that reads `site.title`/`ctx.siteTitle` must
 * preview exactly as it renders live. The default read never throws (see `resolveSiteTitle`).
 * `preserveAuthoredFallback` lets an authored page keep its title when there is no workspace
 * title, while a pending legacy pin still uses the same render resolver. Explicit-title read
 * errors in that mode propagate to the caller's existing fallback.
 * @complexity O(1) bounded owner reads and space.
 */
export function resolveSiteTitleForRender(deps: SiteTitleRenderDeps): Promise<string>;

export function resolveSiteTitleForRender(deps: RouteDeps, options: { preserveAuthoredFallback: true }): Promise<string | undefined>;

export async function resolveSiteTitleForRender(
  deps: SiteTitleRenderDeps & Partial<Pick<RouteDeps, "seoDeps">>,
  options: { preserveAuthoredFallback?: boolean } = {},
): Promise<string | undefined> {
  if (options.preserveAuthoredFallback) {
    // Read the marker before the value: a pin can land between reads, never disappear between them.
    // A failed marker read delegates to the render resolver's legacy-safe error policy.
    const pendingPromise = deps.siteTitlePreservationStore.isPending({ workspaceId: deps.workspaceId });
    const pending = await orFallback({ work: () => pendingPromise, fallback: true, step: "Read title preservation marker" });
    if (!pending) return deps.seoDeps!.siteTitle({ workspaceId: deps.workspaceId });
  }
  return resolveSiteTitleForWorkspace({ deps, workspaceId: deps.workspaceId });
}

/** Normal title lookup shared by pages and SEO documents; read host fields only when called. */
export function resolveSiteTitleForWorkspace(
  { deps, workspaceId }: { deps: Pick<RouteDeps, "settingsRepo" | "siteTitlePreservationStore" | "workspaceRepo" | "siteDisplayName">; workspaceId: string },
  _optional = {},
): Promise<string> {
  return resolveSiteTitle(
    {
      settingsRepo: deps.settingsRepo,
      preservationStore: deps.siteTitlePreservationStore,
      workspaceRepo: deps.workspaceRepo,
      siteDisplayName: deps.siteDisplayName,
      ...siteTitleHostBindings,
    },
    { workspaceId }
  );
}

/** Bug D: the site-zone port for a `resolveHtmlPageEmbeds` deps object, when the host wired one. */
export function siteTimeZoneDep(deps: Pick<RouteDeps, "workspaceId"> & Partial<Pick<RouteDeps, "siteTimeZone">>): Pick<RouteDeps, "siteTimeZone"> {
  return deps.siteTimeZone ? { siteTimeZone: deps.siteTimeZone } : {};
}

/** Host ports for every HTML embed pass. The site zone remains optional (Bug D);
 * plugin admission is injected only through the node-only CMS HTML entry. */
export function htmlEmbedHostDeps({ deps }: { deps: ContentMarkerResolutionDeps }, _optional = {}): import("@jini-ai/cms/widgets/html").ResolveHtmlPageEmbedsDeps {
  return {
    host: buildWidgetHostPorts({ postRepo: publicPostRepo(deps), postWrites: READ_ONLY_WIDGET_POST_WRITES }, {}),
    entryRepo: deps.entryRepo,
    postRepo: createPublicPostReader({ repo: publicPostRepo(deps) }),
    mediaRepo: deps.mediaRepo,
    transformRepo: deps.transformDefinitionRepo,
    mediaContentTypeStore: deps.mediaContentTypeStore,
    taxonomyRepo: deps.taxonomyRepo,
    termRepo: deps.termRepo,
    ...siteTimeZoneDep(deps),
    pluginExports: deps.pluginExportRender ?? deps.pluginExports?.forRender({ mode: "live" }),
  };
}

/** Bug D follow-up: the site's zone for `renderSite` (`dateShort`, `.entry-meta`, Liquid's `| date:`);
 *  The host resolves unset site settings to its local zone; an unwired port retains Jini's UTC default. */
export function resolveSiteTimeZoneForRender(deps: Pick<RouteDeps, "workspaceId"> & Partial<Pick<RouteDeps, "siteTimeZone">>): Promise<string> {
  return resolveSiteTimeZoneSafely({ workspaceId: deps.workspaceId }, siteTimeZoneDep(deps));
}
