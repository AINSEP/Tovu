import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { AdminTrashedSite } from "@jini-ai/core/contracts/site/admin-sites";
import { sitesAdminMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";
import { approvalToolHandler } from "../../contracts/core/human-confirm.js";
import { requireChatDeleteGrant } from "../../contracts/core/chat-delete-grant.js";
import { createSitesWorkspace } from "#src/platform/site-dir/index";
import { toolMetadata } from '@jini-ai/core/tool-metadata/sites';
import path from "node:path";

import { buildDomainRegistrations, indexCatalogById, optionalBoolean, optionalString, refuseUnexpectedKeys, ToolInputError, requireInputRecord, requireString, withSchemaOnRejection, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolExecutionContext, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { type AuthorizeFn } from "@jini-ai/core/contracts/events";

import type { ToolContributor } from "@jini-ai/core";
import {
  includeServingSite, listSitesForBinding, readPersistedActiveSite, isSiteSwitcherEnabled, switcherBaseForBinding, type ListSitesOptional, type SiteListEntry,
  InitDirNotEmptyError,
  SiteDirInvalidError,
  ValidationError,
  SITE_NAME_PATTERN,
} from "#src/platform/site-dir/index";
import type { SiteBinding } from "@jini-ai/core/contracts/site/platform-site-dir";

import { SITES_WRITE_PERMISSION, sitesAdminCatalog, sitesAgentToolCatalog, sitesReadAgentToolCatalog } from "./agent-tools.js";
import { resolveSitesDeps, type SitesAdminToolDeps, type SitesLifecycleAction, type SitesSettingsAction, type SitesToolDeps } from "./deps.js";
import { createSiteForOwner, resolveSiteSwitchBase, type SiteAdminRefusal, type SiteAdminRefusalCode } from "./site-admin.js";
import { activateSiteWithWarmServer } from "./warm-switch.js";

/**
 * @file Maps the Sites catalog onto `duplicateSite()` and `site-admin.ts`'s `createSiteForOwner` /
 * `activateSite`, as `ToolRegistration`s. The entire catalog
 * is wired — there is no `unwiredToolIds` set here, which means any future catalog entry added
 * without a handler is a build failure.
 *
 * ---------------------------------------------------------------------------
 * Authorization AND capability-flag shape
 * ---------------------------------------------------------------------------
 * Two independent gates, in the SAME order `server/inbound/admin-http/routes/system/sites.ts`
 * checks them for Create/Activate, and for the same reason that route gives: the capability flag
 * is a deployment-wide switch independent of the caller's own permissions, so it is checked BEFORE
 * spending a `requireToolPermission` call on an operation that will be refused either way.
 *
 * `sourceName`/`targetName` are folder names, never filesystem paths — validated here against the
 * SAME `SITE_NAME_PATTERN` `site-registry.ts`'s own `createSite` uses (lowercase/digits/dashes
 * only), which is what makes a caller-supplied name safe to `path.join` under `sites/` at all (no
 * `.`/`/` is even expressible in that character class, so nothing can resolve outside `sitesRoot`).
 * This validation happens here, not inside `duplicateSite` itself, because `duplicateSite` takes
 * already-resolved absolute directories (the same trust model `initSite` uses) — turning a
 * caller-supplied NAME into a safe PATH is this tool layer's own job, exactly like `createSite`'s
 * HTTP route already does for the identical reason.
 */

const CATALOG_BY_ID = indexCatalogById({ catalog: sitesAgentToolCatalog });

/**
 * This wiring layer's OWN risk classification, authored from what the handler below actually does
 * — independent of the catalog's `sideEffects` declaration, which `assertToolIsWirable` refuses to
 * let drift from this map.
 */
export const sitesDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  // -> duplicateSite(): creates a new sites/<targetName>/ directory, copies uploads/themes/etc.,
  //    and writes a new content.db + config.json + .site-meta.json. A real, disk-affecting write.
  ["sites_duplicate_site", "mutates-durable-state"],
  // -> createSiteForOwner(): initSite writes a new sites/<name>/ directory, database and config.
  ["sites_create_site", "mutates-durable-state"],
  // -> activateSite(): rewrites TOVU_SITE in the switcher tree's .env (the next boot's site).
  ["sites_switch_site", "mutates-durable-state"],
]);

