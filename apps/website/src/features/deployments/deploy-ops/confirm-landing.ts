/**
 * @file Confirms an accepted deploy from the status reads that already happen.
 *
 * Acceptance writes a `started` ledger row. That row keeps the provider's deploy id so a later read
 * can be matched to it: a healthy read of any other run says nothing about this one. Every other
 * outcome leaves the row as it is.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { DeployOpsRegistry, DeployOpsStatus, LoadedDeployOps } from '@jini-ai/devops/deploy';
import type { PublishHistoryEntry, PublishHistoryStore } from '@jini-ai/devops/deploy/site/static-publish/publish-history';

export interface LandingPorts {
  loadDeployOps: (ctx: { workspaceId: string }) => Promise<DeployOpsRegistry>;
  publishHistoryStore?: PublishHistoryStore;
}

interface Ledger { store: PublishHistoryStore; workspaceId: string; runIds: Map<string, string> }
interface Read { platform: string; target: string; runId: string | undefined; status: DeployOpsStatus }

const keyOf = (platform: string, target: string) => JSON.stringify([platform, target]);

/** Adds the deploy id the platform module returned, which the row writer does not pass on. */
function keepingDeployIds({ store, runIds }: Ledger): PublishHistoryStore {
  return {
    listDestinationHistory: input => store.listDestinationHistory(input),
    getLast: input => store.getLast(input),
    list: input => store.list(input),
    listLiveUrls: input => store.listLiveUrls(input),
    recordSuccess: ({ workspaceId, entry }) => {
      const key = keyOf(entry.target, entry.projectName);
      const deploymentId = entry.status === "started" ? runIds.get(key) : undefined;
      runIds.delete(key);
      return store.recordSuccess({ workspaceId, entry: deploymentId ? { ...entry, deploymentId } : entry });
    },
  };
}

function matchesLanding({ row, platform, target }: { row: PublishHistoryEntry; platform: string; target: string }) {
  return row.kind === "deploy" && row.target === platform && row.projectName === target;
}

function confirmedUrl({ recordedUrl, providerUrl }: { recordedUrl: string; providerUrl: string | undefined }): string {
  return recordedUrl || (providerUrl?.startsWith("https://") ? providerUrl : "");
}

/** O(destinations), and only on a healthy read. */
async function confirm({ store, workspaceId }: Ledger, { platform, target, runId, status }: Read): Promise<void> {
  if (status.state !== "healthy") return;
  const rows = await store.listDestinationHistory({ workspaceId });
  const row = rows.find(row => matchesLanding({ row, platform, target }));
  // Without a requested run, some platforms name the deployment they read as the first item.
  if (row?.status !== "started" || !row.deploymentId || row.deploymentId !== (runId ?? status.items[0]?.id)) return;
  const url = confirmedUrl({ recordedUrl: row.url, providerUrl: status.url });
  await store.recordSuccess({ workspaceId, entry: { ...row, url, reachable: true, status: "confirmed" } });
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
export function confirmingLandings({ loadDeployOps, publishHistoryStore }: LandingPorts, { workspaceId }: { workspaceId: string }): LandingPorts {
  if (!publishHistoryStore) return { loadDeployOps, publishHistoryStore };
  const ledger: Ledger = { store: publishHistoryStore, workspaceId, runIds: new Map() };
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
