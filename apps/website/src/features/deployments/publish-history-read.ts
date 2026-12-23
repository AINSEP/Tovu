/**
 * @file The one read projection of the publish history, shared by the admin route and the assistant
 * tool so both word a deploy the same way.
 */
import { buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, adaptLegacyAuthorize, requireToolPermission,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolRegistration } from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { PublishHistoryEntry, PublishHistoryStore } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { DEFAULT_PUBLISH_HISTORY_LIST_LIMIT, MAX_PUBLISH_HISTORY_LIST_LIMIT } from "@tovu/contracts/publish-history-list-limit";

import { publishHistoryMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";

export interface PublishHistoryRow {
  kind: string;
  target: string;
  projectName: string;
  url: string;
  status: string;
  publishedAt: string;
  triggeredBy: PublishHistoryEntry["triggeredBy"];
  reachable?: boolean;
  deploymentId?: string;
}

function toRow(entry: PublishHistoryEntry): PublishHistoryRow {
  const kind = entry.kind ?? "static";
  return {
    kind, target: entry.target, projectName: entry.projectName, url: entry.url, publishedAt: entry.publishedAt, triggeredBy: entry.triggeredBy,
    // A deploy row is written when the host takes the request; "started" would read as a running app.
    status: entry.status === "started" ? "accepted" : entry.status,
    // Nothing probes a deploy's URL, so its stored `reachable: false` is not a finding about the app.
    ...(kind === "deploy" ? {} : { reachable: entry.reachable }),
    ...(entry.deploymentId ? { deploymentId: entry.deploymentId } : {}),
  };
}

const deployKey = (entry: PublishHistoryEntry) => JSON.stringify([entry.target, entry.projectName, entry.deploymentId]);

/** Newest first. The store cannot filter by kind, so a kind is picked out of its largest bounded page. */
export async function readPublishHistory(
  { store, workspaceId }: { store: Pick<PublishHistoryStore, "list">; workspaceId: string },
  { kind }: { kind?: "deploy" } = {},
): Promise<PublishHistoryRow[]> {
  const entries = await store.list({ workspaceId, limit: MAX_PUBLISH_HISTORY_LIST_LIMIT });
  // The ledger is append-only, so a confirmed deploy still has its earlier acceptance row.
  const confirmed = new Set(entries.filter(entry => entry.status === "confirmed").map(deployKey));
  return entries.filter(entry => kind === undefined || entry.kind === kind)
    .filter(entry => !(entry.status === "started" && entry.deploymentId && confirmed.has(deployKey(entry))))
    .slice(0, DEFAULT_PUBLISH_HISTORY_LIST_LIMIT).map(toRow);
}

export const PUBLISH_HISTORY_TOOL_ID = "deployment_get_publish_history";

export const publishHistoryCatalog: readonly AgentToolDefinition[] = [{
  name: PUBLISH_HISTORY_TOOL_ID,
  description: "List this site's recent publishes and app deploys, newest first. A deploy with status 'accepted' means the hosting platform took the request; it is not proof the app is live. Check it with deployment_ops_status.",
  sideEffects: "none",
  authorization: { permission: "system.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}];

export const publishHistoryRisk: DerivedRiskByToolId = new Map([[PUBLISH_HISTORY_TOOL_ID, "none"]]);

export interface PublishHistoryToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  publishHistoryStore?: Pick<PublishHistoryStore, "list">;
}

export function buildPublishHistoryRegistrations(deps: PublishHistoryToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "deployments", catalogModule: "features/deployments/publish-history-read.ts", metadata: publishHistoryMetadata,
    catalog: indexCatalogById({ catalog: publishHistoryCatalog }), derivedRisk: publishHistoryRisk,
    handlers: { [PUBLISH_HISTORY_TOOL_ID]: async ctx => {
      refuseUnexpectedKeys({ input: requireInputRecord({ input: ctx.input ?? {} }), allowed: [] });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
        principalId: ctx.principal.id, permission: "system.read" }, { entityType: "deployments" });
      if (!deps.publishHistoryStore) return { ok: false, message: "Publish history is not available here. Open Deployment in the admin of the site you published from." };
      return { ok: true, entries: await readPublishHistory({ store: deps.publishHistoryStore, workspaceId: deps.workspaceId }) };
    } },
  });
}
