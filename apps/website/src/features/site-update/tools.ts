/**
 * @file Assistant tools for updating this site from the site itself. `site_update_check` is
 * read-only. The platform side (desktop, self-hosted) is injected as `SiteUpdateRuntime`, so the
 * tools know nothing about HOW an update lands and are simply absent where no platform can update.
 * The status read now remains available on those hosts so it can report unavailability.
 */
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { SiteUpdateStatusReply } from "@jini-ai/core/contracts/site/devops-deploy";
import type { SiteUpdateCallOptions, MigrationReadinessPort, ReleaseFeedPort, SiteBackupPort, SiteUpdatePlan, SiteUpdatePort } from "@jini-ai/devops/deploy";
import { approvalToolHandler } from "../../contracts/core/human-confirm.js";
import { refuseUnexpectedKeys } from "@jini-ai/core";
import type { IdGenerator } from "@jini-ai/core/primitives";
import { toolMetadata } from "../../contracts/core/tool-metadata/site-update.js";
import { redactedFailureText } from "../../platform/failure-text.js";
import { handOffApproved, type ApprovedHandoffPorts } from "./approved-handoff.js";

import { readSiteUpdateStatus, siteUpdateStatusRead, type ReadSiteUpdateStatusRequired } from "./read-status.js";

const SITE_UPDATE_CHECK_TOOL_ID = "site_update_check";
const SITE_UPDATE_APPLY_TOOL_ID = "site_update_apply";

/** What a host needs to CHECK for an update: usable on its own, with no apply port anywhere near it. */
export interface SiteUpdateCheckRuntime {
  details?(from?: string, to?: string): Promise<object>;
  tick?(): Promise<void>;
  feed: ReleaseFeedPort;
  ids: IdGenerator;
  /** The version the live site reports right now. */
  runningVersion(): Promise<string>;
  /** Read-only safe projection of the supervisor's last attempt. Absent: this host keeps no update journal. */
  readLastAttempt?: ((required: Record<string, never>, optional?: SiteUpdateCallOptions) => Promise<SiteUpdateStatusReply["lastAttempt"]>) | undefined;
}

/** Everything one platform supplies to check for and apply an update. */
export interface SiteUpdateRuntime extends SiteUpdateCheckRuntime {
  site: SiteUpdatePort;
  backup: SiteBackupPort;
  readiness: MigrationReadinessPort;
  /**
   * The managed supervisor's durable hand-off. Required for `site_update_apply` to be registered at all (FIX 16):
   * absent, the runtime is check-only, because an in-process replacement cannot survive the restart it causes.
   */
  handoff?: ApprovedHandoffPorts | undefined;
  /** Serialises whole updates (backup through verify); the host binds its own lock. Absent: no serialisation. */
  lock?: SiteUpdateLockPort;
}

/** Runs one update at a time; `run` is awaited inside the lock and its result returned. */
export interface SiteUpdateLockPort {
  withLock<T>(required: { run: () => Promise<T> }, optional?: { signal?: AbortSignal | undefined }): Promise<T>;
}

export interface SiteUpdateToolDeps {
  authorize: (input: { ctx: ToolExecutionContext; permission: string }) => Promise<void>;
  /** The installation owner's principal id: only that principal's click may start an update. */
  readOwnerId(required: Record<string, never>, optional?: Record<string, never>): Promise<string>;
  /**
   * Null where this host cannot even check: the tools are then not registered at all. A check-only runtime (no apply
   * ports, e.g. self-hosted with no update driver) registers `site_update_check` alone.
   * The status read now also registers for a null runtime and reports unavailable.
   */
  runtime: SiteUpdateCheckRuntime | null;
  reportStatusFailure?: ReadSiteUpdateStatusRequired["reportFailure"];
  /** The running build's label (version and source commit). A version alone cannot tell two deploys of
   *  the same version apart, so "did that change anything?" needs the commit. */
  build?: string;
}

const NO_INPUT = { type: "object", additionalProperties: false, properties: {} } as const;