/** Raised for a bad `sourceName`/`targetName`/`displayName` shape, so `isShapeRejection` can
 *  decorate the rejection with the published schema — a named class rather than a bare `Error`,
 *  the same convention `features/site-inspection/tool-registrations.ts`'s own
 *  `SiteInspectionInputError` and `features/theme/tool-registrations.ts`'s `ThemeNotFoundError`
 *  already use. */
class SitesInputError extends Error {
  constructor({ message }: { message: string }) {
    super(message);
    this.name = "SitesInputError";
  }
}

/** Raised when `sourceName` names no real, registered site — a DIFFERENT `sourceName` argument
 *  would fix this, so it is classified as a shape rejection alongside `SitesInputError`. */
class SourceSiteNotFoundError extends Error {
  constructor({ sourceName }: { sourceName: string }) {
    super(`sourceName '${sourceName}' does not name a real site under sites/`);
    this.name = "SourceSiteNotFoundError";
  }
}

/** Raised when this deployment has site switching disabled. NOT a shape rejection — retrying with
 *  a different `sourceName`/`targetName` cannot fix it, so `isShapeRejection` deliberately excludes
 *  it (mirrors `PublishedPageTimeoutError`'s own "a real fault; do not retry" classification). */
class SiteSwitchingDisabledError extends Error {
  constructor() {
    super("site switching is disabled on this deployment — sites_duplicate_site is unavailable");
    this.name = "SiteSwitchingDisabledError";
  }
}

/**
 * Raised when this boot's `siteBinding.switcherCompatible` is `false` (an install-dir boot, `tovu
 * serve <dir>` — 2026-09-06 composition-root fix). NOT a shape rejection for the same reason
 * {@link SiteSwitchingDisabledError} isn't: no `sourceName`/`targetName` retry can fix a structural
 * fact about which `sites/` root this process was even started against. Same HTTP-layer
 * classification `sites.ts`'s `sendSiteBindingNotSwitchable` gives the identical case.
 */
class SiteBindingNotSwitchableError extends Error {
  constructor() {
    super(
      "this server was started against a specific site directory (tovu serve <dir>) with no related sites/ folder to manage — sites_duplicate_site is unavailable"
    );
    this.name = "SiteBindingNotSwitchableError";
  }
}

/** A refusal from `site-admin.ts`, carried to the model with its machine-readable `code`. */
class SiteAdminRefusalError extends Error {
  readonly code: SiteAdminRefusalCode;
  constructor(refusal: SiteAdminRefusal) {
    super(refusal.error);
    this.name = "SiteAdminRefusalError";
    this.code = refusal.code;
  }
}

/** The `site-admin.ts` refusals a different `name` would fix — worth publishing the schema back. */
const SHAPE_REFUSAL_CODES: ReadonlySet<SiteAdminRefusalCode> = new Set(["VALIDATION_ERROR", "SITE_ALREADY_EXISTS", "SITE_NOT_FOUND"]);

/** Every error class a DIFFERENT input would fix — the three domain errors `duplicateSite()`
 *  itself can throw for a bad name or an occupied target all name exactly the argument a retry
 *  should change, same as this file's own two local input errors. */
const SHAPE_REJECTION_CLASSES = [
  SitesInputError,
  SourceSiteNotFoundError,
  ValidationError,
  InitDirNotEmptyError,
  SiteDirInvalidError,
] as const;

/** Worth publishing the tool's schema back with — see {@link SHAPE_REJECTION_CLASSES}'s own doc. */
function isShapeRejection({ error }: { error: unknown }, _optional = {}): boolean {
  if (error instanceof SiteAdminRefusalError) return SHAPE_REFUSAL_CODES.has(error.code);
  return SHAPE_REJECTION_CLASSES.some((errorClass) => error instanceof errorClass);
}

/** Runs the shared flag + binding gate, then the permission check — the same order the admin
 *  routes use — and returns the served tree's base. Throws the gate's refusal as-is. */
async function gateSiteSwitchWrite({ routeDeps, switcherEnabled, principalId }: { routeDeps: SitesToolDeps; switcherEnabled: boolean; principalId: string }, { refusalError = ({ refusal }) => new SiteAdminRefusalError(refusal) }: { refusalError?: (required: { refusal: SiteAdminRefusal }) => Error } = {}): Promise<string> {
  const gate = resolveSiteSwitchBase({ binding: routeDeps.siteBinding, switchingEnabled: switcherEnabled });
  if (!gate.ok) throw refusalError({ refusal: gate });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId, permission: SITES_WRITE_PERMISSION }, { entityType: "site-registry" });
  return gate.switcherBase;
}

