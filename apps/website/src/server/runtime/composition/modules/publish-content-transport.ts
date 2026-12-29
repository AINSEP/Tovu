import { connectedPeerRepo } from "#src/features/publish-content/peers";
import { adminRouteMountOptions, adminRoutePortsWithoutEntity } from "#src/server/inbound/admin-http/admin-request-ports";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import {
  destinationConnectRoute, destinationDisconnectRoute, destinationReadRoute,
} from "@jini-ai/cms/admin-http/routes/publish-content/destination";
import {
  peerCreateRoute, peerDeleteRoute, peerListRoute, peerUpdateRoute, type PublishPeerErrorClasses,
} from "@jini-ai/cms/admin-http/routes/publish-content/peers";
import { peerPullRoute } from "@jini-ai/cms/admin-http/routes/publish-content/peer-transport";
import { connectAndRecordDestination, disconnectAndForgetDestination } from "@jini-ai/cms/publish/content/connect-destination";
import { createPublishContentPeer, deletePublishContentPeer, listPublishContentPeers, selectConnectedDestination, updatePublishContentPeer } from "@jini-ai/cms/publish/content/peer-registry";
import { PublishContentPeerDuplicateLabelError, PublishContentPeerNotFoundError, PublishContentPeerSecretStoreUnconfiguredError, PublishContentPeerValidationError } from "@jini-ai/cms/publish/content/peers";
import { PEER_EGRESS_HINT } from "#src/features/publish-content/peer-transport-binding";
import { pullAndStageFromPeer } from "#src/features/publish-content/pull";
import { listPublishContentContributors } from "#src/features/publish-content/type-registry";
import { connectDestination, disconnectDestination, PublishTrustConnectError } from "@jini-ai/cms/publish/trust/connect";
import { nowIso } from "@jini-ai/core/primitives";
import { PUBLISH_TRUST_WIRE } from "#src/contracts/core/publish-trust-wire";
import { PublishTrustHandshakeError } from "@jini-ai/cms/publish/trust/handshake-error";
import type { PublishTrustProvisioningPort } from "@jini-ai/cms/publish/trust/provisioning";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { PublishContentRouteDeps, PublishContentRouteRegistrar } from "#src/server/inbound/admin-http/routes/publish-content/deps";
import { registerPublishContentPeerPushRoutes } from "#src/server/runtime/composition/admin-http/peer-push";
import { knownPeerActionRefusal } from "@jini-ai/cms/admin-http/routes/publish-content/peer-transport";

/**
 * @file K1 (RT-K1-adm-publish-content, transport half): the publish-content peer CRUD and
 * zero-setup destination routes are Jini route specs (`@jini-ai/cms/admin-http/routes/publish-content/*`)
 * mounted behind the admin ports. `PublishContentRouteDeps` is read only here: each mount builds
 * that route's small deps, binding the host's peer store, sealer/keyring, publishing-trust handshake,
 * grant file and typed errors as collaborators read per request. Both families authorized through
 * `authorizeOrRespond` (`"guarded"`: a publishing credential answers from its grant).
 */

const PEER_ERRORS: PublishPeerErrorClasses = {
  validation: PublishContentPeerValidationError,
  duplicateLabel: PublishContentPeerDuplicateLabelError,
  notFound: PublishContentPeerNotFoundError,
  secretStoreUnconfigured: PublishContentPeerSecretStoreUnconfiguredError,
};

/** The write-side dependency bag, assembled per call so a later reassignment of a repo is honoured. */
function peerWriteDeps({ deps }: { deps: Pick<PublishContentRouteDeps, "publishContentPeerRepo" | "siteAssistantSecretSealer" | "siteAssistantSecretKeyring" | "clock" | "idGen"> }, _optional: Record<string, never> = {}) {
  return { repo: deps.publishContentPeerRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen };
}

/** Peer mutations share the route's existing identity scope and storage bindings across transports. */
export function namedPeerMutationPorts({ deps }: { deps: Parameters<typeof peerWriteDeps>[0]["deps"] & Pick<PublishContentRouteDeps, "workspaceId" | "authorize"> }, _optional = {}) {
  return {
    ...adminRoutePortsWithoutEntity({ deps }), peerErrors: PEER_ERRORS,
    updatePeer: (input: Parameters<typeof updatePublishContentPeer>[0]["input"]) => updatePublishContentPeer({ deps: peerWriteDeps({ deps }), input }),
    deletePeer: (input: { workspaceId: string; id: string }) => deletePublishContentPeer({ deps: { repo: deps.publishContentPeerRepo }, input }),
  };
}

/** Peer CRUD (list/create/update/delete), same order as before. An unmapped failure keeps the copy
 *  key the shared `mappedErrorResponse` used (`routes/publish-content/route-helpers`). */
export const registerPublishContentPeerRoutes: PublishContentRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  const base = namedPeerMutationPorts({ deps });
  const mount = adminRouteMountOptions({ operation: "routes/publish-content/route-helpers", authorization: "guarded" });
  const listPeers = (input: { workspaceId: string }, _o: Record<string, never> = {}) => listPublishContentPeers({ deps: { repo: deps.publishContentPeerRepo }, input });
  mountAdminJsonRoute({ app, errors, spec: peerListRoute, deps: { ...base, listPeers } }, mount);
  const createPeer = (input: Parameters<typeof createPublishContentPeer>[0]["input"], _o: Record<string, never> = {}) =>
    createPublishContentPeer({ deps: peerWriteDeps({ deps }), input });
  mountAdminJsonRoute({ app, errors, spec: peerCreateRoute, deps: { ...base, createPeer } }, mount);
  mountAdminJsonRoute({ app, errors, spec: peerUpdateRoute, deps: base }, mount);
  mountAdminJsonRoute({ app, errors, spec: peerDeleteRoute, deps: base }, mount);
};

