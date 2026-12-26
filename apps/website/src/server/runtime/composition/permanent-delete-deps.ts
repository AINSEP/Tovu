import { SOURCE_CONTROL_CREDENTIAL_DEPS } from "#src/features/source-control/store";
import { isBuiltInExternalMcpServer } from "@jini-ai/mcp/external/built-in-connections";
import { OwnerRequiredError } from "@jini-ai/user-management";
import { assertUserAccountAction, SelfDeleteError, callerMayManageUserTrash } from "@jini-ai/user-management/identity/delete-user-service";
import { identityServiceDepsFrom } from "#src/server/inbound/admin-http/routes/users/deps";
import { isDeepStrictEqual } from "node:util";
import { redactSecrets, ToolInputError } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { MediaNotFoundError, MediaStillReferencedError } from "@jini-ai/cms/media";
import { purgeMedia } from "@jini-ai/cms/media/site/purge-media";
import { deleteCustomCredential, describeCredential as describeCustomCredential } from "#src/features/custom-credentials/index";
import { deletePublishCredential } from "@jini-ai/devops/deploy/site/publish-credentials/store";
import { findPublishCredentialRecord } from "@jini-ai/devops/deploy/site/publish-credentials/store-resolution";
import { deleteSourceControlCredential, describeCredential as describeSourceControlCredential } from "@jini-ai/devops/source-control/site/store";
import { deleteExternalMcpServer } from "@jini-ai/mcp/federation/hosted";
import { notifyExternalMcpRosterChanged } from "#src/assistant/external-mcp-roster-change";
import { mayActOnEntityType } from "#src/features/trash/index";
import { loadTrashPostDisplayKinds } from "#src/features/trash/post-display-kinds";
import { type TrashItem } from "@jini-ai/cms/trash";
import type { PermanentDeletePlan } from "@jini-ai/cms/trash/permanent/tool-registrations";
import type { PermanentDeleteToolDeps } from "#src/features/permanent-delete/tool-registrations";
import type { PermanentDeleteToolId } from "@jini-ai/cms/trash/permanent/agent-tools";
import type { RouteDeps } from "#src/server/routes/types";

/** Host adapter only: the tools never import server or reach credential services directly. */
type Deps = Pick<RouteDeps,
  "workspaceId" | "authorize" | "clock" | "trash" | "registry" | "db" | "ownerPrincipalId" | "principalRepo" |
  "mediaRepo" | "entryRefsRepo" | "postRepo" | "assetBlobRepo" | "assetRenditionRepo" | "blobStore" | "forgetRemovedMedia" |
  "idGen" | "userRepo" | "sessionRepo" | "roleRepo" | "policyRepo" | "policyPermissionRepo" | "rolePolicyRepo" | "principalRoleRepo" | "principalPolicyRepo" | "passwordHasher" | "transactions" | "tokens" |
  "commentRepo" | "commentWriteService" | "externalMcpServerRepo" | "builtInExternalMcpServerIds" | "customCredentialSetRepo" |
  "vendorCredentialSetRepo" | "contentKernel" | "loadDeployTargets" | "sourceControlCredentialSetRepo"
>;
const PAGE_SIZE = 100;

/** Caller-correctable lookup refusal; never reveals a credential's secret material. */
function notFound({ toolId }: { toolId: string }, _optional = {}): ToolInputError {
  return new ToolInputError({ message: `${toolId}: item was not found. List the resource and check its id.` });
}

/**
 * Snapshot one resource without decrypting it. The private copy includes ciphertext so rotation
 * during the human wait invalidates consent, while the card exposes only the supplied label/id.
 * Reuses existing delete services; their internal transactions/default promotion remain intact.
 * @param spec - Loader, label formatter and existing deletion service for one fixed saved id.
 * @returns A card preview with an effect that rechecks the snapshot immediately before deleting.
 * @throws ToolInputError for missing or changed records. Service failures propagate to redaction.
 * @complexity O(s) copying/comparing a record of size s plus two indexed reads and service cost.
 */