/** Unwraps a `site-admin.ts` outcome: the success value, or its refusal thrown. */
function orThrowRefusal<T extends { ok: true }>({ outcome }: { outcome: T | SiteAdminRefusal }, _optional = {}): T {
  if (!outcome.ok) throw new SiteAdminRefusalError(outcome);
  return outcome;
}

/** Validates one folder-name argument against `SITE_NAME_PATTERN` — the one check that makes it
 *  safe to `path.join` under `sites/` at all. @complexity O(1); cyclomatic 2. */
function requireSiteFolderName({ input, field }: { input: Record<string, unknown>; field: string }, _optional = {}): string {
  const value = requireString({ input: input, key: field });
  if (!SITE_NAME_PATTERN.test(value)) {
    throw new SitesInputError({ message: `${field} must be 1..100 lowercase letters, digits, and dashes (got '${value}')` });
  }
  return value;
}

async function duplicateSiteTool(required: { routeDeps: SitesToolDeps; switcherEnabled: boolean; ctx: ToolExecutionContext }, _optional = {}): Promise<unknown> {
  const { routeDeps, switcherEnabled, ctx } = required;
  const input = requireInputRecord({ input: ctx.input });
  const sourceName = requireSiteFolderName({ input, field: "sourceName" });
  const targetName = requireSiteFolderName({ input, field: "targetName" });
  const displayName = optionalString({ input: input, key: "displayName" });

  // Duplicate keeps its established refusal names while sharing flag, binding and permission order.
  const switcherBase = await gateSiteSwitchWrite({ routeDeps, switcherEnabled, principalId: ctx.principal.id }, {
    refusalError: ({ refusal }) => refusal.code === "SITE_SWITCHING_DISABLED" ? new SiteSwitchingDisabledError() : new SiteBindingNotSwitchableError(),
  });
  const resolved = resolveSitesDeps(routeDeps);

  return withSchemaOnRejection({ toolId: "sites_duplicate_site", catalog: CATALOG_BY_ID, isShapeRejection, fn: async () => {
    // The source lookup is rooted at the SERVED tree (`switcherBase`), never `process.cwd()` —
    // see `deps.ts`'s header for the wrong-tree copy the cwd default caused. home/home2 place
    // new copies in the shared home, which can differ from this legacy discovery root.
    const source = resolved.listSites({ cwd: switcherBase }).find((site) => site.name === sourceName);
    if (!source) {
      throw new SourceSiteNotFoundError({ sourceName });
    }

    const workspace = routeDeps.sitesWorkspace ?? createSitesWorkspace({}, { cwd: switcherBase });
    const targetDir = path.join(workspace.home({}), targetName);
    ctx.signal.throwIfAborted();
    const result = await resolved.duplicateSite({ sourceDir: source.dir, targetDir, name: displayName });
    workspace.registry({}).merge({ entries: [{ id: result.siteId, name: displayName ?? targetName, path: result.dir, createdBy: "Web", lastOpened: null }] });
    return { name: targetName, dir: result.dir, siteId: result.siteId, sourceName };
  } });
}

