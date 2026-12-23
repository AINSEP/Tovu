/**
 * @file Plugin routes and tools, many of them in `@jini-ai/*`, ask for `admin.plugins.*`. No
 * permission catalog registers those names, so no role can be given them. Translating them where
 * `authorize()` is bound covers every caller, and takes effect the moment a role changes (a copied
 * grant would need a reboot to appear and would outlive the grant it was copied from).
 */
const GRANTABLE_BY_ASKED: ReadonlyMap<string, string> = new Map([
  ["admin.plugins.read", "plugin.read"],
  ["admin.plugins.enable", "plugin.enable"],
]);

/** The permission a role can actually hold for the one a route or tool asks about. @complexity O(1). */
export function grantablePermission(required: { permission: string }, _optional: Record<string, never> = {}): string {
  return GRANTABLE_BY_ASKED.get(required.permission) ?? required.permission;
}
