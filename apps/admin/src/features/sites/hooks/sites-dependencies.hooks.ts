import type { AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import { sitesApi } from "@/features/sites/api/sites-api";
import type { SitesPort } from "@jini-ai/admin/screens/sites/sites-port.hooks";
import { useSitesSnapshot, type SitesListingScope } from "@jini-ai/admin/screens/sites/use-sites-snapshot.hooks";
import type { UseSitesSnapshotHook } from "@jini-ai/admin/shell/hooks/use-sites-sidebar-nav.hooks";
import type { LocalSitesDeps } from "@jini-ai/admin/screens/sites/use-local-sites.hooks";
import type { SiteConfirmPresentation } from "@jini-ai/admin/screens/sites/use-site-confirm.hooks";
import { useSitesConfig, type SitesConfigController } from "@jini-ai/admin/screens/sites/use-sites-config.hooks";
import { useAsyncAction } from "@jini-ai/ui/panel-kit";
import { startVisibleInterval } from "@jini-ai/ui/visible-interval";
import { describeApiError } from "@/lib/admin-http/request";
import { KEYS, SERVING_CHAT_WARNING_KEY, SITES_RESOURCE, siteWriteErrorKey } from "../rules";

/** The confirmation copy per confirmable local-site action (`useLocalSites` in `@jini-ai/admin`). */
export const LOCAL_SITE_CONFIRM_KEYS = {
  trash: "Move this site to Trash? You can restore it later.",
  delete: "Permanently delete this site and all its data? This cannot be undone.",
  switch: "Switch now? Unsaved changes will be lost.",
  "stop-serving": "Stop {name} and move this address to {target}? {target} restarts here, and anything running on either site stops.",
};
type ConfirmableAction = keyof typeof LOCAL_SITE_CONFIRM_KEYS;

/** Title, confirm label and tone per confirmable action; the body is the controller's own message.
 *  This admin's copy for `useSiteConfirm` (`@jini-ai/admin/screens/sites/use-site-confirm.hooks`). */
export const LOCAL_SITE_CONFIRM_PRESENTATION: Record<ConfirmableAction, SiteConfirmPresentation> = {
  trash: { titleKey: "Move site to Trash?", confirmKey: "Move to Trash", tone: "danger" },
  delete: { titleKey: "Delete site permanently?", confirmKey: "Delete permanently", tone: "danger" },
  switch: { titleKey: "Switch to this site now?", confirmKey: "Switch now", tone: "warning" },
  "stop-serving": { titleKey: "Stop this site?", confirmKey: "Stop", tone: "warning" },
};

/** The site-list cache key and content-refresh resource `useSitesSnapshot` (`@jini-ai/admin`) reads under. */
export const SITES_LISTING: SitesListingScope = { listKey: KEYS.list, resource: SITES_RESOURCE };

/** `useSitesSnapshot` bound to `SITES_LISTING`, for the shell's sites sidebar nav, which passes only
 *  `{ port }`: it must read the same cached list (and refresh subscription) as the Sites screen. */
export const useHostSitesSnapshot: UseSitesSnapshotHook = ({ port }, options) => useSitesSnapshot({ port, listing: SITES_LISTING }, options);

/** This admin's list key, copy keys, write-error rules and interval for `useLocalSites` (`@jini-ai/admin`). */
export const localSitesDeps: LocalSitesDeps = {
  listKey: KEYS.list,
  confirmKeys: LOCAL_SITE_CONFIRM_KEYS,
  servingChatWarningKey: SERVING_CHAT_WARNING_KEY,
  siteWriteErrorKey,
  describeApiError,
  startVisibleInterval,
};

/** This admin's sites settings controller (`useSitesConfig` in `@jini-ai/admin`): the live API
 *  client, the site-list key it invalidates after a write, and the shared `useAsyncAction`. */
export function useHostSitesConfig(_required = {}, _optional = {}): SitesConfigController {
  return useSitesConfig({ port: sitesApi, listKey: KEYS.list, useAsyncActionHook: useAsyncAction });
}

/** The live implementation, as a module-level singleton — matches
 *  `deployment-overview-dependencies.hooks.ts`'s `defaultDeploymentOverviewPort`. */
export const defaultSitesPort: SitesPort = {
  openSite: ({ url }, _optional = {}) => window.location.assign(url),
  manageLocalSite: (input, _optional = {}) => sitesApi.manageLocalSite(input),
  listSites: () => sitesApi.listSites(),
  createSite: (input, _optional = {}) => sitesApi.createSite(input),
  // The shared Sites port also supports hosts that offer service tokens at creation.
  // This admin's create form no longer offers them, so it lists none. When it did, this listed:
  // Installed Agent Plugins that take a pasted access token — the create form's optional
  // "connect now" fields. A given token is checked, then applied on the new site's first start.
  //
  // The removed `use-create-site-plugin-tokens.hooks.ts` owned those fields; its reasons, kept for
  // whoever brings them back: The create form's optional "connect a service now" fields (2026-09-29, owner: "the option of
  // supabase if they have an access token; if not they can create it later").
  // Which services are offered comes from the server (`GET .../system/sites/token-sign-in-plugins`):
  // every installed Agent Plugin that takes a pasted access token, with its own tokens page. Nothing
  // here names a vendor. A token typed here is sent with the create request, checked by the server
  // before the site is made, and applied when the new site first starts. An empty field means "skip":
  // the site is created exactly as before and the person connects later from chat.
  // Tokens live only in this hook's state until the create request is sent, and are cleared after a
  // successful create. Its controller fields: `token` — what is typed in the field right now.
  // `fields` — one field per offered plugin; empty while the list loads or when none are installed.
  // `tokensForCreate` — the non-empty tokens as the create body's `agentPluginTokens`, or `undefined` when none.
  // `displayNames` — display names of the given plugin ids, for the "will connect" line.
  // Its tests (create-site onboarding's optional inline token fields: the pure rules, the
  // `useCreateSitePluginTokens` hook against the fake port, the create call through `useSites`, and
  // the disclosures in `CreateSiteOnboarding`) held that an empty field must leave the create body exactly
  // as it always was. Production cannot provision hosted content databases. Exercise future selectable states through
  // the real selection hook with an injected capability list, rather than changing that boundary.
  listTokenSignInPlugins: async () => ({ plugins: [] }),
  activateSite: ({ name }, _optional = {}) => sitesApi.activateSite({ name }),
};

/** Overrides for {@link createFakeSitesPort} — anything not supplied rejects, so a test that
 *  reaches an operation it did not describe fails loudly instead of silently succeeding. */
interface FakeSitesPortOverrides {
  manageLocalSite?: SitesPort["manageLocalSite"];
  createSite?: SitesPort["createSite"];
  activateSite?: SitesPort["activateSite"];
}

/**
 * An in-memory {@link SitesPort} for tests — resolves a caller-supplied snapshot (or rejects, for
 * the load-error path) instead of a real fetch. Shipped alongside the real binding per this app's
 * "every port gets a fake" rule.
 *
 * @param required.snapshot - The list response, or a thunk for the rejecting/changing-over-time cases.
 * @param overrides - Per-write behavior. Both default to rejecting.
 */
export function createFakeSitesPort(
  { snapshot }: { snapshot: AdminSitesSnapshot | (() => Promise<AdminSitesSnapshot>) },
  overrides: FakeSitesPortOverrides = {},
): SitesPort {
  return {
    manageLocalSite: overrides.manageLocalSite ?? (() => Promise.reject(new Error("manageLocalSite was not expected"))),
    listSites: () => (typeof snapshot === "function" ? snapshot() : Promise.resolve(snapshot)),
    createSite: overrides.createSite ?? (() => Promise.reject(new Error("createSite was not expected"))),
    activateSite: overrides.activateSite ?? (() => Promise.reject(new Error("activateSite was not expected"))),
    // Defaults to no plugins, so tests unrelated to tokens never see fields (no override remains).
    listTokenSignInPlugins: async () => ({ plugins: [] }),
  };
}
