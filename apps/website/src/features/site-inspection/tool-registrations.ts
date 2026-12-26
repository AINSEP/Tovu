import { bindSiteInspectionTools } from "@jini-ai/cms/site-inspection/tool-bindings";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { EgressRefusedError, type HttpClientPort } from "#src/platform/http/index";
import { readPageBodyOptions } from "@jini-ai/diagnostics/web-evidence/page-body";
import { fetchLiveUrl, listKnownLiveOrigins, type LiveOriginPolicy } from "@jini-ai/diagnostics/web-evidence/live-url";
import { SITE_INSPECTION_READ_PERMISSION, siteInspectionAgentToolCatalog } from "#src/features/site-inspection/catalog-host";
import { toSiteCapabilitiesDeps, toSiteProfileDeps, type SiteInspectionToolDeps } from "./deps.js";
import { SameOriginPathError as PublishedPagePathError } from "@jini-ai/diagnostics/web-evidence";
import { fetchPublishedPage } from "@jini-ai/diagnostics/web-evidence/published-page";
import { trackFetch } from "@jini-ai/diagnostics/observability";

class NoLiveAddress extends Error {}

async function fetchLiveUrlForTool({ deps, input }: Parameters<typeof fetchLiveUrl>[0]): Promise<unknown> {
  try {
    return await fetchLiveUrl({
      input,
      deps: {
        ...deps,
        listKnownOrigins: async () => {
          const origins = await deps.listKnownOrigins();
          // Keep address discovery within the fetch deadline. An unpublished site can still
          // be inspected locally, so an empty result needs guidance instead of a failed call.
          if (origins.length === 0 && input.origin === undefined) throw new NoLiveAddress();
          return origins;
        },
      },
    });
  } catch (error) {
    if (!(error instanceof NoLiveAddress)) throw error;
    return {
      ok: false, status: "no_live_address",
      message: "This site has no known live address. Use fetch_published_page to check the local render.",
    };
  }
}

export const { buildSiteInspectionRegistrations, contributeSiteInspectionTools } = bindSiteInspectionTools<SiteInspectionToolDeps, { httpClient: HttpClientPort } & LiveOriginPolicy>({
  resolveDeps: ({ routeDeps }) => ({ workspaceId: routeDeps.workspaceId, authorize: routeDeps.authorize, catalog: siteInspectionAgentToolCatalog, readPermission: SITE_INSPECTION_READ_PERMISSION,
    reservedSegments: RESERVED_SEGMENTS, trackFetch, publishedPageDeps: () => routeDeps,
    toSiteProfileDeps: () => toSiteProfileDeps(routeDeps), toSiteCapabilitiesDeps: () => toSiteCapabilitiesDeps(routeDeps),
    readPageBodyOptions, fetchLiveUrl: (deps, input) => fetchLiveUrlForTool({ deps, input }), fetchPublishedPage, isEgressRefusal: (error): error is EgressRefusedError => error instanceof EgressRefusedError,
    isPublishedPagePathError: error => error instanceof PublishedPagePathError,
  }),
  resolveLiveDeps: ({ routeDeps, live }) => ({
    httpClient: live.httpClient,
    listKnownOrigins: () => listKnownLiveOrigins({ ...routeDeps, selectConnectedDestination: live.selectConnectedDestination }),
    observeFetch: event => console.info(JSON.stringify({
      timestamp: new Date().toISOString(), level: "info", service: "site-inspection",
      message: "fetch_live_url", context: event,
    })),
  }),
}, {});