export const siteUpdateCatalog: AgentToolDefinition[] = [
  {
    name: SITE_UPDATE_CHECK_TOOL_ID,
    description: "Check whether a newer version of this site's software is available. Read-only: it never downloads or installs anything. The `canInstall` field tells you whether this host supports the approved update flow. Also returns `build`, the running version and source commit, to tell whether a deploy changed what is live.",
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
async function checkTool({ deps, ctx }: { deps: SiteUpdateToolDeps; ctx: ToolExecutionContext }, _optional = {}): Promise<unknown> {
  refuseInput({ input: ctx.input });
  await deps.authorize({ ctx, permission: "system.read" });
  const checked = await checkResult({ deps, ctx });
  // A release can be available even when the host has no durable update supervisor.
  const canInstall = deps.runtime !== null && canApply(deps.runtime);
  return { ...checked, canInstall, ...(deps.build === undefined ? {} : { build: deps.build }) };
}

const UPDATE_CHECK_FAILED = "Could not check for updates. Nothing was changed. Try again in a few minutes; if it keeps failing, check this host's internet connection.";

async function checkResult({ deps, ctx }: { deps: SiteUpdateToolDeps; ctx: ToolExecutionContext }, _optional = {}): Promise<object> {
  const read = siteUpdateStatusRead({ runtime: deps.runtime, reportFailure: deps.reportStatusFailure ?? (() => {}) });
  let runningVersion: string | undefined;
  const runtime = read.runtime;
  // Keep the old tool field on feed failure, while the HTTP reply exposes only check-failed.
  if (runtime) read.runtime = { ...runtime, runningVersion: async () => runningVersion = await runtime.runningVersion() };
  const status = await readSiteUpdateStatus(read, { signal: ctx.signal });
  const { availability } = status;
  if (availability.kind === "available") {
    const { latest } = availability;
    const notes = availability.notes.trim();
    return { ...status, checked: true, available: true, runningVersion, latest, notes, message: `Version ${latest} is available${notes ? `: ${notes}` : "."}` };
  }
  if (availability.kind === "current") {
    return { ...status, checked: true, available: false, runningVersion, message: `You are on the latest version (${runningVersion}).` };
  }
  const message = availability.kind === "unavailable" ? "Site updates are unavailable on this host."
    : UPDATE_CHECK_FAILED;
  return { ...status, checked: false, available: false, ...(runningVersion === undefined ? {} : { runningVersion }), message };
}

/** The plan frozen when the card is drawn; null when nothing newer is on offer. */
interface PreparedUpdate { runningVersion: string; plan: SiteUpdatePlan | null }

/** -> reads only (permission, running version, feed); the owner's card comes after this. */
async function prepareApply({ deps, runtime, ctx }: { deps: SiteUpdateToolDeps; runtime: ApplyRuntime; ctx: ToolExecutionContext }, _optional = {}): Promise<PreparedUpdate> {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeys({ input: input, allowed: ["toVersion"] });
  await deps.authorize({ ctx, permission: "system.write" });
  const runningVersion = await runtime.runningVersion();
  const update = await runtime.site.checkForUpdate({ runningVersion }, { signal: ctx.signal }).catch((error: unknown) => {
    deps.reportStatusFailure?.({ error });
    throw new ToolInputError({ message: UPDATE_CHECK_FAILED });
  });
  if (!update) return { runningVersion, plan: null };
  if (input.toVersion !== undefined && input.toVersion !== update.latest) {
    throw new ToolInputError({ message: `${String(input.toVersion)} is not the version on offer (${update.latest}). Nothing was changed.` });
  }
  return { runningVersion, plan: await runtime.site.planUpdate({ runningVersion, update }, { signal: ctx.signal }) };
}

/** A runtime that may apply: site ports plus the durable supervisor hand-off. */
type HostedRuntime = ReturnType<typeof import("./hosted-runtime.js").hostedRuntime>;
type ApplyRuntime = (SiteUpdateRuntime & { handoff: ApprovedHandoffPorts }) | HostedRuntime;

const OWNER_NOT_CHECKED = "The site's owner could not be checked, so the update was not approved. Nothing was changed. Try again.";

/** A failed read is kept apart from "someone else owns this site": both refuse, with different words. */
async function readOwner({ deps }: { deps: SiteUpdateToolDeps }, _optional = {}) {
  try {
    return { read: true as const, id: await deps.readOwnerId({}) };
  } catch (error) {
    console.warn("[site-update] the site's owner could not be checked:", redactedFailureText({ error }));
    return { read: false as const };
  }
}

/** -> the durable hand-off with an approval minted from the plan the owner saw, so it can name no other version. */
async function runApproved({ deps, runtime, ctx, prepared, approvedBy }: { deps: SiteUpdateToolDeps; runtime: ApplyRuntime; ctx: ToolExecutionContext; prepared: PreparedUpdate; approvedBy: string }, _optional = {}) {
  const { plan, runningVersion } = prepared;
  if (!plan) return { applied: false, runningVersion, message: `You are on the latest version (${runningVersion}). Nothing was changed.` };
  await deps.authorize({ ctx, permission: "system.write" });
  // An authorized agent acting for a system writer is not, by itself, proof of installation-owner approval: the
  // click must be the owner's, checked here before any backup, staging or hand-off can start.
  const owner = await readOwner({ deps });
  if (!owner.read || approvedBy !== owner.id) {
    return { applied: false, outcome: "refused", runningVersion, message: owner.read ? "Only this site's installation owner can approve an update. Nothing was changed." : OWNER_NOT_CHECKED };
  }
  const guarded = async () => {
    // The card approved moving FROM the version it showed: if the site moved since, that approval is void.
    const liveVersion = await runtime.runningVersion();
    if (liveVersion !== plan.fromVersion) {
      return { applied: false, outcome: "refused", code: "CHANGED", runningVersion: liveVersion, message: `The site is now on ${liveVersion}, but you approved the update from ${plan.fromVersion}. Nothing was changed. Ask again to approve the update from ${liveVersion}.` };
    }
    if ("approved" in runtime) return runtime.approved(plan, approvedBy, ctx.signal);
    return handOffApproved({ ports: { backup: runtime.backup, readiness: runtime.readiness, ids: runtime.ids }, handoff: runtime.handoff, plan, approvedBy }, { signal: ctx.signal });
  };
  return runtime.lock ? runtime.lock.withLock({ run: guarded }, { signal: ctx.signal }) : guarded();
}

function applyTool({ deps, runtime, surfaces }: { deps: SiteUpdateToolDeps; runtime: ApplyRuntime; surfaces: AssistantSurfaceDeps }, _optional = {}) {
  return approvalToolHandler<PreparedUpdate>({ surfaces,
    prepare: ({ ctx }) => prepareApply({ deps, runtime, ctx }),
    describe: ({ prepared }) => {
      const { plan } = prepared;
      const to = plan?.toVersion ?? "";
      return { toolId: SITE_UPDATE_APPLY_TOOL_ID, errorCode: "SITE_UPDATE", title: `Update this site to ${to}?`,
        details: [{ label: "From version", value: plan?.fromVersion ?? "" }, { label: "To version", value: to }, { label: "What changed", value: plan?.notes.trim() || "No notes were published." }],
        notice: updateNotice(plan),
        confirmLabel: `Update to ${to}` };
    },
    run: ({ ctx, prepared, confirmer }) => runApproved({ deps, runtime, ctx, prepared, approvedBy: confirmer.id }),
  }, { flag: "applied", ask: ({ prepared }) => prepared.plan !== null });
}

/** True only when the runtime carries apply ports AND a durable hand-off (FIX 16); otherwise it is check-only. */
function canApply(runtime: SiteUpdateCheckRuntime, _optional = {}): runtime is ApplyRuntime {
  return "site" in runtime && ("approved" in runtime || (runtime as SiteUpdateRuntime).handoff !== undefined);
}

export function buildSiteUpdateRegistrations(deps: SiteUpdateToolDeps, surfaces: AssistantSurfaceDeps): ToolRegistration[] {
  const { runtime } = deps;
  const check = { [SITE_UPDATE_CHECK_TOOL_ID]: (ctx: ToolExecutionContext) => checkTool({ deps, ctx }) };
  const spec = { metadata: toolMetadata, domain: "site-update", catalogModule: "features/site-update/tools.ts", catalog: indexCatalogById({ catalog: siteUpdateCatalog }), derivedRisk: siteUpdateDerivedRisk };
  if (runtime && canApply(runtime)) return buildDomainRegistrations({ ...spec, handlers: { ...check, [SITE_UPDATE_APPLY_TOOL_ID]: applyTool({ deps, runtime, surfaces }) } });
  // Declared unwired rather than merely omitted: the catalog assertion fails on a silently missing handler.
  return buildDomainRegistrations({ ...spec, handlers: check }, { unwiredToolIds: new Set([SITE_UPDATE_APPLY_TOOL_ID]) });
}

/** Contributes the update tools — registered once by `tool-catalog-manifest.ts` (WAIT-M19: not wired yet). */
export function contributeSiteUpdateTools(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ToolContributor<SiteUpdateToolDeps, AssistantSurfaceDeps> {
  return { domain: "site-update", build: buildSiteUpdateRegistrations, risk: siteUpdateDerivedRisk };
}

function hostedNotice(plan: import("./hosted-supervisor.js").HostedPlan) {
  return [plan.destination, plan.revision, plan.notesUrl, plan.restart,
    "Data migrations: " + (plan.migrations.join(", ") || "none"),
    "A recovery point is made first. If data may have changed, reverting requires a separate restore approval and can discard newer changes."].join("\n");
}

function updateNotice(plan: SiteUpdatePlan | null) {
  if (plan && "migrations" in plan) return hostedNotice(plan as import("./hosted-supervisor.js").HostedPlan);
  return `The site is backed up first and put back on ${plan?.fromVersion ?? "the current version"} if the new version does not work.`;
}
