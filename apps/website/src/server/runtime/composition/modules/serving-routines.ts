import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { RoutineTimers } from "#src/features/routines/routine-host";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Express, Router } from "express";
import type { RoutineRunHandler } from "@jini-ai/daemon";
import type { AgentSummary } from "@jini-ai/daemon/http";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { openNativeSqlite } from "#src/platform/db/kernel/drivers/sqlite";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import { holdsSiteOwnerAuthority } from "#src/server/inbound/admin-http/dev-auth";
import type { RoutineAccess } from "#src/features/routines/routine-commands";
import { installRoutineWakeReceiver, type RoutineWakeChannel } from "#src/features/routines/routine-wake-receiver";
import { createRoutineRunHandler } from "#src/features/routines/routine-run-handler";
import { listAssistantAgents } from "#src/assistant/agents";
import { ownerChatAcceptanceFor, type AssistantAcceptanceRouteDeps } from "./assistant-run-acceptance.js";
import { siteStoreHooksFor, type SiteStoreHooks } from "../site-deps/store-close-hooks.js";
import {
  composeAssistantRoutines, ROUTINE_ROUTE_BASE,
  type AssistantRoutinesHandle, type ComposeAssistantRoutinesOptional, type ComposeAssistantRoutinesRequired, type MountRoutineAdminRoute,
} from "./assistant-routines.js";

/**
 * @file The serving process's production bindings for `composeAssistantRoutines` (P3-T1a.T) and the
 * child wake receiver (P3-T1b.T). `createServingApp` is the only caller.
 *
 * Why a separate module: `assistant-routines.ts` takes every edge injected and stays Express-free;
 * this is where the real edges are chosen once — live owner authority, the admin JSON mount with
 * session-credential-only gating, the not-ready run starter, Node timers, the atomic beacon write and
 * the parent IPC channel. Eligibility and the release flag arrive from the host root, never from env.
 */

export const ROUTINES_NOT_READY = "Routines are not ready yet.";

/** Until T2.T installs owner-chat acceptance, every run settles `failed` without launching a chat. */
export function createRoutinesNotReadyStarter(_optional: Record<string, never> = {}): RoutineRunHandler {
  return async ({ runId }) => ({ projectId: "routine-not-started", conversationId: "routine-not-started", agentRunId: `routine-not-started-${runId}`,
    completion: Promise.resolve({ status: "failed" as const, error: ROUTINES_NOT_READY, errorCode: "ROUTINES_NOT_READY" }) });
}

/** Tmp file + rename: the desktop reader never sees a half-written beacon. Private (0600) like the DB. */
export async function writeRoutineBeaconAtomically({ path, enabled, now }: { path: string; enabled: number; now: () => number }, _optional: Record<string, never> = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify({ v: 1, enabled, updatedAt: now() }), { mode: 0o600 });
    await rename(tmp, path);
  } catch (error) {
    await orFallback({ work: () => rm(tmp, { force: true }), fallback: undefined, step: "Remove the routine beacon temp file" });
    throw error;
  }
}

/** Node timers behind the scheduler port; unref'd so a pending slot never holds a stopping process open. */
const nodeRoutineTimers: RoutineTimers = createTimeoutScheduler({});

const logRoutineEvent = ({ event, error }: { event: string; error: unknown }): void => { console.warn(`[routines] ${event}`, error); };

type OwnerAuthorityDeps = Parameters<typeof holdsSiteOwnerAuthority>[0]["deps"];
export type ServingRoutineDeps = OwnerAuthorityDeps & { workspaceId: string; adminAssistantEnabled: boolean; authorize: AdminJsonRoutePortDeps["authorize"];
  agentPauseGate?: ComposeAssistantRoutinesRequired["agentPauseGate"] };

/** Mounted workspace + live `*` holder, re-read per command; any lookup failure denies. */
export function ownerAccessFor(routeDeps: ServingRoutineDeps): RoutineAccess {
  return async ({ actor }) => {
    if (actor.workspaceId !== routeDeps.workspaceId) return false;
    return orFallback({ work: () => holdsSiteOwnerAuthority({ deps: routeDeps, workspaceId: routeDeps.workspaceId, principalId: actor.principalId }),
      fallback: false, step: "Check routine owner authority" });
  };
}

/** The parent's private channel exists only when the desktop spawned this child with an `ipc` slot. */
const parentChannel = (): RoutineWakeChannel | undefined => (typeof process.send === "function" ? (process as unknown as RoutineWakeChannel) : undefined);

interface ServingRoutinesRequired {
  errors: RouteErrorPorts;
  routeDeps: ServingRoutineDeps;
  /** The slot `mountAssistantRoutines` placed among the admin routes; behind `/api/admin`'s session gate. */
  router: Router;
  /** `LocalOwnerSignInPolicy.routineDesktopEligible`, read once at the host root. */
  desktopEligible: boolean;
  /** `ROUTINES_RELEASE_ENABLED`, bound once at the host root. */
  releaseEnabled: boolean;
  /** The site's composed reporter (the one `createApp` binds to `res.locals.failureReporter`). */
  reporter: ComposeAssistantRoutinesRequired["reporter"];
}

