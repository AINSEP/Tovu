import { CONTENT_HASH_VERSION } from "@jini-ai/cms/publish/content/content-hash";
import { entityKey, type PublishContentBundle, type PublishContentOutcomeRow } from "@jini-ai/cms/publish/content/plan-rows";
import { planImport } from "@jini-ai/cms/publish/content/planner";
import { buildPublishContentCatalog, type PublishContentDeps } from "#src/features/publish-content/type-registry";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { copyTypes } from "./site-copy-snapshot.js";

export type CopyState = "new" | "unchanged" | "there" | "here" | "conflict" | "removed" | "blocked";
export interface CopyRow {
  entityType: string;
  entityId: string;
  key: string;
  state: CopyState;
  label: string | null;
  reason: string | null;
  trash?: { tool: "trash_item"; input: { entityType: string; entityId: string } };
}

interface Address { entityType: string; entityId: string }
interface Agreement extends Address { hashAtLastSync: string; hashVersion: number }

/** One current baseline per key, never the publish run log. */
async function agreements(kernel: ContentKernel, workspaceId: string, principal: string) {
  const rows = await kernel.run(db => db.selectFrom("publish_content_baselines")
    .select(["entity_type as entityType", "entity_id as entityId", "hash_at_last_sync as hashAtLastSync", "hash_version as hashVersion"])
    .where("workspace_id", "=", workspaceId).where("peer_principal_id", "=", principal)
    .where("hash_version", "=", CONTENT_HASH_VERSION).execute());
  return new Map(rows.map(row => [entityKey(row), row]));
}

function displayState(row: PublishContentOutcomeRow, sourceUnchanged: boolean, known: boolean): CopyState {
  switch (row.outcome) {
    case "created": return known ? "blocked" : "new";
    case "unchanged": return "unchanged";
    case "applied": return "there";
    case "conflict": return sourceUnchanged ? "here" : "conflict";
    case "blocked": return row.sourceReplacement ? "conflict" : "blocked";
    default: return "blocked";
  }
}

function displayRow(row: PublishContentOutcomeRow, baseline: Map<string, Agreement>, incoming: Map<string, string>): CopyRow {
  const key = entityKey(row);
  const state = displayState(row, baseline.get(key)?.hashAtLastSync === incoming.get(key), baseline.has(key));
  return { key, state, entityType: row.entityType, entityId: row.entityId, label: row.entityLabel, reason: state === "blocked" ? row.reason ?? "This item was removed here. Restore it from Trash before updating it." : null };
}

function removal({ entityType, entityId }: Address): CopyRow {
  const kind = entityType === "page" ? "post" : entityType === "collection-entry" ? "entry" : entityType;
  const row: CopyRow = { entityType, entityId, key: entityKey({ entityType, entityId }), state: "removed", label: null, reason: null };
  // The existing tool owns the card, delegate permissions, live version check and Trash service.
  if (["post", "media", "widget", "entry", "menu", "taxonomy", "term", "form", "redirect"].includes(kind)) row.trash = { tool: "trash_item", input: { entityType: kind, entityId } };
  return row;
}

/** Address replacement would retire a different item. Copy updates offer removal
 * only through the existing Trash card, never via an overwrite selection. */
export function copyCatalog(deps: PublishContentDeps) {
  const catalog = buildPublishContentCatalog(deps);
  const handlers = catalog.handlers.map(handler => ({
    ...handler, planRetire: async () => null, seedHash: async () => null,
  }));
  return { ...catalog, handlers, handlerByType: new Map(handlers.map(handler => [handler.entityType, handler])) };
}

export async function planSiteCopy(input: {
  kernel: ContentKernel; principal: string; publish: PublishContentDeps; bundle: PublishContentBundle;
  hasBlob: (required: { sha256: string }) => Promise<boolean>;
}): Promise<CopyRow[]> {
  const { publish, bundle, kernel, principal, hasBlob } = input;
  const baseline = await agreements(kernel, publish.workspaceId, principal);
  const report = await planImport({ bundle, deps: {
    publishContentDeps: publish, catalog: { build: copyCatalog }, hasBlob,
    getBaseline: async address => baseline.get(entityKey(address)) ?? null,
  } });
  if (report.refused) throw new Error(report.refusalReason ?? "This copy cannot be compared.");
  const incoming = new Map(bundle.entities.map(e => [entityKey({ entityType: e.entityType, entityId: e.id }), e.contentHash]));
  const rows = report.rows.map(row => displayRow(row, baseline, incoming));
  const { handlerByType } = buildPublishContentCatalog(publish);
  for (const [key, previous] of baseline) {
    if (incoming.has(key) || !copyTypes.has(previous.entityType)) continue;
    if (await handlerByType.get(previous.entityType)?.inspect({ id: previous.entityId })) rows.push(removal(previous));
  }
  return rows;
}
