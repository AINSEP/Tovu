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
import { toolMetadata } from "@jini-ai/core/tool-metadata/site-update";
import { handOffApproved, type ApprovedHandoffPorts } from "./approved-handoff.js";

import { readSiteUpdateStatus, siteUpdateStatusRead, type ReadSiteUpdateStatusRequired } from "./read-status.js";

const SITE_UPDATE_CHECK_TOOL_ID = "site_update_check";
const SITE_UPDATE_APPLY_TOOL_ID = "site_update_apply";

/** What a host needs to CHECK for an update: usable on its own, with no apply port anywhere near it. */
export interface SiteUpdateCheckRuntime {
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
}

const NO_INPUT = { type: "object", additionalProperties: false, properties: {} } as const;

export const siteUpdateCatalog: AgentToolDefinition[] = [
  {
    name: SITE_UPDATE_CHECK_TOOL_ID,
    description:
      "Check whether a newer version of this site's software is available from the release feed.\n" +
      "Use when: the operator asks whether a Tovu software update is available or wants to see the current running version and release notes before updating.\n" +
      "Don't use when: actually installing an update (use site_update_apply instead) or restarting the assistant daemon (use system_restart_assistant_daemon instead).\n" +
      "Arguments: Takes no arguments; pass an empty object {}.\n" +
      "Returns: { checked, available, runningVersion?, latest?, notes?, availability, lastAttempt?, message }; pass latest as toVersion to site_update_apply when available is true.\n" +
      "Side effects: None; read-only release-feed check. Never downloads, backs up, or installs anything.\n" +
      "Fails when: authorization denies callers lacking system.read, throws ToolInputError if any arguments are supplied, or returns { checked: false, available: false, message } when updates are unavailable or the feed check fails.\n" +
      'Keywords: check for updates, software version, latest release. Example requests: "Is there a newer version of Tovu available?"; "Check if my site software is up to date".',
    sideEffects: "none", authorization: { permission: "system.read" }, inputSchema: NO_INPUT,
  },
  {
    name: SITE_UPDATE_APPLY_TOOL_ID,
    description:
      "Apply an available software update to this site after the installation owner confirms a card showing the version change and release notes.\n" +
      "Use when: the installation owner explicitly asks to update this site after site_update_check reported a newer version.\n" +
      "Don't use when: only checking if an update exists (use site_update_check instead) or when the owner has not asked to update.\n" +
      "Arguments: toVersion — optional non-empty string; when provided, it must match the exact latest version reported by site_update_check.\n" +
      "Returns: { applied, outcome?, runningVersion?, message, ... } reporting handoff status, or applied: false when already current, declined, non-owner, or the running version drifted.\n" +
      "Side effects: Displays a confirmation card; on owner approval, backs up the site, checks migration readiness, and hands the update off to the managed supervisor (which rolls back if the new version fails).\n" +
      "Fails when: authorization denies callers lacking system.write, throws ToolInputError on unexpected keys, failed update-feed check, or mismatched toVersion, or returns outcome 'refused' if the confirmer is not the installation owner or the site version changed since the card was drawn.\n" +
      'Keywords: install site update, upgrade Tovu, apply software release. Example requests: "Update my site to the newest version"; "Install the available Tovu software update".',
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
    : "Could not check for updates. Nothing was changed.";
  return { ...status, checked: false, available: false, ...(runningVersion === undefined ? {} : { runningVersion }), message };
}

/** The plan frozen when the card is drawn; null when nothing newer is on offer. */
interface PreparedUpdate { runningVersion: string; plan: SiteUpdatePlan | null }

/** -> reads only (permission, running version, feed); the owner's card comes after this. */
async function prepareApply({ deps, runtime, ctx }: { deps: SiteUpdateToolDeps; runtime: SiteUpdateRuntime; ctx: ToolExecutionContext }, _optional = {}): Promise<PreparedUpdate> {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeys({ input: input, allowed: ["toVersion"] });
  await deps.authorize({ ctx, permission: "system.write" });
  const runningVersion = await runtime.runningVersion();
  const update = await runtime.site.checkForUpdate({ runningVersion }, { signal: ctx.signal }).catch(() => {
    throw new ToolInputError({ message: "Could not check for updates. Nothing was changed." });
  });
  if (!update) return { runningVersion, plan: null };
  if (input.toVersion !== undefined && input.toVersion !== update.latest) {
    throw new ToolInputError({ message: `${String(input.toVersion)} is not the version on offer (${update.latest}). Nothing was changed.` });
  }
  return { runningVersion, plan: await runtime.site.planUpdate({ runningVersion, update }, { signal: ctx.signal }) };
}

/** A runtime that may apply: site ports plus the durable supervisor hand-off. */
type ApplyRuntime = SiteUpdateRuntime & { handoff: ApprovedHandoffPorts };

/** -> the durable hand-off with an approval minted from the plan the owner saw, so it can name no other version. */
async function runApproved({ deps, runtime, ctx, prepared, approvedBy }: { deps: SiteUpdateToolDeps; runtime: ApplyRuntime; ctx: ToolExecutionContext; prepared: PreparedUpdate; approvedBy: string }, _optional = {}) {
  const { plan, runningVersion } = prepared;
  if (!plan) return { applied: false, runningVersion, message: `You are on the latest version (${runningVersion}). Nothing was changed.` };
  await deps.authorize({ ctx, permission: "system.write" });
  // An authorized agent acting for a system writer is not, by itself, proof of installation-owner approval: the
  // click must be the owner's, checked here before any backup, staging or hand-off can start.
  if (approvedBy !== await deps.readOwnerId({}).catch(() => null)) {
    return { applied: false, outcome: "refused", runningVersion, message: "Only this site's installation owner can approve an update. Nothing was changed." };
  }
  const guarded = async () => {
    // The card approved moving FROM the version it showed: if the site moved since, that approval is void.
    const liveVersion = await runtime.runningVersion();
    if (liveVersion !== plan.fromVersion) {
      return { applied: false, outcome: "refused", runningVersion: liveVersion, message: `The site is now on ${liveVersion}, but you approved the update from ${plan.fromVersion}. Nothing was changed. Ask again to approve the update from ${liveVersion}.` };
    }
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
        notice: `The site is backed up first and put back on ${plan?.fromVersion ?? "the current version"} if the new version does not work.`,
        confirmLabel: `Update to ${to}` };
    },
    run: ({ ctx, prepared, confirmer }) => runApproved({ deps, runtime, ctx, prepared, approvedBy: confirmer.id }),
  }, { flag: "applied", ask: ({ prepared }) => prepared.plan !== null });
}

/** True only when the runtime carries apply ports AND a durable hand-off (FIX 16); otherwise it is check-only. */
function canApply(runtime: SiteUpdateCheckRuntime, _optional = {}): runtime is ApplyRuntime {
  return "site" in runtime && (runtime as SiteUpdateRuntime).handoff !== undefined;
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