async function recordPlan<T>(spec: {
  toolId: PermanentDeleteToolId; id: string; load(): Promise<T | null>;
  label(required: { record: T }, optional?: Record<string, never>): string; remove(): Promise<Record<string, unknown>>; warning?: string;
}): Promise<PermanentDeletePlan> {
  const found = await spec.load();
  if (!found) throw notFound({ toolId: spec.toolId });
  const snapshot = structuredClone(found);
  return {
    details: [{ label: "Count", value: "1" }, { label: "Item", value: `${spec.label({ record: found })} (${spec.id})` }],
    ...(spec.warning ? { warning: spec.warning } : {}),
    execute: async () => {
      const current = await spec.load();
      if (!current) throw notFound({ toolId: spec.toolId });
      if (!isDeepStrictEqual(current, snapshot)) {
        throw new ToolInputError({ message: `${spec.toolId}: item changed while confirmation was open. Request a new confirmation; nothing was deleted.` });
      }
      return spec.remove();
    },
  };
}

/**
 * Yield listed Trash rows through the public port. Entity-type filters keep user lookup scoped;
 * keyset pagination covers every page. No entity payload is ever parsed.
 * @complexity O(n) Trash rows in the requested kinds; O(100) transient page space.
 */
async function* listedTrashItems({ deps }: { deps: Deps }, { entityTypes }: { entityTypes?: string[] } = {}): AsyncGenerator<TrashItem> {
  let cursor: string | null = null;
  const now = deps.clock.nowIso();
  do {
    const page = await deps.trash.list({ workspaceId: deps.workspaceId, now, limit: PAGE_SIZE }, { cursor, ...(entityTypes ? { entityTypes } : {}) });
    yield* page.items;
    cursor = page.nextCursor;
  } while (cursor !== null);
}

/** Find one row without retaining the entire Trash; returns null when absent.
 * @complexity O(n) row comparisons, O(100) page space.
 */
async function findTrashItem({ deps, matches }: { deps: Deps; matches: (item: TrashItem) => boolean }, { entityTypes }: { entityTypes?: string[] } = {}): Promise<TrashItem | null> {
  for await (const item of listedTrashItems({ deps }, { entityTypes })) {
    if (matches(item)) return item;
  }
  return null;
}

/** Preserve the existing per-kind evaluator, with the dedicated permanent-delete force gates.
 * Self and seeded-owner protection applies to ALL Trash purge tools, not only user-delete.
 * @complexity O(1) plus one authorization/owner lookup.
 */
async function mayPurgeItem({ deps, item, principalId }: { deps: Deps; item: TrashItem; principalId: string }, _optional = {}): Promise<boolean> {
  if (item.entityType === "user") {
    const identity = identityServiceDepsFrom(deps);
    try {
      await assertUserAccountAction({ deps: identity, workspaceId: deps.workspaceId, principalId: item.entityId, action: "purge" },
        { callerPrincipalId: principalId, seededOwnerPrincipalId: await deps.ownerPrincipalId });
    } catch (error) {
      if (error instanceof SelfDeleteError || error instanceof OwnerRequiredError) return false;
      throw error;
    }
    return callerMayManageUserTrash({ deps: identity, workspaceId: deps.workspaceId, callerPrincipalId: principalId });
  }
  let forcePermission: string | null;
  if (item.entityType === "media") forcePermission = "media.delete.force";
  else if (item.entityType === "comment") forcePermission = "comments.delete.force";
  else forcePermission = null;
  if (forcePermission) {
    return (await deps.authorize({ workspaceId: deps.workspaceId, principalId, permission: forcePermission, entityType: item.entityType, entityId: item.entityId })).allowed;
  }
  return (await mayActOnEntityType({ deps, principalId, entityType: item.entityType, entityId: item.entityId })).allowed;
}

/**
 * Fix the reviewed selection before opening the card, then let Trash resolve/authorize each stored
 * row again inside purgeSelected. New arrivals and replacements cannot inherit old consent.
 * @throws ToolInputError when any selected row is unauthorized, before its title is shown.
 * @complexity O(k) authorization calls and snapshot space for k selected rows.
 */
