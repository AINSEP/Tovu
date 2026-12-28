import { exportHostSite as runExport, selectDeclaredThemeScripts } from "@jini-ai/devops/static-export/site/site-exporter";
import type { ExportSiteOptions as EngineExportSiteOptions, ExportSiteRouteDeps as EngineRouteDeps } from "@jini-ai/devops/static-export/site/site-exporter";
import type { ExportReport } from "@tovu/contracts/export-report";
import { extractListingMoreHrefs, extractListingPageHrefs, listingJsonNextPath } from "@jini-ai/cms/listing";
import { trackFetch } from "@jini-ai/observability";
import { resolveThemeLayout } from "@jini-ai/cms/themes/layout";
import type { RouteManifestDeps } from "./route-manifest.js";
import { publicPageSecurityHeaders } from "#src/features/theme/public-page-security-headers";
import { withoutNativeFormTools } from "#src/platform/html/published-webmcp-strip";
import { buildPreviewExportManifest } from "./theme-preview-manifest.js";
import { themePreviewExportSize } from "./theme-preview-report.js";
import type { SettingsRepoPort } from "@jini-ai/core/settings";
import type { TransformDefinitionRepoPort } from "@jini-ai/cms/media";
import { bindExportMediaUrls, type ExportMediaUrlHostDeps } from "./media-url-bindings.js";
import { exportHtml } from "@jini-ai/cms/html/site/export-html-policy";
import { EXPORT_PREFLIGHT_COPY } from "./export-preflight-copy.js";
import { disableServerForms } from "./server-forms.js";
import { addConsentWarnings, type ConsentWarningDeps } from "./consent-export-warnings.js";

/** Shared render ports retain consent assets and outbound tracing; composition injects the real app. */
export interface ExportSiteRouteDeps extends RouteManifestDeps, ExportMediaUrlHostDeps,
  Pick<EngineRouteDeps, "clock" | "cookieConsent" | "createSiteApp" | "observability">,
  Pick<ConsentWarningDeps, "siteConsent" | "ownerPrincipalId"> {
  readonly settingsRepo?: SettingsRepoPort;
  readonly siteTitleReady?: Promise<void>;
  /** Read by the photo rewrite to find the current public rendition. */
  readonly transformDefinitionRepo: TransformDefinitionRepoPort;
  /** The media feature's photo URL rewrite, injected so this feature does not import `features/media`. */
  readonly rewriteExportPhotoResponse: ExportPhotoResponseRewrite;
}

/**
 * Rewrites one crawled response's legacy `/m/<key>/original` photo URLs to the public rendition.
 * Every export path needs it, so the port is required: a root that omits it fails to compile
 * rather than exporting the `/original` photo files.
 */
export type ExportPhotoResponseRewrite = (required: { response: Response; deps: ExportSiteRouteDeps; origin: string }) => Promise<Response>;

function photoSafeExportFetch({ deps }: { deps: ExportSiteRouteDeps }, _optional = {}): typeof fetch {
  let origin: Promise<string> | undefined;
  return async (input, init) => {
    const response = await globalThis.fetch(input, init);
    origin ??= deps.originRegistry.canonicalOrigin({ workspaceId: deps.workspaceId }).then(
      ({ scheme, host, port }) => new URL(`${scheme}://${host}${port === undefined ? "" : `:${port}`}`).origin,
      () => "https://unconfigured.invalid",
    );
    return deps.rewriteExportPhotoResponse({ response, deps, origin: await origin });
  };
}

/** Export option policy and its why-comments live with Jini's exporter; only the host deps differ. */
export type ExportSiteOptions = Omit<EngineExportSiteOptions, "routeDeps"> & { routeDeps: ExportSiteRouteDeps };

export function exportSite(
  { routeDeps, ...options }: ExportSiteOptions,
  /** Absent in the CLI, where Jini reports through `observability` instead. */
  { reporter }: { reporter?: Parameters<typeof runExport>[0]["routeDeps"]["reporter"] } = {},
): Promise<ExportReport> {
  return runExport({ ...options, routeDeps: { ...routeDeps, fetch: photoSafeExportFetch({ deps: routeDeps }), trackFetch, ...(reporter ? { reporter } : {}), preflightCopy: EXPORT_PREFLIGHT_COPY,
    buildPreviewExportManifest: ({ routeDeps: supplied }, optional) => buildPreviewExportManifest({ routeDeps: supplied as EngineRouteDeps & ExportSiteRouteDeps }, optional),
    bindExportMediaUrls: () => bindExportMediaUrls({ deps: routeDeps }),
    themeLayout: { resolve: ({ theme }) => ({ pagesDir: resolveThemeLayout({}, { apiVersion: theme.apiVersion as 2 | undefined }).pagesDir, assetUrlPrefix: `/theme-assets/${theme.id}/` }) },
    assetUrlPrefixes: ["/theme-assets/", "/agent-icons/", "/m/", "/api/agent-plugin-exports/v1/", "/_consent/"],
    declaredThemeAssets: ({ activeThemeId }) => selectDeclaredThemeScripts({ themes: routeDeps.themes, activeThemeId }),
    requestHeaders: { "x-tovu-static-export": "1" }, exportHtml, withoutNativeFormTools, publicPageSecurityHeaders,
    extractListingMoreHrefs, extractListingPageHrefs, listingJsonNextPath, themePreviewExportSize, reportInfo: message => console.info(message),
  } }).then(report => addConsentWarnings({ report, deps: routeDeps }));
}

/** `exportSite` for a folder the owner uploads themselves (Deployment > Static Site). */
export async function exportSiteFolder(options: ExportSiteOptions, optional: Parameters<typeof exportSite>[1] = {}): Promise<ExportReport> {
  return disableServerForms({ report: await exportSite(options, optional) });
}
