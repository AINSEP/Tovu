/**
 * @file Assistant tools for updating this site from the site itself. `site_update_check` is
 * read-only. The host injects a configured release feed and running version. Applying remains
 * explicitly unwired until a durable update supervisor is shipped.
 */
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { checkForUpdateFromFeed, type ReleaseFeedPort } from "@jini-ai/devops/deploy";
import type { IdGenerator } from "@jini-ai/core/primitives";
import { toolMetadata } from "@jini-ai/core/tool-metadata/site-update";

const SITE_UPDATE_CHECK_TOOL_ID = "site_update_check";
const SITE_UPDATE_APPLY_TOOL_ID = "site_update_apply";

/** What a host needs to CHECK for an update: usable on its own, with no apply port anywhere near it. */
export interface SiteUpdateCheckRuntime {
  feed: ReleaseFeedPort;
  ids: IdGenerator;
  /** The version the live site reports right now. */
  runningVersion(): Promise<string>;
}

export interface SiteUpdateToolDeps {
  authorize: (input: { ctx: ToolExecutionContext; permission: string }) => Promise<void>;
  /**
   * Null where this host cannot even check: the tools are then not registered at all. A check-only runtime (no apply
   * ports, e.g. self-hosted with no update driver) registers `site_update_check` alone.
   */
  runtime: SiteUpdateCheckRuntime | null;
}

const NO_INPUT = { type: "object", additionalProperties: false, properties: {} } as const;

export const siteUpdateCatalog: AgentToolDefinition[] = [
  {
    name: SITE_UPDATE_CHECK_TOOL_ID,
    description: "Check whether a newer version of this site's software is available. Read-only: it never downloads or installs anything.",
    sideEffects: "none", authorization: { permission: "system.read" }, inputSchema: NO_INPUT,
  },
  {
    name: SITE_UPDATE_APPLY_TOOL_ID,
    description: "Update this site to the newer version on offer. The owner always sees a card with the from and to versions and what changed, and nothing happens unless they click Update. The site is backed up first and put back if the new version does not work. Never call this on your own: only when the owner asks to update. Optional toVersion must equal the version site_update_check reported.",
    sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
    inputSchema: { type: "object", additionalProperties: false, properties: { toVersion: { type: "string", minLength: 1 } } },
  },
];

export const siteUpdateDerivedRisk: DerivedRiskByToolId = new Map([[SITE_UPDATE_CHECK_TOOL_ID, "none"], [SITE_UPDATE_APPLY_TOOL_ID, "mutates-durable-state"]]);

function refuseInput({ input }: { input: unknown }, _optional = {}): void {
  const record = input === undefined ? {} : requireInputRecord({ input });
  if (Object.keys(record).length > 0) throw new ToolInputError({ message: "This tool takes no arguments." });
}

/** -> one feed call plus a version compare; writes nothing. */
async function checkTool({ deps, runtime, ctx }: { deps: SiteUpdateToolDeps; runtime: SiteUpdateCheckRuntime; ctx: ToolExecutionContext }, _optional = {}) {
  refuseInput({ input: ctx.input });
  await deps.authorize({ ctx, permission: "system.read" });
  const runningVersion = await runtime.runningVersion();
  try {
    const update = await checkForUpdateFromFeed({ runningVersion, feed: runtime.feed }, { signal: ctx.signal, ids: runtime.ids });
    if (!update) return { checked: true, available: false, runningVersion, message: `You are on the latest version (${runningVersion}).` };
    const notes = update.notes.trim();
    return { checked: true, available: true, runningVersion, latest: update.latest, notes, message: `Version ${update.latest} is available${notes ? `: ${notes}` : "."}` };
  } catch {
    return { checked: false, available: false, runningVersion, message: "Could not check for updates. Nothing was changed." };
  }
}

export function buildSiteUpdateRegistrations(deps: SiteUpdateToolDeps, _surfaces: AssistantSurfaceDeps): ToolRegistration[] {
  const { runtime } = deps;
  if (!runtime) return [];
  const check = { [SITE_UPDATE_CHECK_TOOL_ID]: (ctx: ToolExecutionContext) => checkTool({ deps, runtime, ctx }) };
  const spec = { metadata: toolMetadata, domain: "site-update", catalogModule: "features/site-update/tools.ts", catalog: indexCatalogById({ catalog: siteUpdateCatalog }), derivedRisk: siteUpdateDerivedRisk };
  // Declared unwired rather than merely omitted: the catalog assertion fails on a silently missing handler.
  return buildDomainRegistrations({ ...spec, handlers: check }, { unwiredToolIds: new Set([SITE_UPDATE_APPLY_TOOL_ID]) });
}

/** Contributes the check tool; apply stays explicitly unwired in the catalog. */
export function contributeSiteUpdateTools(): ToolContributor<SiteUpdateToolDeps, AssistantSurfaceDeps> {
  return { domain: "site-update", build: buildSiteUpdateRegistrations, risk: siteUpdateDerivedRisk };
}
