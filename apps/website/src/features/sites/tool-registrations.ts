import { createSitesWorkspace } from "#src/platform/site-dir/index";
import { toolMetadata } from '#src/contracts/core/tool-metadata/sites';
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import { credentialText } from "@tovu/contracts/credential-copy";
import { resolveOperatorLocale } from "@jini-ai/core/operator-locale";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { listNewSiteAgentPluginTokenSignInPlugins } from "../agent-plugins/new-site-agent-plugin-tokens.js";
import { collectSiteCredentials } from "./create-site-credentials-card.js";
import { sitesToolCopy } from "./tool-copy.js";
import path from "node:path";

import { buildDomainRegistrations, indexCatalogById, optionalBoolean, optionalString, ToolInputError, requireInputRecord, requireString, withSchemaOnRejection, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolExecutionContext, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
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

import { SITES_WRITE_PERMISSION, sitesAgentToolCatalog, sitesReadAgentToolCatalog } from "./agent-tools.js";
import { resolveSitesDeps, type SitesToolDeps } from "./deps.js";
import { createSiteForOwner, resolveSiteSwitchBase, type CreateSiteForOwnerPorts, type SiteAdminRefusal, type SiteAdminRefusalCode } from "./site-admin.js";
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

export type { SitesToolDeps } from "./deps.js";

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
async function gateSiteSwitchWrite({ routeDeps, switcherEnabled, principalId }: { routeDeps: SitesToolDeps; switcherEnabled: boolean; principalId: string }, _optional = {}): Promise<string> {
  const gate = resolveSiteSwitchBase({ binding: routeDeps.siteBinding, switchingEnabled: switcherEnabled });
  if (!gate.ok) throw new SiteAdminRefusalError(gate);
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

  if (!switcherEnabled) {
    throw new SiteSwitchingDisabledError();
  }
  // Same "deployment-wide, independent of the caller's own permissions" ordering the flag check
  // immediately above already follows — checked before spending a requireToolPermission call on
  // an operation this boot cannot fulfill regardless of who is asking.
  // Resolved per call, not at build time: `siteBinding` is read only when the tool actually runs,
  // the same way `list-tool.ts` reads it, so assembling the catalog never depends on it.
  const resolved = resolveSitesDeps(routeDeps);
  const switcherBase = resolved.switcherBase;
  if (switcherBase === null) {
    throw new SiteBindingNotSwitchableError();
  }

  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: SITES_WRITE_PERMISSION }, { entityType: "site-registry" });

  return withSchemaOnRejection({ toolId: "sites_duplicate_site", catalog: CATALOG_BY_ID, isShapeRejection: ({ error }) => isShapeRejection({ error }), fn: async () => {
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

function defaultSiteSurfaces(_required: Record<string, never> = {}, _optional = {}): AssistantSurfaceDeps {
  return { surfaceExchanges: createSurfaceExchangeStore({
    scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui",
  }) };
}

type SiteWriteTools = {
  deps: SitesToolDeps;
  surfaces: AssistantSurfaceDeps;
  bindSiteCreationPorts?: (required: { deps: SitesToolDeps }) => CreateSiteForOwnerPorts;
};

function authorizeSiteRead({ deps, ctx }: { deps: SitesToolDeps; ctx: ToolExecutionContext }, _optional = {}) {
  return requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
    workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "system.read" }, { entityType: "site-registry" });
}

function listSiteTokenPlugins({ deps }: { deps: SitesToolDeps }, _optional = {}) {
  return deps.listTokenSignInPlugins?.({ workspaceId: deps.workspaceId })
    ?? listNewSiteAgentPluginTokenSignInPlugins({ bundledSourceRoot: deps.bundledSourceRoot });
}

function siteWriteBase({ deps, ctx }: { deps: SitesToolDeps; ctx: ToolExecutionContext }, _optional = {}) {
  return gateSiteSwitchWrite({ routeDeps: deps, switcherEnabled: deps.isSiteSwitcherEnabled?.() ?? false, principalId: ctx.principal.id });
}

function siteToolLocale({ deps, ctx }: { deps: SitesToolDeps; ctx: ToolExecutionContext }, _optional = {}) {
  return resolveOperatorLocale({ deps, workspaceId: deps.workspaceId, principalId: ctx.principal.id });
}

function createSiteWriteHandler({ deps, surfaces, bindSiteCreationPorts }: SiteWriteTools, _optional = {}): ToolHandler {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const input = requireInputRecord({ input: ctx.input });
      const name = requireSiteFolderName({ input, field: "name" });
      await siteWriteBase({ deps, ctx });
      return { name, credentials: optionalBoolean({ input, key: "configureCredentials" }) === true };
    },
    describe: async ({ ctx, prepared }) => {
      const locale = await siteToolLocale({ deps, ctx });
      const copy = sitesToolCopy({ locale });
      return { toolId: "sites_create_site", errorCode: "SITES", title: copy.createTitle,
        details: [{ label: copy.site, value: prepared.name }], confirmLabel: copy.create, cancelLabel: credentialText({ id: "cancel", locale }) };
    },
    run: async ({ ctx, prepared: { name, credentials } }, options) => {
      const create = async ({ adminPassword, agentPluginTokens, signal }: {
        adminPassword?: unknown; agentPluginTokens?: unknown; signal: AbortSignal;
      }) => {
        // The secure form can remain open after confirmation, so recheck at the point of use.
        const switcherBase = await siteWriteBase({ deps, ctx });
        signal.throwIfAborted();
        const ports = deps.siteCreationPorts ?? bindSiteCreationPorts?.({ deps }) ?? deps;
        return orThrowRefusal({ outcome: await createSiteForOwner({
          workspaceId: deps.workspaceId, switcherBase, name, actorId: ctx.principal.id,
          source: "assistant", adminPassword, agentPluginTokens, signal,
        }, ports) });
      };
      if (credentials) return collectSiteCredentials({
        name, locale: await siteToolLocale({ deps, ctx }), listPlugins: () => listSiteTokenPlugins({ deps }), create, surfaces, ctx,
      }, options);
      return withSchemaOnRejection({ toolId: "sites_create_site", catalog: CATALOG_BY_ID, isShapeRejection,
        fn: async () => (await create({ signal: ctx.signal })).site });
    },
  }, { flag: "created" });
}

