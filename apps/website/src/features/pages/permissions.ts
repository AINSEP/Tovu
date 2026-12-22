import type { PermissionGrantRegistry } from "@jini-ai/user-management/identity/permission-grants";

/**
 * @file SPEC-047 REQ-9 — raw Page HTML is a script-execution privilege.
 * Pages store unsanitized markup rendered on the public site. Ordinary `content.write`
 * (held by editor) must not grant it; `pages.edit_html` belongs beside raw theme editing.
 *
 * Two additive, idempotent grants reach it:
 * - The built-in admin role receives it directly (`server/runtime/composition/admin-role-backfill.ts`),
 *   because an old workspace may lack `theme.edit` when the fan-out below runs.
 * - Existing `theme.edit` holders, including custom policies, inherit page authoring as
 *   operators already trusted with public source. The source permission stays untouched.
 * Editor/viewer receive neither grant; owner's wildcard already clears the gate.
 *
 * `server/runtime/composition/app-permission-grants.ts` explicitly calls
 * `registerPagesPermissionGrants` on the identity registry before
 * `migrateDeprecatedPermissionGrants` and `applyBuiltinRoleGrants` run.
 * This order must hold for every composition root, including standalone scripts.
 * `edit-html-permission.test.ts` covers built-in and migrated grants.
 */

/**
 * The permission required to write a Page's bespoke HTML body, at every sink that can do so.
 *
 * Named once and imported by both writers so the gate and the 403/refusal body cannot drift apart.
 * The tests that certify it deliberately hand-type the literal instead of importing this — see
 * `pages-update-html-auth.test.ts`'s `LITERAL_PERMISSION` for why.
 */
export const PAGES_EDIT_HTML_PERMISSION = "pages.edit_html";

/**
 * The existing permission whose holders inherit {@link PAGES_EDIT_HTML_PERMISSION}.
 *
 * Spelled as a literal rather than imported from `features/theme`: this is a `policy_permissions`
 * row value seeded by `@jini-ai/cms`, not a value this repo owns, and a cross-feature import would
 * imply a coupling that does not exist. `features/theme/agent-tools.ts`'s `THEME_WRITE_PERMISSION`
 * holds the same literal for the same reason.
 */
const DERIVED_FROM_PERMISSION = "theme.edit";

/**
 * Register the `theme.edit` -> `pages.edit_html` fan-out (see this file's header) on `required.registry`.
 *
 * @complexity O(1).
 */
export function registerPagesPermissionGrants(
  required: { registry: PermissionGrantRegistry },
  _optional: Record<string, never> = {}
): void {
  required.registry.migrations.register({
    from: DERIVED_FROM_PERMISSION,
    to: [PAGES_EDIT_HTML_PERMISSION],
    reason:
      "SPEC-047 REQ-9: writing a Page's bespoke HTML body stores unsanitized markup that renders into " +
      "the public site, so it is gated on its own pages.edit_html rather than on content.write, which " +
      "the built-in editor role holds. Every principal already trusted with raw theme source " +
      "(theme.edit) inherits it, which is exactly the admin-not-editor split REQ-9 asks for. Unlike " +
      "this mechanism's rename pairs, `from` is not deprecated — theme.edit stays live and untouched " +
      "(the fan-out is additive-only); it is used here as the trust anchor, following the " +
      "settings.user.write -> settings.user.read precedent.",
  });
}
