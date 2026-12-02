import { bindTrashVisibility } from "@jini-ai/cms/trash/visibility";
import type { TrashEntityType } from "@jini-ai/cms/trash";

/** Host policy only: gates match each Tovu kind's own delete path. */
export const TRASH_READ_PERMISSION = "content.read";
export const TRASH_PERMISSION_BY_ENTITY_TYPE: ReadonlyMap<TrashEntityType, string> = new Map([
  ["post", "content.write"],
  ["comment", "comments.moderate"],
  ["media", "media.delete"],
  ["redirect", "admin.redirects.manage"],
  ["plugin", "admin.plugins.enable"],
  ["theme", "theme.edit"],
  ["user", "*"],
]);

// Jini owns lookup, registry fallback, authorization and visibility; Tovu injects its gates.
export const { trashPermissionFor, mayActOnEntityType, filterVisibleTrashItems } =
  bindTrashVisibility({ permissions: TRASH_PERMISSION_BY_ENTITY_TYPE });
