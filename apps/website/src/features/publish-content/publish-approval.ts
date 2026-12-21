import { buildExportBundle } from "@jini-ai/cms/publish/content/export-bundle";
import { selectConnectedDestination, type PublishContentPeerRecord } from "@jini-ai/cms/publish/content/peer-registry";
import type { PublishReportRow } from "@jini-ai/cms/publish/content/ui";
import type { PackedEntity } from "@jini-ai/cms/publish/transfer";
import type { ApprovalPreconditionPort } from "@jini-ai/core";
import { approvalInputRecord, approvalInputString, digestApprovalPrecondition } from "../../contracts/core/approval-revision.js";
import type { PublishContentToolDeps } from "./tool-deps.js";
import type { TovuPublishPorts } from "./tovu-publish-ports.js";
import { buildPublishContentCatalog } from "./type-registry.js";
import { applyPublishCriteria } from "./ui/index.js";

type PublishApprovalDeps = Pick<PublishContentToolDeps, "workspaceId" | "authorize" | "clock" | "idGen" | "makePublishContentDeps" | "publishContentPeerRepo"> & {
  publishContentPorts?: Partial<TovuPublishPorts>;
};

/** A list field of the frozen input. The publish itself rejects a malformed one; the card does not. */
function stringList({ input, key }: { input: unknown; key: string }, _optional: Record<string, never> = {}): readonly string[] {
  const value = approvalInputRecord({ input })[key];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** One packed item as the row the publish criteria match against: same key and names as the plan's. */
function candidateRow({ entity }: { entity: PackedEntity }, _optional: Record<string, never> = {}): PublishReportRow {
  const names = [entity.state.title, entity.state.slug, entity.displayLabel].filter((name): name is string => typeof name === "string" && name.length > 0);
  return {
    key: `${entity.entityType}:${entity.id}`, names, entityType: entity.entityType, entityTypeLabel: entity.entityType,
    entityId: entity.id, entityLabel: names[0] ?? entity.id, selectable: true, outcome: "created", disposition: "publish",
    dispositionLabel: "", reason: null, appliesOnExecute: true, overwritable: false, retiresLabel: null,
    referencedByLabels: [], includedFor: [], usedByNote: null, trashes: false,
  };
}

/** The items this call publishes, selected by the same criteria the publish applies. */
function selectedEntities({ entities, input }: { entities: readonly PackedEntity[]; input: unknown }, _optional: Record<string, never> = {}): readonly PackedEntity[] {
  const { deselectedKeys } = applyPublishCriteria({
    rows: entities.map(entity => candidateRow({ entity })),
    criteria: { types: stringList({ input, key: "types" }), items: stringList({ input, key: "items" }), excludeItems: stringList({ input, key: "excludeItems" }) },
  });
  return entities.filter(entity => !deselectedKeys.has(`${entity.entityType}:${entity.id}`));
}

/** The destination this call publishes to: the named one, else the connected or only one. */
function destinationOf({ peers, input }: { peers: readonly PublishContentPeerRecord[]; input: unknown }, _optional: Record<string, never> = {}): PublishContentPeerRecord | null {
  const peerId = approvalInputString({ input, key: "peerId" });
  if (peerId) return peers.find(peer => peer.id === peerId) ?? null;
  return selectConnectedDestination({ rows: peers }) ?? (peers.length === 1 ? peers[0] ?? null : null);
}

/**
 * The revision a `publish_content_publish` card stands for: the selected local items, by content
 * hash, plus the destination. An edit to one of them, an item joining or leaving the selection, or
 * the destination re-connected or removed while the card is open makes the approval stale; other
 * content and other destinations do not. The read is local: it packs the export in memory and
 * stages nothing on the destination.
 * @complexity O(t + e × items) per capture: `buildExportBundle`, the selection and one peer list read.
 */
export function publishContentApproval(deps: PublishApprovalDeps, _optional: Record<string, never> = {}): ApprovalPreconditionPort {
  return digestApprovalPrecondition({
    resourceKey: "publish-content",
    targetOf: ({ input }) => approvalInputString({ input, key: "peerId" }, { fallback: "default" }),
    read: async ({ ctx, input }) => {
      const peers = await deps.publishContentPeerRepo.listByWorkspace({ workspaceId: deps.workspaceId });
      const bundle = await buildExportBundle({ deps: {
        workspaceId: deps.workspaceId, principalId: ctx.principal.id, authorize: deps.authorize,
        catalog: { build: buildPublishContentCatalog }, sourceLabel: deps.workspaceId,
        publishContentDeps: deps.makePublishContentDeps?.() ?? { workspaceId: deps.workspaceId, clock: deps.clock, idGen: deps.idGen, ports: deps.publishContentPorts ?? {} },
      } });
      const destination = destinationOf({ peers, input });
      return {
        destination: destination && [destination.id, destination.baseUrl, destination.remoteWorkspaceId, destination.updatedAt],
        entities: selectedEntities({ entities: bundle.entities, input }).map(entity => [entity.entityType, entity.id, entity.contentHash]),
      };
    },
  });
}