function createSiteHandler(required: SiteWriteTools, _optional = {}): ToolHandler {
  const { deps } = required;
  const create = createSiteWriteHandler(required);
  return async (ctx, options) => {
    ctx.signal.throwIfAborted();
    const input = requireInputRecord({ input: ctx.input });
    // Keep submitted credentials out of the handler and avoid echoing unrecognized field names.
    const list = optionalBoolean({ input, key: "listTokenSignInPlugins" }) === true;
    const allowed = list ? ["listTokenSignInPlugins"] : ["name", "configureCredentials", "listTokenSignInPlugins"];
    if (Object.keys(input).some(key => !allowed.includes(key))) {
      throw new ToolInputError({ message: sitesToolCopy({ locale: await siteToolLocale({ deps, ctx }) }).invalidInput });
    }
    if (!list) return create(ctx, options);
    await authorizeSiteRead({ deps, ctx });
    return { plugins: await listSiteTokenPlugins({ deps }) };
  };
}

function switchSiteHandler({ deps, surfaces }: SiteWriteTools, _optional = {}): ToolHandler {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const input = requireInputRecord({ input: ctx.input });
      const name = requireSiteFolderName({ input, field: "name" });
      const restartNow = optionalBoolean({ input, key: "restartNow" }) ?? true;
      await siteWriteBase({ deps, ctx });
      return { name, restartNow };
    },
    describe: async ({ ctx, prepared }) => {
      const locale = await siteToolLocale({ deps, ctx });
      const copy = sitesToolCopy({ locale });
      return { toolId: "sites_switch_site", errorCode: "SITES", title: copy.switchTitle,
        details: [{ label: copy.site, value: prepared.name }, { label: copy.action, value: prepared.restartNow ? copy.openNow : copy.saveChoice }],
        confirmLabel: copy.switch, cancelLabel: credentialText({ id: "cancel", locale }) };
    },
    run: async ({ ctx, prepared: { name, restartNow } }) => {
      const switcherBase = await siteWriteBase({ deps, ctx });
      ctx.signal.throwIfAborted();
      return withSchemaOnRejection({ toolId: "sites_switch_site", catalog: CATALOG_BY_ID, isShapeRejection, fn: async () => {
        const { ok: _ok, ...activated } = orThrowRefusal({ outcome: await activateSiteWithWarmServer(
          { switcherBase, name, currentSiteName: deps.siteBinding.name, restartNow, dirOverridden: deps.siteBinding.dirOverridden },
          { listSites: deps.listSites, persistActiveSite: deps.persistActiveSite, devRestart: deps.devRestart, warmServer: deps.warmServer,
            readSiteRunning: deps.readSiteRunning, workspace: deps.sitesWorkspace },
        ) });
        return activated;
      } });
    },
  }, { flag: "switched" });
}

