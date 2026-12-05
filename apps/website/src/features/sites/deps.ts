import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";

import {
  duplicateSite as duplicateSiteReal,
  listSites as listSitesReal,
  type DuplicateSiteResult,
  type SiteListEntry,
} from "#src/platform/site-dir/index";
import type { SiteBinding } from "@jini-ai/core/contracts/site/platform-site-dir";

import type { DevRestartPort } from "@jini-ai/core/contracts/site/dev-supervisor-dev-restart";
import type { SitesWorkspace } from "#src/platform/site-dir/index";

import type { ActivateSitePorts, CreateSiteForOwnerPorts } from "./site-admin.js";
import type { WarmSiteActivationPorts } from "./warm-switch.js";

/**
 * @file The exact slice of a composition root's deps bag `sites_duplicate_site`'s handler reads —
 * declared STRUCTURALLY (not `Pick<RouteDeps, ...>`), the same discipline
 * `features/site-inspection/deps.ts`/`features/theme/tool-registrations.ts`'s `ThemeToolDeps`
 * already use, so this module carries no back-edge into the composition root for the `RouteDeps`
 * god type.
 *
 * `listSites`/`duplicateSite` default to the real `platform/site-dir` implementations right here —
 * `features/**` is allowed to import `platform/**` (`.dependency-cruiser.mjs`'s
 * `feature-no-server-or-framework-imports` only forbids `apps/website/src/server`/Express/
 * `apps/admin`). `isSiteSwitcherEnabled` is deliberately NOT defaulted here: its real
 * implementation (`platform/site-dir/site-switcher-enabled.ts`, formerly under
 * `server/runtime/composition/`, which THAT rule forbids a `features/**` module from importing) is
 * supplied from outside. Exactly like
 * `assistant/tool-registrations.ts`'s own `StaticPublishToolDeps.vendorCredentials` (built once in
 * that file, into `enrichedRouteDeps`, because `features/deployments/publish-agent-tools.ts` cannot
 * import `features/vendor-credentials` without closing a module cycle), this domain's
 * `isSiteSwitcherEnabled` is filled in by `assistant/tool-registrations.ts` — the one file already
 * established as "sees both sides" for this exact shape of cross-layer wiring — not resolved here.
 * `tool-registrations.ts`'s handler falls back to `false` (disabled) if it is ever still absent,
 * matching the flag's own documented default-OFF safety posture rather than assuming enabled.
 *
 * Read, duplicate and activation service fields are OPTIONAL, mirroring `server/inbound/admin-http/routes/system/sites.ts`'s
 * own `AdminSitesDeps` read seams (that route's `listSites?`/`isSiteSwitcherEnabled?`
 * fields): a real `RouteDeps` object already satisfies this interface as-is (it already carries
 * `workspaceId`/`authorize`/`siteBinding`; it simply has no `duplicateSite`/`listSites`/
 * `isSiteSwitcherEnabled` keys at all, which is exactly what an optional field allows) — so wiring
 * this domain into the assistant's tool catalog needs no change to how a real `RouteDeps` is
 * constructed. Creation is now an explicit port bound by both composition roots, because its repairs
 * and storage operations must not be constructed by site-dir. A test supplies fakes for the optional fields instead of touching a real filesystem
 * or `sites/`.
 *
 * `siteBinding` is REQUIRED, and there is no `cwd` field: the `sites/` root the tool reads and
 * writes is derived from the served binding alone (`switcherBaseForBinding`), never from
 * `process.cwd()`. A `cwd` default here once made `sites_duplicate_site` look up its source and
 * write its copy in whatever tree the process happened to be standing in (development/todos.md,
 * "The sites route and `sites_duplicate_site` re-derive the site binding from `process.cwd()`").
 */
export interface SitesToolDeps {
  bundledSourceRoot: string;
  tracker?: Tracker;
  workspaceId: string;
  authorize: AuthorizeFn;
  /** Shared home/catalog owner, the same port the Sites HTTP routes accept. Defaults to Node. */
  sitesWorkspace?: SitesWorkspace;
  /** Defaults to the real `site-dir` implementation. Injectable so a test never touches a real
   *  `sites/` directory. */
  listSites?: (optional?: { cwd?: string }) => readonly SiteListEntry[];
  /** Defaults to the real `duplicateSite`. Injectable for the same reason as `listSites`. */
  duplicateSite?: (required: { sourceDir: string; targetDir: string; name?: string }) => Promise<DuplicateSiteResult>;
  /** The composition root binds site creation; tests supply a fake. */
  createSite: CreateSiteForOwnerPorts["createSite"];
  /** Defaults to the real `persistActiveSite` (via `site-admin.ts`). Injectable for `sites_switch_site` tests. */
  persistActiveSite?: ActivateSitePorts["persistActiveSite"];
  readSiteRunning?: ActivateSitePorts["readSiteRunning"];
  /** The `npm run dev` restart channel (`platform/dev-supervisor`). Filled in by
   *  `assistant/tool-registrations.ts`'s `enrichedRouteDeps`; `null`/absent = no supervisor. */
  devRestart?: DevRestartPort | null;
  warmServer?: WarmSiteActivationPorts["warmServer"];
  /** Filled in by `assistant/tool-registrations.ts`'s `enrichedRouteDeps` — see this file's own
   *  header. Falls back to `false` (disabled) if ever absent by the time the handler runs. */
  isSiteSwitcherEnabled?: () => boolean;
  /**
   * The site this process serves. A real `RouteDeps` object already carries this (2026-09-06
   * composition-root fix — see `RouteDeps.siteBinding`'s own doc), so no extra wiring is needed for
   * it to reach here the same way `workspaceId`/`authorize` already do. It is the ONLY source of the
   * `sites/` root this domain acts on — see {@link SiteBinding.switcherCompatible}.
   */
  siteBinding: SiteBinding;
}

/**
 * Resolves `deps`'s `site-dir`-backed optional fields to their real implementations, falling back
 * exactly the way `AdminSitesDeps`'s own `deps.listSites ?? listSitesReal` pattern does.
 *
 * @complexity O(1) — two nullish-coalescing reads, no I/O of its own.
 */
export function resolveSitesDeps(deps: SitesToolDeps) {
  return {
    listSites: deps.listSites ?? listSitesReal,
    duplicateSite: deps.duplicateSite ?? duplicateSiteReal,
  };
}

export type SitesSettingsAction = "config" | "home";
export type SitesLifecycleAction = "start" | "stop" | "trash" | "restore" | "delete";
export interface SiteTrashTarget {
  id: string;
  name: string;
  displayName: string;
  /** Private identity used only to invalidate a parked approval. */
  fingerprint: string;
}

export interface SitesAdminToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  settingsEnabled: () => boolean;
  getConfig(required: Record<string, never>, optional?: { signal?: AbortSignal }): Promise<unknown>;
  validateSettings(required: { action: SitesSettingsAction; input: Record<string, unknown> }): Record<string, unknown>;
  saveSettings(required: { action: SitesSettingsAction; input: Record<string, unknown> }, optional?: { signal?: AbortSignal }): Promise<unknown>;
  lifecycle(required: { action: SitesLifecycleAction; name?: string; id?: string; expected?: SiteTrashTarget }, optional?: { signal?: AbortSignal }): Promise<unknown>;
  readTrashTarget(required: { id: string }): SiteTrashTarget;
}
