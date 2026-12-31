/**
 * @file The one read projection of the publish history, shared by the admin route and the assistant
 * tool so both word a deploy the same way.
 */
import { buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, adaptLegacyAuthorize, requireToolPermission, ToolInputError,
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

/** The rows left after filtering, plus whether the store's page was full, so records past it may exist unseen. */
async function readHistoryPage(
  { store, workspaceId }: { store: Pick<PublishHistoryStore, "list">; workspaceId: string },
  { kind }: { kind?: "deploy" } = {},
): Promise<{ rows: PublishHistoryRow[]; pageFull: boolean }> {
  const entries = await store.list({ workspaceId, limit: MAX_PUBLISH_HISTORY_LIST_LIMIT });
  // The ledger is append-only, so a finished deploy still has its earlier acceptance row.
  const finished = new Set(entries.filter(entry => ["confirmed", "failed", "stopped"].includes(entry.status)).map(deployKey));
  const rows = entries.filter(entry => kind === undefined || entry.kind === kind)
    .filter(entry => !(entry.status === "started" && entry.deploymentId && finished.has(deployKey(entry)))).map(toRow);
  return { rows, pageFull: entries.length >= MAX_PUBLISH_HISTORY_LIST_LIMIT };
}

/** Newest first. The store cannot filter by kind, so a kind is picked out of its largest bounded page. */
export async function readPublishHistory(
  { store, workspaceId }: { store: Pick<PublishHistoryStore, "list">; workspaceId: string },
  { kind, limit = DEFAULT_PUBLISH_HISTORY_LIST_LIMIT }: { kind?: "deploy"; limit?: number } = {},
): Promise<PublishHistoryRow[]> {
  return (await readHistoryPage({ store, workspaceId }, { kind })).rows.slice(0, limit);
}

export const PUBLISH_HISTORY_TOOL_ID = "deployment_get_publish_history";

export const publishHistoryCatalog: readonly AgentToolDefinition[] = [{
  name: PUBLISH_HISTORY_TOOL_ID,
  description: [
    "List this site's recent publishes and app deploys, newest first.",
    "Returns: A deploy with status 'accepted' means the hosting platform took the request; it is not proof " +
      "the app is live. Check it with deployment_ops_status. When the result has `more`, the list may be " +
      "incomplete; `more` says why and whether a larger limit helps.",
  ].join("\n"),
  sideEffects: "none",
  authorization: { permission: "system.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {
    limit: { type: "integer", minimum: 1, maximum: MAX_PUBLISH_HISTORY_LIST_LIMIT, clamp: true, description: `How many to list, newest first. Default ${DEFAULT_PUBLISH_HISTORY_LIST_LIMIT}.` },
  } },
}];

export const publishHistoryRisk: DerivedRiskByToolId = new Map([[PUBLISH_HISTORY_TOOL_ID, "none"]]);

export interface PublishHistoryToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  publishHistoryStore?: Pick<PublishHistoryStore, "list">;
}

function requestedLimit(input: Record<string, unknown>): number {
  const limit = input.limit ?? DEFAULT_PUBLISH_HISTORY_LIST_LIMIT;
  if (typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= MAX_PUBLISH_HISTORY_LIST_LIMIT) return limit;
  throw new ToolInputError({ message: `limit must be a whole number from 1 to ${MAX_PUBLISH_HISTORY_LIST_LIMIT}.` });
}

/** Says when the list was cut: by the caller's limit, or by the store's bounded page, which no limit can get past. */
async function listForTool({ store, workspaceId }: { store: Pick<PublishHistoryStore, "list">; workspaceId: string }, { limit }: { limit: number }) {
  const { rows, pageFull } = await readHistoryPage({ store, workspaceId });
  if (rows.length <= limit) {
    if (!pageFull) return { ok: true, entries: rows };
    return { ok: true, entries: rows, more: `Only the newest ${MAX_PUBLISH_HISTORY_LIST_LIMIT} history records are read, so older publishes may exist that are not listed. A larger limit will not show them.` };
  }
  return { ok: true, entries: rows.slice(0, limit), more: `Only the newest ${limit} are listed. Call again with a larger limit (up to ${MAX_PUBLISH_HISTORY_LIST_LIMIT}) to see older ones.` };
}

export function buildPublishHistoryRegistrations(deps: PublishHistoryToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "deployments", catalogModule: "features/deployments/publish-history-read.ts", metadata: publishHistoryMetadata,
    catalog: indexCatalogById({ catalog: publishHistoryCatalog }), derivedRisk: publishHistoryRisk,
    handlers: { [PUBLISH_HISTORY_TOOL_ID]: async ctx => {
      const input = requireInputRecord({ input: ctx.input ?? {} });
      refuseUnexpectedKeys({ input, allowed: ["limit"] });
      const limit = requestedLimit(input);
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
        principalId: ctx.principal.id, permission: "system.read" }, { entityType: "deployments" });
      if (!deps.publishHistoryStore) return { ok: false, message: "Publish history is not available here. Open Deployment in the admin of the site you published from." };
      return listForTool({ store: deps.publishHistoryStore, workspaceId: deps.workspaceId }, { limit });
    } },
  });
}
