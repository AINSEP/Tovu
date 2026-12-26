import { connectedPeerRepo } from "./peers.js";
import { createPublishContentDisconnectTools } from "@jini-ai/cms/publish/content/disconnect-tool";
import { disconnectDestination, PublishTrustConnectError } from "@jini-ai/cms/publish/trust/connect";
import { requirePublishTrustProvisioning } from "@jini-ai/cms/publish/content/tool-registrations";
import type { PublishContentToolDeps } from "./tool-deps.js";

/** Only the ports the admin disconnect handler uses; no HTTP handshake or secret decryption. */
export type Deps = Pick<PublishContentToolDeps, "workspaceId" | "authorize" | "clock" | "idGen" | "publishContentPeerRepo" | "siteAssistantSecretKeyring" | "publishTrustProvisioning" | "findPublishCandidate">;

/**
 * @file Host binding for `@jini-ai/cms`'s `publish_content_disconnect` tool: supplies this app's
 * grant reversal (`publish-trust`'s `disconnectDestination` against the committed deploy config),
 * the error class and recovery copy for a failed settings write, and this file's path as the
 * catalog module recorded in the tool metadata.
 */
const { buildRegistrations: buildTools, contributePublishContentDisconnectTools: contributeTools } = createPublishContentDisconnectTools<Deps>({
  host: {
    catalogModule: "features/publish-content/disconnect-tool.ts",
    reverseGrant: ({ deps }) => disconnectDestination({ deps: { keyring: deps.siteAssistantSecretKeyring, provisioning: requirePublishTrustProvisioning({ deps }), workspaceId: deps.workspaceId } }),
    settingsWriteFailure: {
      isInstance: ({ error }) => error instanceof PublishTrustConnectError,
      message: "Publishing settings could not be saved. Check that this project's files can be written, then disconnect again.",
    },
  },
});


export function buildRegistrations(deps: Deps) {
  let connectedRepo: Deps["publishContentPeerRepo"] | undefined;
  return buildTools({
    ...deps,
    // Discovery only reads descriptors. The authorized handler resolves the guarded store.
    get publishContentPeerRepo() {
      return connectedRepo ??= connectedPeerRepo({ repo: deps.publishContentPeerRepo });
    },
  });
}

export function contributePublishContentDisconnectTools(): ReturnType<typeof contributeTools> {
  return { ...contributeTools(), build: buildRegistrations };
}