async function trashPlan({ deps, toolId, items, principalId }: { deps: Deps; toolId: PermanentDeleteToolId; items: TrashItem[]; principalId: string }, _optional = {}): Promise<PermanentDeletePlan> {
  const snapshots = new Map(items.map(item => [item.id, structuredClone(item)]));
  for (const item of items) {
    if (!await mayPurgeItem({ deps, item, principalId })) throw new ToolInputError({ message: `${toolId}: permission denied for a selected Trash item. Nothing was deleted.` });
  }
  const postKinds = await loadTrashPostDisplayKinds({ db: deps.db, workspaceId: deps.workspaceId, items });
  const reviewedItems = items.map(item => ({
    kind: item.entityType === "post" ? postKinds.get(item.entityId) ?? item.entityType : item.entityType,
    title: item.displayTitle,
    // Tells two items with the same title apart, in words the person deciding can check in Trash.
    trashed: `Moved to Trash ${item.trashedAt.slice(0, 16).replace("T", " at ")} UTC`,
  }));
  return {
    // Jini owns scrollable detail rendering; keep the complete reviewed list in its native code block.
    details: [{ label: "Count", value: String(items.length) }, ...(toolId === "trash_empty"
      ? [{ label: "Trash items", value: reviewedItems.map(item => `${item.kind}: ${item.title}`).join("\n"), format: "code" as const }]
      : reviewedItems.map(item => ({ label: item.kind, value: item.title, description: item.trashed })))],
    execute: async () => {
      const current: TrashItem[] = [];
      for await (const item of listedTrashItems({ deps })) {
        if (toolId === "trash_empty" || snapshots.has(item.id)) current.push(item);
      }
      const currentById = new Map(current.map(item => [item.id, item]));
      if (currentById.size !== snapshots.size || [...snapshots].some(([id, snapshot]) => !isDeepStrictEqual(currentById.get(id), snapshot))) {
        throw new ToolInputError({ message: `${toolId}: target set changed while confirmation was open. Request a new confirmation; nothing was deleted.` });
      }
      const report = await deps.trash.purgeSelected({
        workspaceId: deps.workspaceId, ids: [...snapshots.keys()], actor: { principalId },
        authorizeItem: async ({ item }) => isDeepStrictEqual(item, snapshots.get(item.id)) && await mayPurgeItem({ deps, item, principalId }),
      });
      return { removed: report.purged > 0, purged: report.purged, results: report.results };
    },
  };
}

async function prepareUserTrash({ deps, toolId, id, principalId }: {
  deps: Deps; toolId: PermanentDeleteToolId; id: string; principalId: string;
}, _options = {}): Promise<PermanentDeletePlan> {
  if (id === principalId || id === await deps.ownerPrincipalId) throw new ToolInputError({ message: "identity_user_delete: cannot permanently delete yourself or the seeded owner." });
  const item = await findTrashItem({ deps, matches: item => item.entityId === id }, { entityTypes: ["user"] });
  if (!item) {
    const principal = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id });
    if (!principal) throw notFound({ toolId });
    throw new ToolInputError({ message: "identity_user_delete: user is not in Trash. Move the user to Trash first, then request permanent deletion." });
  }
  return trashPlan({ deps, toolId, items: [item], principalId });
}

/** Prepare the exact public Trash selection across every page. The single-user branch follows
 * the existing Trash-only deletion ladder. No new arrival inherits consent after preparation.
 * @complexity O(n) reads for n listed items, O(n) snapshot/card space for Empty Trash.
 */
async function prepareTrash({ deps, toolId, id, principalId }: { deps: Deps; toolId: PermanentDeleteToolId; id: string | null; principalId: string }, _optional = {}): Promise<PermanentDeletePlan> {
  if (toolId === "trash_empty") {
    const items: TrashItem[] = [];
    for await (const item of listedTrashItems({ deps })) items.push(item);
    if (items.length === 0) throw new ToolInputError({ message: "trash_empty: Trash is empty. Nothing to permanently delete." });
    return trashPlan({ deps, toolId, items, principalId });
  }
  if (id === null) throw notFound({ toolId });
  if (toolId === "identity_user_delete") return prepareUserTrash({ deps, toolId, id, principalId });
  const item = await findTrashItem({ deps, matches: item => item.id === id });
  if (!item) throw notFound({ toolId });
  return trashPlan({ deps, toolId, items: [item], principalId });
}

