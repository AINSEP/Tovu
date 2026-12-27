import { isServerSite } from "#src/features/identity/first-owner-password";
import { DEFAULT_OWNER_PASSWORD } from "#src/platform/site-dir/index";
import type { RouteDeps } from "#src/server/routes/types";

export type OwnerPasswordDeps = Pick<RouteDeps, "workspaceId" | "identityReady" | "ownerPrincipalId" | "userRepo" | "passwordHasher">;

const WARNING = "[production-readiness-gate] WARNING PRODUCTION_BOOT_UNSAFE_DEFAULT (default-owner-password): The owner account still uses the public starter password. Set TOVU_ADMIN_RESET_PASSWORD to a private password and restart to restore password sign-in. Boot continues.";

/**
 * Judged from the stored hash, after the site is open: `TOVU_ADMIN_PASSWORD` only seeds a first
 * boot, so it says nothing about the password the owner has now. Hosted production only; never
 * refuses to start and never changes a password.
 * @complexity O(1): one user lookup and one password verify.
 */
export async function warnOnStoredDefaultOwnerPassword(
  { deps }: { deps: OwnerPasswordDeps },
  { env = process.env, log = console.warn }: { env?: Readonly<Record<string, string | undefined>>; log?: (line: string) => void } = {},
): Promise<void> {
  if (!isServerSite({ env })) return;
  try {
    await deps.identityReady;
    const owner = await deps.userRepo.findByPrincipalId({ workspaceId: deps.workspaceId, principalId: await deps.ownerPrincipalId });
    if (owner && await deps.passwordHasher.verify({ password: DEFAULT_OWNER_PASSWORD, hash: owner.passwordHash })) log(WARNING);
  } catch (error) {
    log(`[boot-readiness] WARNING: could not check whether the owner still uses the starter password: ${error instanceof Error ? error.message : String(error)}. Boot continues.`);
  }
}
