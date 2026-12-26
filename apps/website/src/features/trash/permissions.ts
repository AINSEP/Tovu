import { bindTrashVisibility } from "@jini-ai/cms/trash/visibility";
import type { TrashEntityType } from "@jini-ai/cms/trash";
import { COMMENT_ENTITY_TYPE } from "./adapters/comment.js";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import { MEDIA_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/media";
import { REDIRECT_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/redirect";
import { PLUGIN_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/plugin";
import { THEME_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/theme";
import { USER_ENTITY_TYPE } from "@jini-ai/user-management/identity/sql/kernel-user-trash-adapter";

/** Host policy only: gates match each Tovu kind's own delete path. */
export const TRASH_READ_PERMISSION = "content.read";
export const TRASH_PERMISSION_BY_ENTITY_TYPE: ReadonlyMap<TrashEntityType, string> = new Map([
  [POST_ENTITY_TYPE, "content.write"],
  [COMMENT_ENTITY_TYPE, "comments.moderate"],
  [MEDIA_ENTITY_TYPE, "media.delete"],
  [REDIRECT_ENTITY_TYPE, "admin.redirects.manage"],
  [PLUGIN_ENTITY_TYPE, "admin.plugins.enable"],
  [THEME_ENTITY_TYPE, "theme.edit"],
  ["skill", "admin.assistant.use"],
  // A custom role can hold user.manage; require the owner's wildcard for user Trash actions.
  [USER_ENTITY_TYPE, "*"],
]);

// Jini owns lookup, registry fallback, authorization and visibility; Tovu injects its gates.
export const { trashPermissionFor, mayActOnEntityType, filterVisibleTrashItems } =
  bindTrashVisibility({ permissions: TRASH_PERMISSION_BY_ENTITY_TYPE });
