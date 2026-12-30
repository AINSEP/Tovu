import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, requireToolPermission,
  ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolExecutionOptions,
} from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { peerDeleteRoute, peerUpdateRoute } from "@jini-ai/cms/admin-http/routes/publish-content/peers";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { createToolHumanConfirmer } from "#src/assistant/tool-approval-policy";
import { namedPublishPeerMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { requestPeerCredential } from "./publish-peer-credential-card.js";
import { namedPeerMutationPorts } from "./modules/publish-content-transport.js";

const DOMAIN = "publish-peer-management";
const CREATE = "publish_content_create_peer";
const ROTATE = "publish_content_rotate_peer_key";
const RENAME = "publish_content_rename_peer";
const DELETE = "publish_content_delete_peer";
const PERMISSION = "publish_content.apply";
const selector = { peerId: { type: "string", description: "The peer ID shown by publish_content_list_peers." } } as const;
const risk: DerivedRiskByToolId = new Map([[CREATE, "mutates-durable-state"], [ROTATE, "mutates-durable-state"], [RENAME, "mutates-durable-state"], [DELETE, "deletes-durable-state"]]);
export const namedPublishPeerCatalog = indexCatalogById<AgentToolDefinition>({ catalog: [
  { name: CREATE, description: "Add a named content publishing peer such as a staging site. Provide its label, base URL and remote workspace ID. The operator enters the publishing API key in the secure credential form. Use publish_content_connect for the keyless live destination handshake.",
    authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state",
    inputSchema: { type: "object", additionalProperties: false, required: ["label", "baseUrl", "remoteWorkspaceId"], properties: {
      label: { type: "string" }, baseUrl: { type: "string" }, remoteWorkspaceId: { type: "string" },
    } }, inputExample: { label: "Staging", baseUrl: "https://staging.example.test", remoteWorkspaceId: "staging-site" } },
  { name: ROTATE, description: "Replace the API key stored for a named publishing peer. Pass its peerId from publish_content_list_peers. To move the peer, include the new base URL or remote workspace ID. The operator enters a replacement key in the secure form for the displayed destination.",
    authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state",
    inputSchema: { type: "object", additionalProperties: false, required: ["peerId"], properties: {
      ...selector, baseUrl: { type: "string", description: "New destination URL; omit to keep the current address." },
      remoteWorkspaceId: { type: "string", description: "New remote workspace ID; omit to keep the current workspace." },
    } }, inputExample: { peerId: "example-peer" } },
  { name: RENAME, description: "Change the label of a named publishing peer. Its saved credential and address stay in place.",
    authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state",
    inputSchema: { type: "object", additionalProperties: false, required: ["peerId", "label"], properties: { ...selector, label: { type: "string" } } },
    inputExample: { peerId: "example-peer", label: "Staging" } },
  { name: DELETE, description: "Ask the operator to remove a named publishing peer. Use publish_content_disconnect to disconnect the live destination and reverse its publishing grant.",
    authorization: { permission: PERMISSION }, sideEffects: "deletes-durable-state",
    inputSchema: { type: "object", additionalProperties: false, required: ["peerId"], properties: selector }, inputExample: { peerId: "example-peer" } },
] });

type Deps = Parameters<typeof namedPeerMutationPorts>[0]["deps"];
type Ports = ReturnType<typeof namedPeerMutationPorts>;

function authorizePeer({ ports, ctx }: { ports: Ports; ctx: ToolExecutionContext }) {
  // The admin transport authorizes with no entity scope. Keep that same boundary here.
  return ({ permission }: { permission: string }) => requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: ports.authorize }), workspaceId: ports.workspaceId, principalId: ctx.principal.id, permission,
  });
}

const PEER_INPUT_REASONS: ReadonlyMap<number, string> = new Map([
  [400, "Check that the publishing peer label is non-empty and within the allowed length."],
  [404, "The publishing peer was not found. Use publish_content_list_peers to find its ID."],
  [409, "That publishing peer label is already in use. Choose a different label."],
]);

/** Keep expected route refusals actionable without exposing route bodies to the model. */
async function withPeerInputRefusals<T>({ run }: { run: () => T | Promise<T> }): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const message = error instanceof RouteRefusalError ? PEER_INPUT_REASONS.get(error.response.status) : undefined;
    if (message) throw new ToolInputError({ message }, { cause: error });
    throw error;
  }
}

async function renamePeer({ ports, ctx }: { ports: Ports; ctx: ToolExecutionContext }) {
  const input = requireInputRecord({ input: ctx.input });
  const peerId = requireString({ input, key: "peerId" });
  const label = requireString({ input, key: "label" });
  ctx.signal.throwIfAborted();
  const result = await withPeerInputRefusals({ run: () => peerUpdateRoute.handle({
    input: { peerId, fields: { label } }, deps: ports, authorize: authorizePeer({ ports, ctx }),
  }) });
  if (!result.ok) throw new ToolInputError({ message: "Could not rename the publishing peer." });
  ctx.noteDurableChange?.();
  // The browser summary carries a masked key and full address. Chat needs only the label and status.
  const { peer } = result.value;
  return { id: peer.id, label: peer.label, hasSavedKey: peer.hasCredential };
}

async function deletePeer({ ports, ctx, surfaces }: { ports: Ports; ctx: ToolExecutionContext; surfaces: ChatDeleteSurfaceDeps }, options: ToolExecutionOptions = {}) {
  const authorize = authorizePeer({ ports, ctx });
  await authorize({ permission: PERMISSION });
  const peerId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "peerId" });
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    // This card has its own copy. The catalog summary is for discovery.
    description: "",
    toolId: DELETE, errorCode: "PUBLISH_PEER_DELETE", title: "Remove this publishing peer?",
    details: [{ label: "Publishing peer ID", value: peerId }], confirmLabel: "Remove peer", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { deleted: false, reason: decision.reason };
  ctx.signal.throwIfAborted();
  const result = await withPeerInputRefusals({ run: () => peerDeleteRoute.handle({ input: { peerId }, deps: ports, authorize }) });
  if (!result.ok) throw new ToolInputError({ message: "Could not remove the publishing peer." });
  ctx.noteDurableChange?.();
  return { deleted: true };
}

export function contributeNamedPublishPeerTools(_required = {}, _optional = {}): ToolContributor<Deps, ChatDeleteSurfaceDeps> {
  return { domain: DOMAIN, risk, build: (deps, surfaces) => {
    const ports = namedPeerMutationPorts({ deps });
    return buildDomainRegistrations({
      domain: DOMAIN, catalogModule: "server/runtime/composition/named-publish-peer-tools.ts", catalog: namedPublishPeerCatalog, metadata: namedPublishPeerMetadata, derivedRisk: risk,
      handlers: {
        [CREATE]: (ctx, options) => requestPeerCredential({ deps, surfaces, ctx, mode: "create", authorize: authorizePeer({ ports, ctx }) }, options),
        [ROTATE]: (ctx, options) => requestPeerCredential({ deps, surfaces, ctx, mode: "rotate", authorize: authorizePeer({ ports, ctx }) }, options),
        [RENAME]: ctx => renamePeer({ ports, ctx }), [DELETE]: (ctx, options) => deletePeer({ ports, ctx, surfaces }, options),
      },
    });
  } };
}