/**
 * Bind each confirmed effect to the same resource service the admin route uses. Credential lookups
 * never decrypt; publish-host lookup uses the current vendor table and deploy registry.
 * @param deps - Workspace-scoped ports from the host's composition root.
 * @returns Permission evaluator and preparation adapter for all nine permanent-delete tools.
 * @throws ToolInputError for missing targets, changed state and deletion-ladder refusals.
 * @complexity O(1) to compose; each preparation delegates the costs documented above.
 */
export function buildPermanentDeleteDeps(deps: Deps): PermanentDeleteToolDeps {
  return {
    workspaceId: deps.workspaceId, authorize: deps.authorize,
    // The trash ids return before the switch, which covers every other id; TypeScript cannot see
    // that through `includes`, so it would add `undefined` to the result type.
    prepare: (async (toolId, id, principalId) => {
      if (["trash_empty", "trash_purge_item", "identity_user_delete"].includes(toolId)) return prepareTrash({ deps, toolId, id, principalId });
      if (id === null) throw notFound({ toolId });
      const key = { workspaceId: deps.workspaceId, id };
      switch (toolId) {
        case "media_purge_asset":
          return prepareMediaPurge({ deps, toolId, id, principalId, key });
        case "comments_purge_comment":
          return prepareCommentPurge({ deps, toolId, id, principalId, key });
        case "external_mcp_delete":
          return prepareExternalMcpDelete({ deps, toolId, id, principalId, key });
        case "custom_credential_delete":
          return prepareCustomCredentialDelete({ deps, toolId, id, principalId, key });
        case "deployment_delete_provider_credential":
          return preparePublishCredentialDelete({ deps, toolId, id, principalId, key });
        case "source_control_delete_credential":
          return prepareSourceControlCredentialDelete({ deps, toolId, id, principalId, key });
        // Preserve the undefined fallback for runtime inputs outside this exhaustive union.
        default: return undefined as never;
      }
    }) as PermanentDeleteToolDeps["prepare"],
  };
}

function prepareMediaPurge({ deps, toolId, id, key }: { deps: Deps; toolId: PermanentDeleteToolId; id: string; principalId: string; key: Pick<Deps, "workspaceId"> & { id: string } }): Promise<PermanentDeletePlan> {
  

          return recordPlan({
            toolId, id, load: async () => {
              const asset = await deps.mediaRepo.findById(key);
              if (asset && asset.status !== "trashed") throw new ToolInputError({ message: "media_purge_asset: media must be trashed first. Use media_trash_asset, then request permanent deletion." });
              return asset;
            }, label: ({ record: asset }) => asset.title,
            warning: "The asset and renditions are permanently removed. Shared file bytes remain; unshared bytes follow the existing garbage-collection grace period.",
            remove: async () => {
              try {
                await purgeMedia({ deps: { mediaRepo: deps.mediaRepo, entryRefsRepo: deps.entryRefsRepo, postRepo: deps.postRepo, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore, clock: deps.clock }, input: key });
                await deps.forgetRemovedMedia(key);
                return { removed: true, id };
              } catch (error) {
                if (error instanceof MediaNotFoundError || error instanceof MediaStillReferencedError) throw new ToolInputError({ message: error.message });
                throw error;
              }
            },
          });
}

function prepareCommentPurge({ deps, toolId, id, principalId, key }: { deps: Deps; toolId: PermanentDeleteToolId; id: string; principalId: string; key: Pick<Deps, "workspaceId"> & { id: string } }): Promise<PermanentDeletePlan> {
  

          return recordPlan({ toolId, id, load: () => deps.commentRepo.findById(key), label: ({ record: comment }) => `Comment by ${comment.authorName}`, remove: async () => {
            const result = await deps.commentWriteService.purge({ ...key, actorPrincipalId: principalId, note: null });
            if (!result.ok) throw notFound({ toolId });
            return { removed: true, id };
          } });
}

/** The row is already gone, so a failed reload is not a failed delete: it only means the assistant may
 *  still hold the connection. @returns Whether a restart is still needed to end it. */
