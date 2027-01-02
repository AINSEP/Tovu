/**
 * @file Confirms an accepted deploy from status reads, including a bounded follow-up after acceptance.
 *
 * Acceptance writes a `started` ledger row. That row keeps the provider's deploy id so a later read
 * can be matched to it: a healthy read of any other run says nothing about this one. Every other
 * nonterminal outcome leaves the row as it is.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { TurnLock } from "@jini-ai/db/kernel";
import type { DeployOpsRegistry, DeployOpsStatus, LoadedDeployOps } from '@jini-ai/devops/deploy';
import type { PublishHistoryEntry, PublishHistoryStore } from '@jini-ai/devops/deploy/site/static-publish/publish-history';

type LandingStore = PublishHistoryStore & {
  withDeployHistoryLock?<T>(required: { workspaceId: string; work: () => Promise<T> }): Promise<T>;
};

export interface LandingPorts {
  loadDeployOps: (ctx: { workspaceId: string }) => Promise<DeployOpsRegistry>;
  publishHistoryStore?: LandingStore;
}

type ReadStatus = (input: { platform: string; target: string; runId: string }, signal: AbortSignal) => Promise<DeployOpsStatus>;
interface Ledger { readStatus: ReadStatus; store: LandingStore; workspaceId: string; runIds: Map<string, string> }
interface Read { platform: string; target: string; runId: string | undefined; status: DeployOpsStatus }

const keyOf = (platform: string, target: string) => JSON.stringify([platform, target]);

const memoryLocks = new WeakMap<LandingStore, TurnLock>();

/** Different runtime bindings share the store, including the one used for in-memory sites. */
async function withDeployHistoryLock<T>(
  { store, workspaceId, work }: { store: LandingStore; workspaceId: string; work: () => Promise<T> },
  _optional = {},
): Promise<T> {
  if (store.withDeployHistoryLock) return store.withDeployHistoryLock({ workspaceId, work });
  const lock = memoryLocks.get(store) ?? new TurnLock();
  memoryLocks.set(store, lock);
  await lock.acquire("exclusive");
  try {
    return await work();
  } finally {
    lock.release("exclusive");
  }
}

/** Adds the deploy id the platform module returned, which the row writer does not pass on. */
function keepingDeployIds(ledger: Ledger): PublishHistoryStore {
  const { store, runIds } = ledger;
  return {
    listDestinationHistory: input => store.listDestinationHistory(input),
    getLast: input => store.getLast(input),
    list: input => store.list(input),
    listLiveUrls: input => store.listLiveUrls(input),
    recordSuccess: async ({ workspaceId, entry }) => {
      const key = keyOf(entry.target, entry.projectName);
      const deploymentId = entry.deploymentId ?? runIds.get(key);
      runIds.delete(key);
      const result = await withDeployHistoryLock({ store, workspaceId,
        // A new acceptance must append before or after a confirmation, never between its read and write.
        work: () => store.recordSuccess({ workspaceId, entry: deploymentId ? { ...entry, deploymentId } : entry }),
      });
      if (entry.status === "started" && deploymentId) {
        followDeployment(ledger, { platform: entry.target, target: entry.projectName, runId: deploymentId });
      }
      return result;
    },
  };
}

function matchesLanding({ row, platform, target }: { row: PublishHistoryEntry; platform: string; target: string }) {
  return row.kind === "deploy" && row.target === platform && row.projectName === target;
}

function confirmedUrl({ recordedUrl, providerUrl }: { recordedUrl: string; providerUrl: string | undefined }): string {
  return recordedUrl || (providerUrl?.startsWith("https://") ? providerUrl : "");
}

type Run = Parameters<ReadStatus>[0];

async function pending({ store, workspaceId }: Ledger, run: Run) {
  const rows = await store.listDestinationHistory({ workspaceId });
  const row = rows.find(row => matchesLanding({ row, ...run }));
  return row?.status === "started" && row.deploymentId === run.runId ? row : undefined;
}