/** The destination routes' host-only collaborators: the grant file and the deploy-config candidate. */
interface PublishDestinationDeps {
  readonly provisioning: PublishTrustProvisioningPort;
  /** The address to offer, from the repo's committed deploy config. */
  readonly findCandidate: () => Promise<string | null>;
}

/** Connect: the publishing-trust handshake writes the grant, then the peer row is recorded. */
function connectWith({ deps, own }: { deps: PublishContentRouteDeps; own: PublishDestinationDeps }, _optional: Record<string, never> = {}) {
  return ({ workspaceId, baseUrl, entityTypes }: { workspaceId: string; baseUrl: string; entityTypes: string[] }, _o: Record<string, never> = {}) => {
    const trustDeps = { httpClient: deps.publishContentPeerHttpClient, protocol: PUBLISH_TRUST_WIRE, keyring: deps.siteAssistantSecretKeyring, provisioning: own.provisioning, clock: deps.clock, nowIso, workspaceId };
    return connectAndRecordDestination({
      deps: {
        repo: connectedPeerRepo({ repo: deps.publishContentPeerRepo }), clock: deps.clock, idGen: deps.idGen,
        connectGrant: (input, _options: Record<string, never> = {}) => connectDestination({ deps: trustDeps, input }),
        reverseGrant: () => disconnectDestination({ deps: trustDeps }),
      },
      input: { workspaceId, baseUrl, entityTypes },
    });
  };
}

/** Disconnect: forget the peer row and reverse this computer's grant. */
function disconnectWith({ deps, own }: { deps: PublishContentRouteDeps; own: PublishDestinationDeps }, _optional: Record<string, never> = {}) {
  return ({ workspaceId }: { workspaceId: string }, _o: Record<string, never> = {}) => disconnectAndForgetDestination({
    deps: {
      repo: connectedPeerRepo({ repo: deps.publishContentPeerRepo }), clock: deps.clock, idGen: deps.idGen,
      reverseGrant: () => disconnectDestination({ deps: { keyring: deps.siteAssistantSecretKeyring, provisioning: own.provisioning, workspaceId } }),
    },
    input: { workspaceId },
  });
}

/**
 * Registers `GET`, `POST /connect` and `POST /disconnect` under
 * `/api/admin/v1/workspaces/:workspaceId/publish-content/destination`, same order as before.
 * @complexity O(1) per request beyond each handler's own cost.
 */
export function registerPublishContentDestinationRoutes(
  { app, deps, own, errors }: { app: Express; deps: PublishContentRouteDeps; own: PublishDestinationDeps; errors: RouteErrorPorts }, _options: Record<string, never> = {},
): void {
  const base = {
    ...adminRoutePortsWithoutEntity({ deps }),
    destinationErrors: { handshake: PublishTrustHandshakeError, notSaved: PublishTrustConnectError },
    findCandidate: () => own.findCandidate(),
  };
  const mount = adminRouteMountOptions({ operation: "routes/publish-content/destination", authorization: "guarded" });
  const findConnectedPeer = async ({ workspaceId }: { workspaceId: string }, _o: Record<string, never> = {}) =>
    selectConnectedDestination({ rows: await deps.publishContentPeerRepo.listByWorkspace({ workspaceId }) }) ?? null;
  mountAdminJsonRoute({ app, errors, spec: destinationReadRoute, deps: { ...base, findConnectedPeer } }, mount);
  const listPublishableTypes = () => listPublishContentContributors().map((contributor) => contributor.entityType);
  mountAdminJsonRoute({ app, errors, spec: destinationConnectRoute, deps: { ...base, listPublishableTypes, connectDestination: connectWith({ deps, own }) } }, mount);
  mountAdminJsonRoute({ app, errors, spec: destinationDisconnectRoute, deps: { ...base, disconnectDestination: disconnectWith({ deps, own }) } }, mount);
}

/**
 * The peer transport under `.../publish-content/peers/:peerId`, same order as before: the three
 * push route bindings (`composition/admin-http/peer-push.ts`), then `POST .../pull` as the Jini
 * spec. Pull's failures answer through `knownPeerActionRefusal` (its fixed sentence records the cause
 * through the route's reporter), else the redacted 500 under the copy
 * key `respondWithError` used (`routes/publish-content/route-helpers`).
 */
export const registerPublishContentPeerTransportRoutes: PublishContentRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  registerPublishContentPeerPushRoutes({ app, deps, errors });
  const pullAndStage = ({ peerId, principalId }: { peerId: string; principalId: string }) => pullAndStageFromPeer({ deps, input: { peerId, principalId } });
  mountAdminJsonRoute({ app, errors, spec: peerPullRoute, deps: { ...adminRoutePortsWithoutEntity({ deps }), peerActionRefusal: ({ error }) => knownPeerActionRefusal({ err: error }, { reporter: errors.reporter, egressHint: PEER_EGRESS_HINT }), pullAndStage } },
    { authorization: "guarded", failure: { operation: "routes/publish-content/route-helpers" } });
};