async function dropFromRunningAssistant({ serverId }: { serverId: string }, _optional = {}): Promise<boolean> {
  try {
    await notifyExternalMcpRosterChanged({ lowered: { serverIds: [serverId] } });
    return false;
  } catch (error) {
    const text = `[permanent-delete] MCP connection "${serverId}" was removed but the running assistant did not drop it; a restart ends it. ${String(error)}`;
    console.warn(redactSecrets({ input: text }, TOVU_ERROR_REDACTION_OPTIONS));
    return true;
  }
}

function prepareExternalMcpDelete({ deps, toolId, id }: { deps: Deps; toolId: PermanentDeleteToolId; id: string; principalId: string; key: Pick<Deps, "workspaceId"> & { id: string } }): Promise<PermanentDeletePlan> {
  

          if (isBuiltInExternalMcpServer({ serverId: id, ids: deps.builtInExternalMcpServerIds })) {
            throw new ToolInputError({ message: "built-in MCP connections cannot be removed" });
          }
          const serverKey = { workspaceId: deps.workspaceId, serverId: id };
          return recordPlan({ toolId, id, load: () => deps.externalMcpServerRepo.findByServerId(serverKey), label: ({ record: server }) => server.label ?? server.serverId,
            warning: "Deletes saved configuration and authentication. Its tools refuse future calls and are removed from the running assistant.",
            remove: async () => {
              if (!await deleteExternalMcpServer({ repo: deps.externalMcpServerRepo }, serverKey)) throw notFound({ toolId });
              return { removed: true, id, restartRequired: await dropFromRunningAssistant({ serverId: id }) };
            },
          });
}

function prepareCustomCredentialDelete({ deps, toolId, id, key }: { deps: Deps; toolId: PermanentDeleteToolId; id: string; principalId: string; key: Pick<Deps, "workspaceId"> & { id: string } }): Promise<PermanentDeletePlan> {
  

          // This site's own key, else the attached project key (deletion is refused while other sites use it).
          return recordPlan({ toolId, id, load: () => describeCustomCredential({ repo: deps.customCredentialSetRepo }, key), label: ({ record: credential }) => credential.label,
            warning: "Deletes the saved custom credential. The token is not revoked at its provider.",
            remove: async () => { await deleteCustomCredential({ repo: deps.customCredentialSetRepo }, key); return { removed: true, id }; } });
}

function preparePublishCredentialDelete({ deps, toolId, id, key }: { deps: Deps; toolId: PermanentDeleteToolId; id: string; principalId: string; key: Pick<Deps, "workspaceId"> & { id: string } }): Promise<PermanentDeletePlan> {
  

          return recordPlan({ toolId, id, load: async () => {
            const record = await findPublishCredentialRecord({ repo: deps.vendorCredentialSetRepo }, key);
            if (!record) return null;
            const hosts = (await deps.loadDeployTargets({ workspaceId: deps.workspaceId })).list().filter(host => host.descriptor.credential?.vendorId === record.vendorId).map(host => host.descriptor.id);
            return { ...record, affectedHosts: hosts };
          }, label: ({ record: credential }) => `${credential.label} (${credential.vendorId}); used by publish hosts: ${credential.affectedHosts.join(", ") || "none"}`,
            warning: "Deletes this vendor credential shared by its publish hosts. Another credential may become the default. Deployed sites remain; the token is not revoked at its provider.",
            remove: async () => { await deletePublishCredential({ repo: deps.vendorCredentialSetRepo, transaction: deps.contentKernel }, key); return { removed: true, id }; } });
}

function prepareSourceControlCredentialDelete({ deps, toolId, id, key }: { deps: Deps; toolId: PermanentDeleteToolId; id: string; principalId: string; key: Pick<Deps, "workspaceId"> & { id: string } }): Promise<PermanentDeletePlan> {
  

          return recordPlan({ toolId, id, load: () => describeSourceControlCredential({ repo: deps.sourceControlCredentialSetRepo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, key), label: ({ record: credential }) => credential.label,
            warning: "Deletes the saved source-control credential. Another credential may become the default. Repositories remain; the token is not revoked at its provider.",
            remove: async () => { await deleteSourceControlCredential({ repo: deps.sourceControlCredentialSetRepo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, key); return { removed: true, id }; } });
}
