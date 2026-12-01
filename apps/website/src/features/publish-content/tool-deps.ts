import type { PublishHistoryRecorder } from "@jini-ai/cms/publish/content/peer-transport";
import type { requireToolPermission } from "@jini-ai/cms/core";
import type { GatewayDeps } from "../../contracts/core/gated-mutations/gateway.js";
import type { BuildPublishContentImportHooksInput as EngineImportHooksInput } from "@jini-ai/cms/publish/content/gated-hooks";
import type { PublishContentRunRepoPort } from "@jini-ai/cms/publish/content/run-repo";
import type { PublishContentPullDeps } from "./pull.js";
import type { PublishTrustProvisioningPort } from "@jini-ai/cms/publish/trust/provisioning";
import type { BeforeSaveHookPort } from "@jini-ai/cms/posts/post-before-save";
import type { OutboxPort } from "@jini-ai/core/contracts/events";
import type { CompositeBlobStoreRead } from "@jini-ai/cms/publish/content/composite-blob-source";
import type { PublishContentDeps } from "./type-registry.js";
import type { ContentPublishSources, TovuPublishPorts } from "./tovu-publish-ports.js";

/** The import-hooks input instantiated with this site's publish ports. */
type BuildPublishContentImportHooksInput = EngineImportHooksInput<TovuPublishPorts>;

export interface PublishContentToolDeps extends PublishContentPullDeps, Omit<ContentPublishSources, "workspaceId"> {
  blobStore: PublishContentPullDeps["blobStore"] & CompositeBlobStoreRead;
  gatedMutations: { gatewayDeps: GatewayDeps };
  publishContentBaselineRepo: BuildPublishContentImportHooksInput["baselineRepo"];
  publishContentRunRepo: PublishContentRunRepoPort;
  publishContentApplyPort: BuildPublishContentImportHooksInput["applyPort"];
  publishContentSeedHash?: BuildPublishContentImportHooksInput["getSeedHash"];
  restorePointsRepo: BuildPublishContentImportHooksInput["restorePointsRepo"];
  dbOps: BuildPublishContentImportHooksInput["dbOps"] & {
    getCapabilities(): Promise<{ restorePoint: { costClass: "cheap" | "expensive" | "unavailable" } }>;
  };
  /** Composition injects the SAME projection the HTTP importer uses, without a feature->server import. */
  makePublishContentDeps?: () => PublishContentDeps;
  authorize: PublishContentToolAuthorize;
  pluginBeforeSaveHook: BeforeSaveHookPort | undefined;
  outbox: OutboxPort | undefined;
  /** Needed by the shared production content projection for theme-file pulls. */
  fileBlobIndex: NonNullable<TovuPublishPorts["theme-files"]["fileBlobIndex"]>;
  mediaRepo: TovuPublishPorts["media"]["repo"];
  workspaceRepo: { findById(required: { id: string }, optional?: {}): Promise<{ name?: string } | null> };
  publishHistoryStore?: PublishHistoryRecorder;
  /** The assembled committed-config provisioning port, bound once at the tool composition root
   *  (`server/runtime/composition/tool-catalog-manifest.ts`) so the assistant's connect and the
   *  HTTP dialog's connect write the same file. Tests pass a fake. Optional only because the shared
   *  route-deps bag does not carry it; {@link requirePublishTrustProvisioning} refuses when absent. */
  publishTrustProvisioning?: PublishTrustProvisioningPort;
  /** Test seam. Absent in production, where the repo's own deploy config is read. */
  findPublishCandidate?: () => Promise<string | null>;
}

type PublishContentToolAuthorize = Parameters<typeof requireToolPermission>[0]["authorize"];
