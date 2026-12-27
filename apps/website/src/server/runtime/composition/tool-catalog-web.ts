/**
 * @file The assistant's web read tools — `web_fetch_page` and `web_screenshot_page` — bound to the
 * host's guarded HTTP clients, browser pool and capture storage. Split out of
 * `tool-catalog-manifest.ts`, whose `installFirstPartyToolContributors` installs them.
 */
import { createSystemClock } from "@jini-ai/platform/system";
import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { WEB_FETCH_PER_HOST } from "#src/features/web/policy";
import { WEB_READ_PERMISSION, webAgentToolCatalog } from "#src/features/web/agent-tools";
import { fetchWebPage } from "#src/features/web/web-page";
import type { WebFetchPorts } from "#src/features/web/web-page";
import { readPageBodyOptions, shapePageBody } from "@jini-ai/observability/web-evidence/page-body";
import { webScreenshotAgentToolCatalog, WEB_SCREENSHOT_PERMISSION } from "#src/features/web-screenshot/catalog-host";
import { createWebScreenshotService, readWebScreenshotInput, CAPTURE_LIMITS, PageCaptureError } from "@jini-ai/integrations/web-screenshot/web-screenshot";
import { SharpImageTransformer } from "@jini-ai/cms/media/node";
import type { AssistantToolContributions } from "#src/assistant/tool-registrations";
import { createDraftCaptureOpener } from "#src/server/runtime/composition/draft-capture";
import type { createDefaultHttpClient } from "#src/platform/http/client";
import type { EgressPolicy } from "@jini-ai/core/contracts/runtime";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { WEB_FETCH_EGRESS_POLICY, WEB_SCREENSHOT_EGRESS_POLICY, createSiteWebFetchEgressPolicy } from "#src/platform/http/egress-policies";
import { createPublicBrowserPool } from "./public-browser-pool.js";
import { renderPublicPage } from "@jini-ai/observability/web-evidence/playwright";
import { contributeWebTools } from "@jini-ai/platform/web/tool-registrations";
import { htmlToMarkdown } from "@jini-ai/platform/web";
import { contributeWebScreenshotTools } from "@jini-ai/observability/web-evidence/web-screenshot/tool-registrations";
import { importPlaywrightChromium } from "#src/platform/headless-browser/playwright-loader";
import { createPageCaptureForHost } from "@jini-ai/integrations/web-screenshot/desktop-page-capture";
import { createScreenshotTileEncoder } from "@jini-ai/integrations/web-screenshot/screenshot-image";
import { captureRootFor, createCaptureFileWriter } from "@jini-ai/integrations/web-screenshot/capture-files";
import { captureWriterFence } from "./modules/screenshot-storage.js";
import { createPlaywrightPageCapture } from "@jini-ai/observability/web-evidence/playwright-page-capture";
import { desktopRenderForHost } from "#src/platform/headless-browser/desktop-render";
import { RenderServiceError } from "@jini-ai/desktop-host";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";

/** Register both web read tools on `contributions`, each through its own guarded egress policy. */
export function installWebReadTools(contributions: AssistantToolContributions, { createHttpClient, observability }: { createHttpClient: typeof createDefaultHttpClient; observability?: ObservabilityPort }) {

  // `web_fetch_page` (2026-10-08): reads any PUBLIC page for every assistant path (daemon CLIs and
  // BYOK alike), through its own guarded client — every redirect hop is re-checked for private addresses.
  const publicBrowserPool = createPublicBrowserPool();
  // One composition for raw and rendered reads; both use the selected site's same egress boundary.
  const webPortsForPolicy = ({ policy }: { policy: EgressPolicy }, _options = {}): Pick<WebFetchPorts, "httpClient" | "htmlToMarkdown" | "renderPage"> => {
    const renderedClient = createHttpClient({ policy: { ...policy, maxRedirects: 0 } }, { observability });
    return {
      httpClient: createHttpClient({ policy }, { observability }), htmlToMarkdown,
      // Resolve Playwright in the host; Jini is also consumed through published npm packages.
      renderPage: ({ input }, optional = {}) => renderPublicPage({ input, httpClient: { send: ({ request }) => renderedClient.send(request) } }, {
        ...optional, browserPool: publicBrowserPool,
      }),
    };
  };
  const clock = createSystemClock();
  contributions.contributors.register({ contribution: contributeWebTools<WebFetchPorts>({ ports: {
    ...webPortsForPolicy({ policy: WEB_FETCH_EGRESS_POLICY }),
    nowMs: () => clock.nowMs(),
    rateLimiter: createRateLimiter({ profile: WEB_FETCH_PER_HOST, clock }),
    observeFetch: event => console.info(JSON.stringify({ timestamp: new Date().toISOString(), level: "info", service: "web", message: "web_fetch_page", context: event })),
  }, host: { catalog: webAgentToolCatalog, permission: WEB_READ_PERMISSION, fetchPage: fetchWebPage, readPageBodyOptions, shapePageBody, catalogModule: "features/web/agent-tools.ts" } }, {
    portsForSite: ({ deps }) => {
      // Resolve after site selection: one contributor serves multiple sites and must never
      // accumulate their origins into a process-wide localhost/port allowlist.
      return webPortsForPolicy({ policy: createSiteWebFetchEgressPolicy({ origin: deps.derivedPublicOrigin }) });
    },
  }) });
  // `web_screenshot_page`: SEEING a public page (or this site's own render, through the same per-call
  // loopback server `fetch_published_page` uses) for visual parity. Every request the headless page
  // makes is fetched through this guarded client; Chromium launches on the first call, not here.
  contributions.contributors.register({ contribution: contributeWebScreenshotTools(
    { service: createWebScreenshotService({ ports: {
      capture: createPageCaptureForHost({
        playwright: createPlaywrightPageCapture({ httpClient: createHttpClient({ policy: WEB_SCREENSHOT_EGRESS_POLICY }, { observability }), limits: CAPTURE_LIMITS, importPlaywrightChromium,
          createCaptureError: fields => new PageCaptureError(fields), isCaptureTimeout: ({ error }) => error instanceof PageCaptureError && error.kind === "timeout" }, { browserPool: publicBrowserPool, allowUnsandboxed: true, reporter: processIncidentReporter }),
        nativeCapture: desktopRenderForHost({ env: process.env }),
        isRenderServiceError: (error): error is RenderServiceError => error instanceof RenderServiceError,
      }),
      encodeTiles: createScreenshotTileEncoder({ imageCodec: new SharpImageTransformer() }),
      nowMs: () => Date.now(),
      observe: (event) => console.info(JSON.stringify({ timestamp: new Date().toISOString(), level: "info", service: "web-screenshot", message: "web_screenshot_page", context: event })),
    } }), catalog: webScreenshotAgentToolCatalog, permission: WEB_SCREENSHOT_PERMISSION, readInput: readWebScreenshotInput },
    {
      // `themeId` renders an unactivated theme copy through a `createSiteApp({ themeId })` app.
      // The registry deps type omits some route deps the draft renderer reads; the object is the full `RouteDeps`.
      openOwnSiteFor: (routeDeps) => createDraftCaptureOpener(routeDeps as unknown as Parameters<typeof createDraftCaptureOpener>[0]),
      // Resolved per call, not at build time: `siteBinding` is read only when a capture is saved,
      // so building the registry never depends on it (same rule as `features/sites/tool-registrations.ts`).
      saveCaptureFilesFor: (routeDeps) => (request) => createCaptureFileWriter({ rootDir: captureRootFor({ siteDir: routeDeps.siteBinding.dir }), lock: captureWriterFence })(request),
    },
  ) });
}
