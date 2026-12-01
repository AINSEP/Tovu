import { TRASH_PERMISSION_BY_ENTITY_TYPE } from "./permissions.js";
import type { TrashEntityType, TrashRegistry } from "@jini-ai/cms/trash";

/**
 * @file Which entity kinds the Trash agent tools offer. This is the host's kind policy: the bespoke
 * kinds' own constants and permission map live in this app, so the kind list is read here and handed
 * to the tool catalog as an argument.
 */

/**
 * Every kind the Trash can currently list or restore: the bespoke phase-1 kinds
 * ({@link TRASH_PERMISSION_BY_ENTITY_TYPE}'s own keys — post, comment, media, redirect, plugin,
 * user) plus whatever `registry` (`TRASHABLE`) holds today (form, form_submission, widget, menu,
 * term, taxonomy, and any future phase-2 kind with no edit here). De-duplicated because a kind
 * cannot be registered in both sources, but nothing here assumes that stays true.
 *
 * `registry` is optional — a caller with no {@link TrashRegistry} in hand (a fixture that never set
 * one) still gets the bespoke six rather than a crash.
 *
 * @complexity O(k) in the combined kind count.
 */
export function trashToolEntityTypes(registry?: TrashRegistry): TrashEntityType[] {
  return [...new Set([...TRASH_PERMISSION_BY_ENTITY_TYPE.keys(), ...(registry?.keys() ?? [])])];
}