export function buildSitesRegistrations(routeDeps: SitesToolDeps): ToolRegistration[] {
  // Falls back to `false` (disabled) rather than assuming enabled — matches
  // `isSiteSwitcherEnabled`'s own documented default-OFF safety posture. See `deps.ts`'s own
  // header for why this field is read directly off `routeDeps` rather than resolved in `deps.ts`.
  const switcherEnabled = routeDeps.isSiteSwitcherEnabled?.() ?? false;

  const handlers: Record<string, ToolHandler> = {
    sites_duplicate_site: (ctx) => duplicateSiteTool({ routeDeps, switcherEnabled, ctx }),
    sites_create_site: async (ctx) => {
      const name = requireSiteFolderName({ input: requireInputRecord({ input: ctx.input }), field: "name" });
      const switcherBase = await gateSiteSwitchWrite({ routeDeps, switcherEnabled, principalId: ctx.principal.id });
      return withSchemaOnRejection({ toolId: "sites_create_site", catalog: CATALOG_BY_ID, isShapeRejection, fn: async () => {
        // No access tokens from chat: a pasted token would sit in the transcript. The admin Create form takes them.
        ctx.signal.throwIfAborted();
        const created = orThrowRefusal({ outcome: await createSiteForOwner({ workspaceId: routeDeps.workspaceId, switcherBase, name, actorId: ctx.principal.id, source: "assistant" }, { createSite: routeDeps.createSite, tracker: routeDeps.tracker, bundledSourceRoot: routeDeps.bundledSourceRoot }) });
        return created.site;
      } });
    },

    sites_switch_site: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      const name = requireSiteFolderName({ input, field: "name" });
      const restartNow = optionalBoolean({ input, key: "restartNow" }) ?? true;
      const switcherBase = await gateSiteSwitchWrite({ routeDeps, switcherEnabled, principalId: ctx.principal.id });
      return withSchemaOnRejection({ toolId: "sites_switch_site", catalog: CATALOG_BY_ID, isShapeRejection, fn: async () => {
        const { ok: _ok, ...activated } = orThrowRefusal({ outcome: await activateSiteWithWarmServer(
          { switcherBase, name, currentSiteName: routeDeps.siteBinding.name, restartNow, dirOverridden: routeDeps.siteBinding.dirOverridden },
          { listSites: routeDeps.listSites, persistActiveSite: routeDeps.persistActiveSite, devRestart: routeDeps.devRestart, warmServer: routeDeps.warmServer,
            readSiteRunning: routeDeps.readSiteRunning, workspace: routeDeps.sitesWorkspace },
        ) });
        return activated;
      } });
    },
  };

  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "sites",
    catalogModule: "features/sites/agent-tools.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: sitesDerivedRisk,
  });
}

/**
 * Contributes the Sites domain's AI tools to the assistant's catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`, not by importing this
 * module. Same seam every other converted domain uses; this module never imports `server/` (see
 * `deps.ts`'s own header for the one field that would have required it, and how that is avoided).
 */
export function contributeSitesTools(): ToolContributor<SitesToolDeps, unknown> {
  return {
    domain: "sites",
    build: buildSitesRegistrations,
    risk: sitesDerivedRisk,
  };
}

/** Trash entries one `sites_list` answer carries. The host reads one more, so the answer can say when some were left out. */
export const TOOL_TRASH_LIMIT = 50;
const TRASH_MORE_NOTE = `Only ${TOOL_TRASH_LIMIT} Trash entries are listed here. The Sites screen in the admin lists all of them.`;

function withTrash<T extends object>({ listed, trash }: { listed: T; trash: readonly AdminTrashedSite[] | undefined }) {
  if (trash === undefined) return listed;
  if (trash.length <= TOOL_TRASH_LIMIT) return { ...listed, trash };
  return { ...listed, trash: trash.slice(0, TOOL_TRASH_LIMIT), trashMore: TRASH_MORE_NOTE };
}

/** The boot binding is supplied by composition, never re-derived from current environment. */
export interface SitesReadToolDeps { workspaceId: string; authorize: AuthorizeFn; siteBinding: SiteBinding; listSites?: (optional?: ListSitesOptional) => readonly SiteListEntry[]; readPersistedActiveSite?: (optional?: { cwd?: string }) => string | null; isSiteSwitcherEnabled?: () => boolean; listTrashForTools?: () => readonly AdminTrashedSite[] | undefined; }

/** Independently derived from the service calls below. */
export const sitesReadDerivedRisk: DerivedRiskByToolId = new Map([
  // listSites + includeServingSite + readPersistedActiveSite + capability flag: reads only.
  ["sites_list", "none"],
  ["sites_get_site", "none"],
]);
/**
 * Builds the handler with injectable admin-service dependencies.
 * @param deps - Workspace, authorization and service ports.
 * @param _optional - Reserved host options.
 * @returns List and get registrations; readOnly follows the independently checked risk.
 * @throws Authorization and service failures propagate; a missing named site is ToolInputError.
 * @complexity O(1) wiring; handler cost follows the wrapped service.
 */
