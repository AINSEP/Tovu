import { connectedPeerRepo } from "./peers.js";
import { bindPublishContentTools } from "@jini-ai/cms/publish/content/tool-bindings";
import { confirm as gatewayConfirm, execute as gatewayExecute, plan as gatewayPlan } from "#src/contracts/core/gated-mutations/gateway";
import { publishContentDerivedRisk } from "@jini-ai/cms/publish/content/tool-helpers";
import { buildPublishContentImportHooks, PublishContentBundleNotFoundError } from "@jini-ai/cms/publish/content/gated-hooks";
import { connectDestination, disconnectDestination, PublishTrustConnectError } from "@jini-ai/cms/publish/trust/connect";
import type { PublishContentToolDeps } from "./tool-deps.js";
import type { ToolContributor } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { PUBLISH_CONTENT_CONNECT_TOOL_ID, PUBLISH_CONTENT_PUBLISH_TOOL_ID, publishContentAgentToolCatalog } from "@jini-ai/cms/publish/content/agent-tools";
import { humanConfirmedToolHandler } from "../../contracts/core/human-confirm.js";
import { isNonArrayRecord, refuseUnexpectedKeysPort as refuseUnexpectedKeys } from "@jini-ai/core";
import { planHashOf, resolveActorClassIdentity } from "../../contracts/core/gated-mutations/composition.js";
import { PUBLISH_TRUST_WIRE } from "#src/contracts/core/publish-trust-wire";
import { PluginHookFailedError } from "@jini-ai/plugins/host";
import { toModelFacingPluginHookError } from "@jini-ai/plugins/host/hook-refusals";
import { PUBLISH_READINESS_COPY } from "./publish-readiness-copy.js";
import { pullAndStageFromPeer } from "./pull.js";
import { publishContentFromTool } from "./publish-tool.js";
import { buildPublishContentCatalog, listPublishContentContributors } from "./type-registry.js";
import type { PublishContentDeps } from "./type-registry.js";

/** Tovu's gated-mutation gateway (its own token store and TTL), handed to Jini as the host gateway. */
const TOVU_GATEWAY = { plan: gatewayPlan, confirm: gatewayConfirm, execute: gatewayExecute };

/** The package catalog with this host's `all` flag for publishing everything pending. */
export const hostPublishContentCatalog = publishContentAgentToolCatalog.map(tool => {
  if (tool.name !== PUBLISH_CONTENT_PUBLISH_TOOL_ID) return tool;
  const properties = { value: tool.inputSchema?.properties };
  return {
    ...tool,
    description: tool.description + "\nChoose items or types. Use all:true only for a request to publish all pending changes. Use excludeItems to leave entries out of that selection.",
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...(isNonArrayRecord(properties) ? properties.value : {}),
        all: { type: "boolean", description: "Publish all pending content when the user explicitly asks for everything." },
      },
    },
  };
});

// The engine supplies excludeItems in the accepted fields only for the publish call.
const refuseUnexpectedPublishKeys: typeof refuseUnexpectedKeys = (input, keys) =>
  refuseUnexpectedKeys(input, keys.includes("excludeItems") ? [...keys, "all"] : keys);

const { buildPublishContentRegistrations: buildTools } = bindPublishContentTools<PublishContentToolDeps>({
  resolveDeps: ({ routeDeps }) => ({ ...routeDeps, catalog: hostPublishContentCatalog, gateway: TOVU_GATEWAY, readinessCopy: PUBLISH_READINESS_COPY,
    listPublishContentContributors, buildPublishContentCatalog, planHashOf, resolveActorClassIdentity, publishTrustProtocol: PUBLISH_TRUST_WIRE,
    humanConfirmedToolHandler, refuseUnexpectedKeys: refuseUnexpectedPublishKeys, buildPublishContentImportHooks, PublishContentBundleNotFoundError,
    connectDestination, disconnectDestination, PublishTrustConnectError, isPluginHookFailedError: error => error instanceof PluginHookFailedError,
    toModelFacingPluginHookError: ({ err }) => toModelFacingPluginHookError({ err: err as PluginHookFailedError }),
    pullAndStageFromPeer: ({ input }) => pullAndStageFromPeer({ deps: routeDeps, input }),
    publishContentFromTool: ({ principalId }, input) => publishContentFromTool({ deps: routeDeps, principalId }, input),
  }),
}, {});

export function buildPublishContentRegistrations({ routeDeps, surfaces }: Parameters<typeof buildTools>[0], _options = {}) {
  const registrations = buildTools({ routeDeps, surfaces });
  if (!routeDeps.publishContentPeerRepo || !registrations.some(tool => tool.descriptor.id === PUBLISH_CONTENT_CONNECT_TOOL_ID)) return registrations;
  const connectedTools = buildTools({ routeDeps: { ...routeDeps, publishContentPeerRepo: connectedPeerRepo({ repo: routeDeps.publishContentPeerRepo }) }, surfaces });
  const connect = connectedTools.find(tool => tool.descriptor.id === PUBLISH_CONTENT_CONNECT_TOOL_ID);
  return registrations.map(tool => tool.descriptor.id === PUBLISH_CONTENT_CONNECT_TOOL_ID && connect ? connect : tool);
}

// RESTORED (w2-201 cut): the adapter is optional again — without one the host's own
// makePublishContentDeps projection is kept; needed by backstop-gaps-tool.test.ts.
export function contributePublishContentTools<TDeps extends PublishContentToolDeps = PublishContentToolDeps>(
  { buildPublishContentDeps }: { buildPublishContentDeps?: (deps: TDeps) => PublishContentDeps } = {},
): ToolContributor<TDeps, AssistantSurfaceDeps> {
  return {
    domain: "publish-content", risk: publishContentDerivedRisk,
    build: (deps, surfaces) => buildPublishContentRegistrations({
      routeDeps: { ...deps, ...(buildPublishContentDeps ? { makePublishContentDeps: () => buildPublishContentDeps(deps) } : {}) }, surfaces,
    }),
  };
}
