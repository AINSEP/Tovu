import type { PublishHistoryRecorder } from "@jini-ai/cms/publish/content/peer-transport";
import type { Clock } from "@jini-ai/core/primitives";
import type { requireToolPermission } from "@jini-ai/cms/core";
import type { GatewayDeps } from "../../contracts/core/gated-mutations/gateway.js";
import type { BuildPublishContentImportHooksInput as EngineImportHooksInput } from "@jini-ai/cms/publish/content/gated-hooks";
/** The import-hooks input, instantiated with this site's publish port bag. */
type BuildPublishContentImportHooksInput = EngineImportHooksInput<TovuPublishPorts>;
import type { PublishContentRunRepoPort } from "@jini-ai/cms/publish/content/run-repo";
import type { PublishContentPullDeps } from "./pull.js";
import type { PublishTrustProvisioningPort } from "@jini-ai/cms/publish/trust/provisioning";
import type { resolvePublishDestinationCredential } from "./destination-credential.js";
import type { PublishContentPeerRepoPort } from "@jini-ai/cms/publish/content/peer-registry";
import type { BeforeSaveHookPort } from "@jini-ai/cms/posts/post-before-save";
import type { OutboxPort } from "@jini-ai/core/contracts/events";
import type { CompositeBlobStoreRead } from "@jini-ai/cms/publish/content/composite-blob-source";
import type { PublishContentDeps } from "./type-registry.js";
import type { TovuPublishPorts } from "./tovu-publish-ports.js";
import type { EntryPublishPorts } from "@jini-ai/cms/entries/publish-ports";
import type { WidgetPublishPorts } from "@jini-ai/cms/widgets/publish-ports";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";



/** Publish planning needs the complete contributor ports, including taxonomy import lookups.
 * Other tools' read-only repo slices cannot describe these capabilities; composition supplies the
 * same concrete ports it supplies to the HTTP importer. */
interface PublishContentToolSources {
  postRepo: TovuPublishPorts["post"]["repo"];
  formDefinitionRepo: TovuPublishPorts["form"]["repo"];
  contentTypeRepo: TovuPublishPorts["content-type"]["repo"];
  contentTypeIndexProvisioner: TovuPublishPorts["content-type"]["indexProvisioner"];
  taxonomyRepo: TovuPublishPorts["taxonomy"]["taxonomies"];
  termRepo: TovuPublishPorts["taxonomy"]["terms"];
  entryTermRepo: TovuPublishPorts["taxonomy"]["entryTerms"];
  taxonomyRevisionRepo: TovuPublishPorts["taxonomy"]["revisions"];
  stampWatermark: TovuPublishPorts["taxonomy"]["stampWatermark"];
  entryRepo: EntryPublishPorts["entries"] & WidgetPublishPorts["entries"];
  entryRefsRepo: WidgetPublishPorts["entryRefs"];
  widgetBindingRepo: WidgetPublishPorts["bindings"];
  settingsRepo: TovuPublishPorts["site-setting"]["settings"];
  principalRepo: TovuPublishPorts["site-setting"]["principals"];
  presentationRepo: TovuPublishPorts["active-theme"]["presentation"];
  themes: TovuPublishPorts["active-theme"]["themes"];
}


export interface PublishContentToolDeps extends PublishContentPullDeps, PublishContentToolSources {
  /** The owning site's server port; missing configuration leaves assistant imports unobserved. */
  observability?: Pick<ObservabilityPort, "trackOperation">;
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
  workspaceId: string;
  authorize: PublishContentToolAuthorize;
  clock: Clock;
  idGen: { newId(): string };
  pluginBeforeSaveHook: BeforeSaveHookPort | undefined;
  outbox: OutboxPort | undefined;
  /** One-bag-per-type ports for callers supplying an explicit projection. Production uses
   *  makePublishContentDeps so pulls share the HTTP importer's complete projection. */
  publishContentPorts?: Partial<TovuPublishPorts>;
  /** Needed by the shared production content projection for theme-file pulls. */
  fileBlobIndex: NonNullable<TovuPublishPorts["theme-files"]["fileBlobIndex"]>;
  mediaRepo: TovuPublishPorts["media"]["repo"];
  workspaceRepo: { findById(required: { id: string }, optional?: {}): Promise<{ name?: string } | null> };
  publishContentPeerRepo: PublishContentPeerRepoPort;
  publishHistoryStore?: PublishHistoryRecorder;
  publishContentPeerHttpClient: Parameters<typeof resolvePublishDestinationCredential>[0]["deps"]["httpClient"];
  siteAssistantSecretSealer: Parameters<typeof resolvePublishDestinationCredential>[0]["deps"]["sealer"];
  siteAssistantSecretKeyring: Parameters<typeof resolvePublishDestinationCredential>[0]["deps"]["keyring"];
  /** The assembled committed-config provisioning port, bound once at the tool composition root
   *  (`server/runtime/composition/tool-catalog-manifest.ts`) so the assistant's connect and the
   *  HTTP dialog's connect write the same file. Tests pass a fake. Optional only because the shared
   *  route-deps bag does not carry it; {@link requirePublishTrustProvisioning} refuses when absent. */
  publishTrustProvisioning?: PublishTrustProvisioningPort;
  /** Test seam. Absent in production, where the repo's own deploy config is read. */
  findPublishCandidate?: () => Promise<string | null>;
}


type PublishContentToolAuthorize = Parameters<typeof requireToolPermission>[0]["authorize"];