export function buildSitesReadRegistrations(deps: SitesReadToolDeps, _optional: Record<string, never> = {}): ToolRegistration[] {
  const listSites = async (ctx: ToolExecutionContext) => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "system.read" }, { entityType: "site-registry" });
    // Rooted at the served binding, never `process.cwd()` — see `switcherBaseForBinding`'s doc.
    const binding = deps.siteBinding;
    const switcherBase = switcherBaseForBinding(binding);
    const sites = includeServingSite({ sites: listSitesForBinding({ binding }, { listSites: deps.listSites }), binding });
    const serving = sites.find(site => site.dir === binding.dir);
    return { switchingEnabled: (deps.isSiteSwitcherEnabled ?? isSiteSwitcherEnabled)(), sites,
      currentSite: { ...binding, listed: serving?.registration === "registered" },
      persistedSiteName: switcherBase === null ? null : (deps.readPersistedActiveSite ?? readPersistedActiveSite)({ cwd: switcherBase }) };
  };
  const handlers: Record<string, ToolHandler> = { sites_list: async ctx => {
    const listed = await listSites(ctx);
    return withTrash({ listed, trash: deps.listTrashForTools?.() });
  } };
  /** A list is complete locally, so filtering its card is an authoritative single-site read. */
  handlers.sites_get_site = async ctx => {
    const name = requireString({ input: requireInputRecord({ input: ctx.input }), key: "name" });
    const listed = await listSites({ ...ctx, input: {} });
    const sites = listed.sites.filter(site => site.name === name);
    if (!sites.length) throw new ToolInputError({ message: `site '${name}' was not found — call content_read.site without name to list valid sites` });
    return { ...listed, sites };
  };
  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "sites-list", catalogModule: "features/sites/agent-tools.ts",
    catalog: indexCatalogById({ catalog: sitesReadAgentToolCatalog }), derivedRisk: sitesReadDerivedRisk,
    handlers,
  });
}
/** Installs this distinct domain without replacing its existing sibling tools. */
export function contributeSitesListTools(): ToolContributor<SitesReadToolDeps, unknown> {
  return { domain: "sites-list", build: deps => buildSitesReadRegistrations(deps), risk: sitesReadDerivedRisk };
}

const UPDATE_CONFIG = "sites_update_config";
const SET_HOME = "sites_set_home";
const DELETE_TRASH = "sites_delete_trashed_site";

export const sitesAdminDerivedRisk: DerivedRiskByToolId = new Map([
  ["sites_get_config", "none"],
  [UPDATE_CONFIG, "mutates-durable-state"], [SET_HOME, "mutates-durable-state"],
  ["sites_start_site", "mutates-durable-state"], ["sites_stop_site", "mutates-durable-state"],
  ["sites_trash_site", "mutates-durable-state"], ["sites_restore_site", "mutates-durable-state"],
  [DELETE_TRASH, "deletes-durable-state"],
]);

function requireSitesAdminPermission({ deps, ctx, permission }: { deps: SitesAdminToolDeps; ctx: ToolExecutionContext; permission: string }, _optional = {}): Promise<void> {
  return requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
    principalId: ctx.principal.id, permission }, { entityType: "site-registry" });
}

async function admitSettings({ deps, ctx, permission }: { deps: SitesAdminToolDeps; ctx: ToolExecutionContext; permission: string }, _optional = {}): Promise<void> {
  if (!deps.settingsEnabled()) throw new ToolInputError({ message: "Local sites management is disabled." });
  await requireSitesAdminPermission({ deps, ctx, permission });
}

function settingsConfirmation({ action, prepared }: { action: SitesSettingsAction; prepared: Record<string, unknown> }, _optional = {}): HumanConfirmSpec {
  const home = action === "home";
  return {
    toolId: home ? SET_HOME : UPDATE_CONFIG, errorCode: "SITES_SETTINGS",
    title: home ? "Change the local Sites home?" : "Change local Sites settings?",
    description: "These settings change where the host can discover or create local sites.",
    details: Object.entries(prepared).map(([label, value]) => ({ label, value: JSON.stringify(value) ?? "" })),
    confirmLabel: "Save Sites settings",
  };
}