interface ServingRoutinesOptional {
  /** Test override for the run handler; production builds the owner-chat handler from `acceptanceDeps`. */
  runStarter?: RoutineRunHandler;
  /** The serving deps owner-chat acceptance needs (P3-T2.T); without a durable run store the not-ready fallback stays. */
  acceptanceDeps?: AssistantAcceptanceRouteDeps;
  /** Test seam for the agent inventory a run is assigned from; production reads the process inventory of installed CLIs. */
  agentList?: () => Promise<readonly AgentSummary[]>;
  channel?: RoutineWakeChannel;
  storeHooks?: SiteStoreHooks;
  /** Test seam for the clock, timers and opener; production uses the real ones. */
  composeOverrides?: Partial<ComposeAssistantRoutinesRequired>;
}

export interface ServingRoutines {
  /** Kept for T1b (wake) and T2 (boot-repair barrier). */
  ready: Promise<AssistantRoutinesHandle>;
  /** Removes the wake receiver; the sidecar itself closes through the store's own close hooks. */
  stop: () => Promise<void>;
}

/** Catch-up copy prepended to a late run's prompt; the slot time is the owner's locale time. */
export const routineCatchUpText = ({ localTime }: { localTime: string }, _optional = {}): string => `Tovu was closed or asleep at ${localTime}.`;

/**
 * The real owner-chat run handler (P3-T2.T) when the serving deps carry a durable run store; otherwise
 * nothing, so `runStarter` (the not-ready fallback) answers. Codex stays refused for routine runs.
 */
export function ownerChatRunHandler({ routeDeps, access }: { routeDeps: ServingRoutineDeps; access: RoutineAccess },
  optional: Pick<ServingRoutinesOptional, "runStarter" | "acceptanceDeps" | "agentList"> = {}): Pick<ComposeAssistantRoutinesOptional, "createRunHandler"> {
  const deps = optional.acceptanceDeps;
  const runStarter = optional.runStarter === undefined && deps ? ownerChatAcceptanceFor({ deps }, {}) : undefined;
  if (!deps || !runStarter) return {};
  const workspaceId = routeDeps.workspaceId;
  return { createRunHandler: ({ approvals, updateRun }) => createRoutineRunHandler({
    owners: { resolveCurrentOwner: async ({ creatorId }) => {
      const actor = { principalId: creatorId, workspaceId };
      return (await access({ actor })) ? actor : null;
    } },
    agents: { list: optional.agentList ?? (() => listAssistantAgents()) }, chatHistory: deps.chatHistory, runStarter, updateRun,
    now: Date.now, newId: randomUUID, localeTime: ({ at }) => new Date(at).toLocaleString(), catchUpText: routineCatchUpText,
    approvals,
  }, { observability: deps.observability }) };
}

function routineStorePorts({ hooks }: { hooks: ReturnType<typeof siteStoreHooksFor> }): Pick<ComposeAssistantRoutinesRequired, "contentDbPath" | "beforeStoreClose" | "onStoreClose"> {
  return { contentDbPath: hooks?.dbPath ?? "", beforeStoreClose: hooks?.beforeStoreClose ?? (() => {}), onStoreClose: hooks?.onStoreClose ?? (() => {}) };
}

/** Composes routines for one serving boot. No owning store (in-memory/static) is never eligible. */
export function startServingRoutines(required: ServingRoutinesRequired, optional: ServingRoutinesOptional = {}): ServingRoutines {
  const { routeDeps, router, releaseEnabled } = required;
  const access = ownerAccessFor(routeDeps);
  const hooks = optional.storeHooks ?? siteStoreHooksFor({ routeDeps });
  const desktopEligible = required.desktopEligible && hooks !== undefined;
  let stopped = false;
  let removeReceiver = (): void => {};
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  // Registered first: a request that lands while the sidecar opens waits for the routes, not a 404.
  router.use(ROUTINE_ROUTE_BASE, (_req, _res, next) => { void settled.then(() => next()); });
  const mountAdminRoute: MountRoutineAdminRoute = ({ spec, deps }, { sessionCredentialOnly }) =>
    mountAdminJsonRoute({ errors: required.errors, app: router as unknown as Express, spec: spec as never, deps: { ...deps, authorize: routeDeps.authorize } }, { sessionCredentialOnly });
  const ready = composeAssistantRoutines({
    launch: { desktopEligible }, workspaceId: routeDeps.workspaceId, openSqlite: openNativeSqlite,
    ...routineStorePorts({ hooks }),
    assistantEnabled: routeDeps.adminAssistantEnabled,
    agentPauseGate: routeDeps.agentPauseGate,
    runStarter: optional.runStarter ?? createRoutinesNotReadyStarter(),
    mountAdminRoute, now: Date.now, newId: randomUUID, timers: nodeRoutineTimers, log: logRoutineEvent, writeBeacon: writeRoutineBeaconAtomically,
    policy: { releaseEnabled, access }, reporter: required.reporter, ...optional.composeOverrides,
  }, ownerChatRunHandler({ routeDeps, access }, optional)).then((handle) => {
    if (!stopped) removeReceiver = installRoutineWakeReceiver({ channel: optional.channel ?? parentChannel(), reconcile: handle.reconcile,
      eligible: desktopEligible && releaseEnabled,
    }, { onError: ({ error }) => required.reporter.record({ error, operation: "routine.wake", step: "Reconcile routines after wake" }) });
    return handle;
  }).finally(settle);
  ready.catch((error: unknown) => logRoutineEvent({ event: "routine-compose-failed", error }));
  return { ready, stop: async () => { stopped = true; removeReceiver(); } };
}
