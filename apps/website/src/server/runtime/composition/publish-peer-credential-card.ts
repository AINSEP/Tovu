import { refuseUnexpectedKeysPort, requireInputRecord, requireString, ToolInputError, type ToolExecutionContext, type ToolExecutionOptions } from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { hasForbiddenRawUrlCharacter } from "@jini-ai/core/contracts/server/verified-origin";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { VaultError, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { normalizePeerBaseUrl } from "@jini-ai/cms/publish/content/peer-url";
import { peerCreateRoute, peerUpdateRoute } from "@jini-ai/cms/admin-http/routes/publish-content/peers";
import { VaultPublishContentPeerRepo, type PublishContentPeerRepoPort } from "@jini-ai/cms/publish/content/peer-registry";
import { askThenReport } from "@jini-ai/daemon/surface-exchanges";
import { abortGuardedCredentialRepo } from "@jini-ai/integrations/vendor-credentials/abort-guarded-repo";
import { defineSecretCardTool } from "@jini-ai/ui/mcp-ui/secret-card";
import { CREDENTIAL_SAVE_TOOL_ID, SECRET_FORM_CARD_DEFINITIONS } from "#src/contracts/headless/index";
import { namedPeerMutationPorts } from "./modules/publish-content-transport.js";

type PeerDeps = Parameters<typeof namedPeerMutationPorts>[0]["deps"];
type PeerAddress = { baseUrl: string; remoteWorkspaceId: string };
type Source = { mode: "create"; label: string } & PeerAddress
  | { mode: "rotate"; label: string; peerId: string; revision: number; changes: Partial<PeerAddress> } & PeerAddress;
const PEER_CHANGED = "This peer changed while the key form was open. Reopen the form and check its destination.";

function readPeerUrl({ input }: { input: Record<string, unknown> }): string {
  const raw = requireString({ input, key: "baseUrl" });
  const url = normalizePeerBaseUrl({ raw: raw.trim(), hasForbiddenRawUrlCharacter });
  if ("error" in url) throw new ToolInputError({ message: url.error });
  return url.baseUrl;
}

function createTarget({ input }: { input: Record<string, unknown> }): Source {
  refuseUnexpectedKeysPort(input, ["label", "baseUrl", "remoteWorkspaceId"]);
  const label = requireString({ input, key: "label" });
  return { mode: "create", label, baseUrl: readPeerUrl({ input }), remoteWorkspaceId: requireString({ input, key: "remoteWorkspaceId" }) };
}

async function rotationTarget({ deps, input }: { deps: PeerDeps; input: Record<string, unknown> }): Promise<Source> {
  refuseUnexpectedKeysPort(input, ["peerId", "baseUrl", "remoteWorkspaceId"]);
  const peerId = requireString({ input, key: "peerId" });
  const { vault, binding } = deps.publishContentPeerRepo;
  const row = await vault.find({ workspaceId: deps.workspaceId, id: peerId });
  if (!row || row.kind !== binding.kind || row.ownerKey !== binding.ownerKey) throw new ToolInputError({ message: "This publishing peer was not found." });
  const { baseUrl, remoteWorkspaceId } = binding.parseMeta({ meta: row.meta });
  if (!row.sealed || typeof baseUrl !== "string" || typeof remoteWorkspaceId !== "string") {
    throw new ToolInputError({ message: "This peer has no manually saved key. Use publish_content_connect to repair a connected destination." });
  }
  const changes: Partial<PeerAddress> = {
    ...(Object.hasOwn(input, "baseUrl") ? { baseUrl: readPeerUrl({ input }) } : {}),
    ...(Object.hasOwn(input, "remoteWorkspaceId") ? { remoteWorkspaceId: requireString({ input, key: "remoteWorkspaceId" }) } : {}),
  };
  return { mode: "rotate", peerId, label: row.label, baseUrl, remoteWorkspaceId, ...changes, changes, revision: row.revision };
}

/** Bind the visible peer and the write to the same vault revision. The underlying write still does its own CAS. */
function reviewedPeerRepo({ repo, source, signal }: { repo: PublishContentPeerRepoPort; source: Source; signal: AbortSignal }) {
  if (source.mode === "create") return abortGuardedCredentialRepo({ store: repo, signal });
  const { vault, binding } = repo;
  const reviewed: VaultRepoPort = {
    find: async (input, options) => {
      const row = await vault.find(input, options);
      if (row?.revision !== source.revision) throw new ToolInputError({ message: PEER_CHANGED });
      return row;
    },
    list: vault.list.bind(vault),
    patchMeta: vault.patchMeta.bind(vault), delete: vault.delete.bind(vault),
    put: (input, options) => {
      signal.throwIfAborted();
      if (input.expectedRevision !== source.revision) throw new VaultError({ code: "conflict" });
      return vault.put(input, options);
    },
  };
  return new VaultPublishContentPeerRepo({ vault: reviewed, binding });
}

async function savePeer({ deps, source, apiKey, signal, authorize }: {
  deps: PeerDeps; source: Source; apiKey: string; signal: AbortSignal;
  authorize: (required: { permission: string }) => Promise<void>;
}) {
  const publishContentPeerRepo = reviewedPeerRepo({ repo: deps.publishContentPeerRepo, source, signal });
  const ports = namedPeerMutationPorts({ deps: { ...deps, publishContentPeerRepo } });
  const result = source.mode === "create"
    ? await peerCreateRoute.handle({ input: { body: { label: source.label, baseUrl: source.baseUrl, remoteWorkspaceId: source.remoteWorkspaceId, apiKey } }, deps: ports, authorize })
    : await peerUpdateRoute.handle({ input: { peerId: source.peerId, fields: { ...source.changes, apiKey } }, deps: ports, authorize });
  if (!result.ok) throw new ToolInputError({ message: "The publishing peer was not saved." });
  const { peer } = result.value;
  return { id: peer.id, label: peer.label, hasSavedKey: peer.hasCredential };
}

function safeSaveFailure(error: unknown): string | undefined {
  if (error instanceof ToolInputError) return error.message;
  if (error instanceof VaultError && error.code === "conflict") return PEER_CHANGED;
  if (!(error instanceof RouteRefusalError)) return undefined;
  switch (error.response.status) {
    case 400: return "Check the destination address, label, workspace ID and the key entered in the secure form.";
    case 403: return "You do not have permission to save this publishing peer.";
    case 404: return PEER_CHANGED;
    case 409: return "This peer changed while the form was open or its label is already in use.";
    case 503: return "Set up the site key before saving a publishing credential.";
    default: return undefined;
  }
}

export async function requestPeerCredential({ deps, surfaces, ctx, mode, authorize }: {
  deps: PeerDeps; surfaces?: AssistantSurfaceDeps; ctx: ToolExecutionContext; mode: Source["mode"];
  authorize: (required: { permission: string }) => Promise<void>;
}, optional: ToolExecutionOptions = {}) {
  await authorize({ permission: "publish_content.apply" });
  const input = requireInputRecord({ input: ctx.input });
  const source = mode === "create" ? createTarget({ input }) : await rotationTarget({ deps, input });
  if (ctx.run.scheduled || !surfaces?.surfaceExchanges) {
    throw new ToolInputError({ message: "A publishing key requires the operator's secure entry form in an interactive chat." });
  }
  // Reuse the existing credential exchange endpoint and secret field contract.
  const card = defineSecretCardTool({
    toolId: CREDENTIAL_SAVE_TOOL_ID,
    prepare: async () => source,
    form: ({ prep }) => ({
      title: prep.mode === "create" ? "Add publishing peer" : "Replace publishing peer key",
      description: "Enter the destination's publishing credential in this secure field.",
      details: [{ label: "Destination", value: prep.label }, { label: "Address", value: prep.baseUrl },
        { label: "Remote workspace", value: prep.remoteWorkspaceId }],
      fields: [{ kind: "string", name: "token", label: "Publishing API key", required: true, ...SECRET_FORM_CARD_DEFINITIONS.credential_save?.secretField }],
      submitLabel: "Save",
    }),
    save: ({ values, prep, signal }) => savePeer({ deps, source: prep, apiKey: String(values.token ?? ""), signal, authorize }),
    outcome: ({ run }) => {
      if (run.status === "saved") return { title: "Publishing peer saved", state: "success", message: "The credential was saved for this destination." };
      if (run.status === "failed") return { title: "Publishing peer could not be saved", state: "failure", message: run.safeMessage };
      return undefined;
    },
    result: ({ run }) => {
      if (run.status === "saved") {
        ctx.noteDurableChange?.();
        return { status: "saved", peer: run.saved };
      }
      return { status: run.status, ...(run.status === "failed" ? { reason: run.safeMessage } : {}) };
    },
  }, { uriHost: "tovu", safeError: safeSaveFailure });
  return card.handler({ surfaceExchanges: surfaces.surfaceExchanges, askThenReport })(ctx, optional);
}