export function buildSitesRegistrations(
  routeDeps: SitesToolDeps,
  { surfaces = defaultSiteSurfaces(), bindSiteCreationPorts }: Partial<Omit<SiteWriteTools, "deps">> = {},
): ToolRegistration[] {
  const writes = { deps: routeDeps, surfaces, ...(bindSiteCreationPorts ? { bindSiteCreationPorts } : {}) };
  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "sites", catalogModule: "features/sites/agent-tools.ts", catalog: CATALOG_BY_ID, derivedRisk: sitesDerivedRisk,
    handlers: {
      sites_duplicate_site: ctx => duplicateSiteTool({ routeDeps, switcherEnabled: routeDeps.isSiteSwitcherEnabled?.() ?? false, ctx }),
      sites_create_site: createSiteHandler(writes),
      sites_switch_site: switchSiteHandler(writes),
    },
  });
}

/**
 * Contributes the Sites domain's AI tools to the assistant's catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`, not by importing this
 * module. Same seam every other converted domain uses; this module never imports `server/` (see
 * `deps.ts`'s own header for the one field that would have required it, and how that is avoided).
 */
export function contributeSitesTools({ bindSiteCreationPorts }: Pick<SiteWriteTools, "bindSiteCreationPorts"> = {}): ToolContributor<SitesToolDeps, AssistantSurfaceDeps> {
  return {
    domain: "sites",
    build: (deps, surfaces) => buildSitesRegistrations(deps, { surfaces, ...(bindSiteCreationPorts ? { bindSiteCreationPorts } : {}) }),
    risk: sitesDerivedRisk,
  };
}

/** The boot binding is supplied by composition, never re-derived from current environment. */
export interface SitesReadToolDeps { workspaceId: string; authorize: AuthorizeFn; siteBinding: SiteBinding; listSites?: (optional?: ListSitesOptional) => readonly SiteListEntry[]; readPersistedActiveSite?: (optional?: { cwd?: string }) => string | null; isSiteSwitcherEnabled?: () => boolean; }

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
  const handlers: Record<string, ToolHandler> = { sites_list: async ctx => {
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "system.read" }, { entityType: "site-registry" });
      // Rooted at the served binding, never `process.cwd()` — see `switcherBaseForBinding`'s doc.
      const binding = deps.siteBinding;
      const switcherBase = switcherBaseForBinding(binding);
      const sites = includeServingSite({ sites: listSitesForBinding({ binding }, { listSites: deps.listSites }), binding });
      const serving = sites.find(site => site.dir === binding.dir);
      return { switchingEnabled: (deps.isSiteSwitcherEnabled ?? isSiteSwitcherEnabled)(), sites,
        currentSite: { ...binding, listed: serving?.registration === "registered" },
        persistedSiteName: switcherBase === null ? null : (deps.readPersistedActiveSite ?? readPersistedActiveSite)({ cwd: switcherBase }) };
    } };
  /** A list is complete locally, so filtering its card is an authoritative single-site read. */
  handlers.sites_get_site = async ctx => {
    const name = requireString({ input: requireInputRecord({ input: ctx.input }), key: "name" });
    const listSites = handlers.sites_list;
    if (!listSites) throw new Error("sites_get_site needs sites_list, which is not registered");
    const listed = await listSites({ ...ctx, input: {} }) as { sites: readonly SiteListEntry[] };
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
