/**
 * @file This module's ONE public API, mirroring `features/site-inspection/index.ts`'s own
 * "everything outside this folder imports from here" discipline.
 */

export { sitesAgentToolCatalog } from "./agent-tools.js";

export type { SitesToolDeps } from "./deps.js";

export { contributeSitesTools } from "./tool-registrations.js";

export {
  createSiteForOwner,
  resolveSiteSwitchBase,
  SITE_SWITCH_RESTART_INSTRUCTIONS,
  SITE_SWITCH_RESTARTING_NOTICE,
} from "./site-admin.js";

export {
  createSitePreviewStore,
  sitePreviewRoot,
  SITE_PREVIEW_CONTENT_TYPE,
} from "./site-preview/site-preview-store.js";

export {
  createSitePreviewService,
  type SitePreviewService,
  type SitePreviewTarget,
} from "./site-preview/site-preview-service.js";

export { createSitePreviewCaptureForHost } from "./site-preview/playwright-site-preview-capture.js";

export { contributeSitesListTools, type SitesReadToolDeps as SitesListToolDeps } from "./tool-registrations.js";
export { activateSiteWithWarmServer } from "./warm-switch.js";
