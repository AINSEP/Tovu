import { registerPermission } from "@jini-ai/user-management";
import type { PermissionGrantRegistry } from "@jini-ai/user-management/identity/permission-grants";

import { PAGES_EDIT_HTML_PERMISSION } from "#src/features/pages/permissions";

/**
 * @file Permissions that joined the built-in admin seed list after sites had already been seeded.
 * `seedIdentity` returns early once an owner exists, so only a boot-time role grant reaches those
 * sites. Applied once per boot (`identityReady`), never per request. Editor and viewer get none of
 * them, and the owner's wildcard already covers all of them.
 *
 * This cannot give back something removed on purpose through the product: built-in policies refuse
 * both edits and removals, so a missing row was never granted. A row deleted by hand in the database
 * looks the same as a never-granted one, and does come back.
 *
 * A permission added to that seed list later belongs here too. So does one this app checks that the
 * seed list lacks (`admin.assistant.use`): the same boot grant delivers it to new and older sites.
 */

/** Checked by assistant tools and the Skills screen. */
const ASSISTANT_USE_PERMISSION = "admin.assistant.use";

const LATE_ADMIN_PERMISSIONS: ReadonlyArray<{ permission: string; reason: string }> = [
  { permission: "theme.edit", reason: "Editing theme source is a built-in admin capability." },
  { permission: "admin.assistant.manage", reason: "Managing the AI Assistant section is a built-in admin capability." },
  { permission: ASSISTANT_USE_PERMISSION, reason: "Using the AI Assistant and its Skills is a built-in admin capability." },
  { permission: "workspace.manage", reason: "Workspace administration is a built-in admin capability." },
  {
    // Also reached from `theme.edit` by the pages fan-out, but that runs before these role grants,
    // so a site still missing `theme.edit` needs the direct grant on the same boot.
    permission: PAGES_EDIT_HTML_PERMISSION,
    reason: "SPEC-047 REQ-9: the built-in admin role authors raw page HTML; editor and viewer do not.",
  },
];

/** Register the direct built-in `admin` grants on `required.registry`, and name the one permission
 * here the library catalog does not know. @complexity O(n). */
export function registerAdminRoleBackfillGrants(
  required: { registry: PermissionGrantRegistry },
  _optional: Record<string, never> = {}
): void {
  // A custom policy can only be given a catalogued name. Registering twice is a no-op.
  registerPermission({ id: ASSISTANT_USE_PERMISSION, owner: "assistant", description: "Use the AI Assistant's tools and manage Skills." });
  for (const grant of LATE_ADMIN_PERMISSIONS) {
    required.registry.roleGrants.register({ role: "admin", ...grant });
  }
}