function settingsHandler({ deps, surfaces, action }: { deps: SitesAdminToolDeps; surfaces: ChatDeleteSurfaceDeps; action: SitesSettingsAction }, _optional = {}): ToolHandler {
  const home = action === "home";
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      await admitSettings({ deps, ctx, permission: SITES_WRITE_PERMISSION });
      const input = structuredClone(requireInputRecord({ input: ctx.input }));
      refuseUnexpectedKeys({ input, allowed: home ? ["path"] : ["sitesHome", "siteRoots", "databases"] });
      if (!Object.keys(input).length) throw new ToolInputError({ message: "Provide the Sites settings to change." });
      return deps.validateSettings({ action, input });
    },
    describe: ({ prepared }) => settingsConfirmation({ action, prepared }),
    run: async ({ ctx, prepared }) => {
      await admitSettings({ deps, ctx, permission: SITES_WRITE_PERMISSION });
      ctx.signal.throwIfAborted();
      return deps.saveSettings({ action, input: prepared }, { signal: ctx.signal });
    },
  }, { flag: "saved" });
}

function lifecycleHandler({ deps, action }: { deps: SitesAdminToolDeps; action: Exclude<SitesLifecycleAction, "delete"> }, _optional = {}): ToolHandler {
  const key = action === "restore" ? "id" : "name";
  return async ctx => {
    const input = requireInputRecord({ input: ctx.input });
    refuseUnexpectedKeys({ input, allowed: [key] });
    const value = requireString({ input, key });
    await requireSitesAdminPermission({ deps, ctx, permission: SITES_WRITE_PERMISSION });
    ctx.signal.throwIfAborted();
    return deps.lifecycle({ action, [key]: value }, { signal: ctx.signal });
  };
}

function purgeSiteHandler({ deps, surfaces }: { deps: SitesAdminToolDeps; surfaces: ChatDeleteSurfaceDeps }, _optional = {}): ToolHandler {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const input = requireInputRecord({ input: ctx.input });
      refuseUnexpectedKeys({ input, allowed: ["id"] });
      const id = requireString({ input, key: "id" });
      await requireSitesAdminPermission({ deps, ctx, permission: SITES_WRITE_PERMISSION });
      await requireChatDeleteGrant({ surfaces, toolId: DELETE_TRASH, principalId: ctx.principal.id });
      return deps.readTrashTarget({ id });
    },
    describe: ({ prepared }) => ({
      toolId: DELETE_TRASH, errorCode: "PERMANENT_DELETE", title: "Permanently delete this local site?",
      details: [{ label: "Site", value: prepared.displayName }, { label: "Folder", value: prepared.name }, { label: "Trash ID", value: prepared.id }],
      warning: "This deletes the site folder and its unshared databases. It cannot be undone.",
      danger: true, confirmLabel: "Permanently delete site",
    }),
    run: async ({ ctx, prepared }) => {
      await requireSitesAdminPermission({ deps, ctx, permission: SITES_WRITE_PERMISSION });
      ctx.signal.throwIfAborted();
      await deps.lifecycle({ action: "delete", id: prepared.id, expected: prepared }, { signal: ctx.signal });
      return { removed: true, id: prepared.id };
    },
  }, { flag: "removed" });
}

export function buildSitesAdminRegistrations(
  { deps, surfaces }: { deps: SitesAdminToolDeps; surfaces: ChatDeleteSurfaceDeps },
  _optional = {},
): ToolRegistration[] {
  return buildDomainRegistrations({ domain: "sites-admin", catalogModule: "features/sites/agent-tools.ts", metadata: sitesAdminMetadata,
    catalog: indexCatalogById({ catalog: sitesAdminCatalog }), derivedRisk: sitesAdminDerivedRisk,
    handlers: {
      sites_get_config: async ctx => {
        refuseUnexpectedKeys({ input: requireInputRecord({ input: ctx.input ?? {} }), allowed: [] });
        await admitSettings({ deps, ctx, permission: "system.read" });
        return deps.getConfig({}, { signal: ctx.signal });
      },
      [UPDATE_CONFIG]: settingsHandler({ deps, surfaces, action: "config" }),
      [SET_HOME]: settingsHandler({ deps, surfaces, action: "home" }),
      sites_start_site: lifecycleHandler({ deps, action: "start" }),
      sites_stop_site: lifecycleHandler({ deps, action: "stop" }),
      sites_trash_site: lifecycleHandler({ deps, action: "trash" }),
      sites_restore_site: lifecycleHandler({ deps, action: "restore" }),
      [DELETE_TRASH]: purgeSiteHandler({ deps, surfaces }),
    },
  });
}
