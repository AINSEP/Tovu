import { buildExportBundle } from "@jini-ai/cms/publish/content/export-bundle";
import type { ApprovalPreconditionPort } from "@jini-ai/core";
import { approvalInputString, digestApprovalPrecondition } from "../../contracts/core/approval-revision.js";
import type { PublishContentToolDeps } from "./tool-deps.js";
import type { TovuPublishPorts } from "./tovu-publish-ports.js";
import { buildPublishContentCatalog } from "./type-registry.js";

type PublishApprovalDeps = Pick<PublishContentToolDeps, "workspaceId" | "authorize" | "clock" | "idGen" | "makePublishContentDeps" | "publishContentPeerRepo"> & {
  publishContentPorts?: Partial<TovuPublishPorts>;
};

/**
 * The revision a `publish_content_publish` card stands for: every local item this person may
 * publish, by content hash, plus the saved destinations. An edit to any item, or a destination
 * added, removed or re-connected while the card is open, makes the approval stale. The read is
 * local: it packs the export in memory and stages nothing on the destination.
 * @complexity O(t + e) per capture, as `buildExportBundle`, plus one peer list read.
 */
export function publishContentApproval(deps: PublishApprovalDeps, _optional: Record<string, never> = {}): ApprovalPreconditionPort {
  return digestApprovalPrecondition({
    resourceKey: "publish-content",
    targetOf: ({ input }) => approvalInputString({ input, key: "peerId" }, { fallback: "default" }),
    read: async ({ ctx }) => {
      const peers = await deps.publishContentPeerRepo.listByWorkspace({ workspaceId: deps.workspaceId });
      const bundle = await buildExportBundle({ deps: {
        workspaceId: deps.workspaceId, principalId: ctx.principal.id, authorize: deps.authorize,
        catalog: { build: buildPublishContentCatalog }, sourceLabel: deps.workspaceId,
        publishContentDeps: deps.makePublishContentDeps?.() ?? { workspaceId: deps.workspaceId, clock: deps.clock, idGen: deps.idGen, ports: deps.publishContentPorts ?? {} },
      } });
      return {
        peers: peers.map(peer => [peer.id, peer.baseUrl, peer.remoteWorkspaceId, peer.updatedAt]),
        entities: bundle.entities.map(entity => [entity.entityType, entity.id, entity.contentHash]),
        skipped: bundle.skipped.length,
      };
    },
  });
}
