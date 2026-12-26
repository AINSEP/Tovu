import { ENTRY_TRASH_TYPE, readCollectionTrashSnapshot } from "../entries/entry-trash.js";
import { withPanelVersion } from "../admin-parity/panel-version.js";
import { toolMetadata } from '@jini-ai/core/tool-metadata/trash';
/** Host tool IDs, permissions, presentation and SQL ports for Jini's trash delegate binder. */
import {
  bindTrashItemTool,
  type TrashEntityType, type TrashItemHostDeps, type TrashItemHostDelegate,
} from "@jini-ai/cms/trash";

import { COMMENT_ENTITY_TYPE } from "./adapters/comment.js";
import { MEDIA_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/media";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import { REDIRECT_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/redirect";
import { THEME_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/theme";
import { USER_ENTITY_TYPE } from "@jini-ai/user-management/identity/sql/kernel-user-trash-adapter";
import type { TrashDb } from "./db-port.js";
import { moveToTrash } from "@jini-ai/cms/trash/site/move-to-trash";
import { readLiveSnapshot } from "@jini-ai/cms/trash/sql";

/** Matches `registry.ts`'s own `entityType: "widget"` literal — kept as a local literal, not an
 *  import from `features/widgets`, the same "duplicate the tiny thing" convention every OTHER
 *  delegate's entity-type constant in this file already follows (each lives in `./adapters/*.js`,
 *  a trash-owned copy, never the domain's own module). */
const WIDGET_ENTITY_TYPE: TrashEntityType = "widget";

/**
 * The AI marker every assistant-initiated Trash write stamps onto `actor.pluginId` (2026-09-21,
 * trash T4c owner ask: "admin + AI"). `actor.principalId` always stays the human's own principal —
 * an agent never acts as nobody, some principal's grant let it run — this constant only says THAT
 * call came through the assistant, not the admin screen's own delete button.
 *
 * Duplicated locally in each of the five delegate tool files rather than imported from here, the
 * same "duplicate the tiny thing" convention {@link WIDGET_ENTITY_TYPE} already documents: those
 * files structurally type their actor/remove seams and import nothing from `features/trash` (see
 * e.g. `Jini/packages/cms/src/comments/write-service.ts`'s own header), and this constant is small enough that keeping it
 * a plain literal in each file costs less than a cross-feature import would.
 */
const ASSISTANT_ACTOR_PLUGIN_ID = "assistant";

/** Retain the host's schema-typed kernel while Jini owns the shared tool contract. */
export interface TrashItemToolDeps extends TrashItemHostDeps<TrashDb> {
  postRepo: { findById(required: { workspaceId: string; id: string }): Promise<{ kind: string } | null> };
  commentRepo: { findById(required: { workspaceId: string; id: string }): Promise<{ version: number } | null> };
  commentsReady: Promise<unknown>;
  entryRepo?: Parameters<typeof readCollectionTrashSnapshot>[0]["entryRepo"];
}

/**
 * Delegate permissions match their catalogs, pinned by
 * `assistant/__tests__/tool-registrations.trash-item.test.ts`. Jini pre-checks them before these
 * resolvers read a row, so denied callers learn nothing about its existence or open a dialog.
 * Generic registry kinds without a registered delegate use the same `moveToTrash` function as
 * `POST /trash/items` (`routes/trash/items.ts`), preserving its permission and version checks.
 */
export type TrashItemDelegate = TrashItemHostDelegate<TrashItemToolDeps>;

/** Resolve only the selected kind's own table; its delegate retains mutation ownership. */
async function postDelegateInput(
  { deps, entityId }: Parameters<TrashItemDelegate["toDelegateInput"]>[0],
  _optional = {},
): ReturnType<TrashItemDelegate["toDelegateInput"]> {
  // The row's own `kind`, so a page is deleted as a page and the delegate's kind guard applies.
  const row = await deps.postRepo.findById({ workspaceId: deps.workspaceId, id: entityId });
  // Templates use the Post storage/trash owner; never hand an unsupported editor kind to its tool.
  return row ? { id: entityId, kind: row.kind === "email-template" ? "post" : row.kind } : null;
}

async function commentDelegateInput(
  { deps, entityId }: Parameters<TrashItemDelegate["toDelegateInput"]>[0],
  _optional = {},
): ReturnType<TrashItemDelegate["toDelegateInput"]> {
  // The delegate requires `expectedVersion`. The version read here is the one the dialog is shown
  // against; if the comment moves before the human confirms, `applyModeration` refuses.
  await deps.commentsReady;
  const row = await deps.commentRepo.findById({ workspaceId: deps.workspaceId, id: entityId });
  return row ? { commentId: entityId, expectedVersion: row.version } : null;
}

const TRASH_ITEM_HOST_DELEGATES: ReadonlyMap<TrashEntityType, TrashItemDelegate> = new Map([
  [POST_ENTITY_TYPE, { entityType: POST_ENTITY_TYPE, toolId: "content_post_delete", permission: "content.write", toDelegateInput: postDelegateInput }],
  [COMMENT_ENTITY_TYPE, { entityType: COMMENT_ENTITY_TYPE, toolId: "comments_trash_comment", permission: "comments.delete", toDelegateInput: commentDelegateInput }],
  // These delegates read their own rows after their own permission checks, so no resolve is needed.
  [MEDIA_ENTITY_TYPE, { entityType: MEDIA_ENTITY_TYPE, toolId: "media_trash_asset", permission: "media.delete",
    toDelegateInput: async ({ entityId }, _optional = {}) => ({ mediaId: entityId }) }],
  [REDIRECT_ENTITY_TYPE, { entityType: REDIRECT_ENTITY_TYPE, toolId: "redirects_tombstone", permission: "admin.redirects.manage",
    toDelegateInput: async ({ entityId }, _optional = {}) => ({ id: entityId }) }],
  // The widget delegate's raw entryRepo.findById resolves not-found without parsing the payload.
  [WIDGET_ENTITY_TYPE, { entityType: WIDGET_ENTITY_TYPE, toolId: "widgets_trash_instance", permission: "widgets.delete",
    toDelegateInput: async ({ entityId }, _optional = {}) => ({ widgetInstanceId: entityId }) }],
  // The theme id IS the entity id; theme_trash resolves its registry and owns active-theme refusal.
  [THEME_ENTITY_TYPE, { entityType: THEME_ENTITY_TYPE, toolId: "theme_trash", permission: "theme.edit",
    toDelegateInput: async ({ entityId }, _optional = {}) => ({ themeId: entityId }) }],
]);

const TRASH_ITEM_PRESENTATION = {
    description:
      "Immediately moves one item to Trash with {entityType, entityId}. This move is reversible with trash_restore_item. The entityType enum lists supported kinds. Runs the kind's existing permission and version checks through its own delete tool, moveToTrash, or (for a user) the Users screen's own delete. Returns {entityType, entityId, via, outcome}, where via names the delegate, 'moveToTrash' or 'trashUser' and outcome reports the removal. A trashed user is disabled and signed out; only the owner or an admin may trash one, never themselves or the owner. Refuses unsupported kinds, missing items, denied permissions, and version conflicts. For permanent deletion use trash_purge_item or trash_empty if available to you; otherwise link /admin/trash. Secrets, credentials and MCP connections have no Trash screen. The 30-day retention backstop still removes expired items.",
  entityTypeDescription: "Which kind of thing to trash. page uses the existing post adapter and content_post_delete; the stored Trash entityType is post.",
  entityIdDescription: "That thing's own id.",
  // The floor only, like `trash_restore_item`: the real gate is the delegate's own permission,
  // pre-checked at the handler per kind.
  floorPermission: "content.read",
  // Pages already use the post delete service/adapter. Keep one stored Trash kind so list,
  // restore, revisions and publication hooks all retain their existing owner.
  aliases: new Map([["page", POST_ENTITY_TYPE]]),
};

function trashBinding(
  check?: (version: number | null | undefined) => void,
  entryRepo?: TrashItemToolDeps["entryRepo"],
) {
  return bindTrashItemTool<TrashItemToolDeps>({
    userKind: USER_ENTITY_TYPE,
    delegates: TRASH_ITEM_HOST_DELEGATES,
    actorPluginId: ASSISTANT_ACTOR_PLUGIN_ID, presentation: TRASH_ITEM_PRESENTATION, metadata: toolMetadata,
    readLiveSnapshot: (input, deps) => input.entry.entityType === ENTRY_TRASH_TYPE && entryRepo
      ? readCollectionTrashSnapshot({ ...input, entryRepo })
      : readLiveSnapshot(input, { ...deps, kernel: deps.kernel as TrashDb }),
    moveToTrash(input, deps) {
      check?.(input.expectedVersion);
      return moveToTrash(input, deps);
    },
  });
}

const binding = trashBinding();
export const { TRASH_ITEM_DELEGATES, getTrashItemAgentToolCatalog } = binding;
export const deriveTrashItemRegistrations: typeof binding.deriveTrashItemRegistrations = (input, options = {}) =>
  withPanelVersion({ toolId: "trash_item", build: check =>
    trashBinding(check, input.routeDeps.entryRepo).deriveTrashItemRegistrations(input, options) });