async function settle(ledger: Ledger, run: Run, status: DeployOpsStatus, outcome: "confirmed" | "failed" | "stopped") {
  const { store, workspaceId } = ledger;
  await withDeployHistoryLock({ store, workspaceId, work: async () => {
    // A newer deployment or another status read may have won while the provider was answering.
    const row = await pending(ledger, run);
    if (!row) return;
    const reachable = outcome === "confirmed";
    const url = reachable ? confirmedUrl({ recordedUrl: row.url, providerUrl: status.url }) : row.url;
    await store.recordSuccess({ workspaceId, entry: { ...row, url, reachable, status: outcome } });
  } });
}

/** O(destinations), and only on a healthy read. */
async function confirm(ledger: Ledger, { platform, target, runId, status }: Read): Promise<void> {
  // Without a requested run, some platforms name the deployment they read as the first item.
  const id = runId ?? status.items[0]?.id;
  if (status.state === "healthy" && id) await settle(ledger, { platform, target, runId: id }, status, "confirmed");
}

const outcomes = { healthy: "confirmed", failing: "failed", stopped: "stopped", unknown: null, deploying: null } as const;

async function checkDeployment(ledger: Ledger, run: Run): Promise<boolean> {
  if (!await pending(ledger, run)) return true;
  const status = await ledger.readStatus(run, AbortSignal.timeout(10_000));
  const outcome = outcomes[status.state];
  if (!outcome || status.platform !== run.platform || status.target !== run.target) return false;
  await settle(ledger, run, status, outcome);
  return true;
}

/** Only accepted runs with an id schedule work. Each attempt finishes before the next delay starts. */
function followDeployment(ledger: Ledger, run: Run, remaining = 6): void {
  const timer = setTimeout(async () => {
    const done = await orFallback({
      work: () => checkDeployment(ledger, run), fallback: false, step: "check accepted deployment",
    }, { observe: () => console.warn("[deploy-ops] could not check an accepted deploy") });
    if (!done && remaining > 1) followDeployment(ledger, run, remaining - 1);
  }, 15_000);
  timer.unref();
}

function observed(ledger: Ledger, loaded: LoadedDeployOps): LoadedDeployOps {
  const { module, descriptor: { id: platform } } = loaded;
  const deploy = module.deploy;
  return { ...loaded, module: { ...module,
    status: async (ctx, input) => {
      const status = await module.status(ctx, input);
      // A ledger failure must not hide the provider's answer. No raw error: it can carry row data.
      await orFallback({
        work: () => confirm(ledger, { platform, target: input.target, runId: input.runId, status }),
        fallback: undefined,
        step: "record confirmed deployment",
      }, { observe: () => console.warn("[deploy-ops] could not record a confirmed deploy") });
      return status;
    },
    ...(deploy ? { deploy: async (ctx, input) => {
      const result = await deploy.call(module, ctx, input);
      if (result.started && result.runId !== undefined) ledger.runIds.set(keyOf(platform, input.target), String(result.runId));
      return result;
    } } : {}),
  } };
}

/** The same two ports, with status reads able to confirm what a deploy recorded. */
export function confirmingLandings({ loadDeployOps, publishHistoryStore }: LandingPorts, { workspaceId, readStatus }: { workspaceId: string; readStatus: ReadStatus }): LandingPorts {
  if (!publishHistoryStore) return { loadDeployOps, publishHistoryStore };
  const ledger: Ledger = { store: publishHistoryStore, workspaceId, readStatus, runIds: new Map() };
  return {
    publishHistoryStore: keepingDeployIds(ledger),
    loadDeployOps: async ctx => {
      const registry = await loadDeployOps(ctx);
      return {
        refusals: registry.refusals,
        ...(registry.switchedOff ? { switchedOff: registry.switchedOff } : {}),
        list: () => registry.list(),
        get: id => { const loaded = registry.get(id); return loaded && observed(ledger, loaded); },
      };
    },
  };
}
