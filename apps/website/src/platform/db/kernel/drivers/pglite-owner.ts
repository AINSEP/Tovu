/** @file Tovu compatibility facade over the shared Jini database package. */
import { PGlite } from "@electric-sql/pglite";
// Lock/private-socket rationale: Jini/packages/db/src/pglite/owner.ts.
import {
  acquireOwnerLock as jiniAcquireOwnerLock,
  defaultPgliteSocketDir as jiniDefaultPgliteSocketDir,
  PgliteOwnerLockedError,
  startPgliteOwner as jiniStartPgliteOwner,
  type PgliteOwner,
} from "@jini-ai/db/pglite";

export { PGLITE_SOCKET_FILE } from "@jini-ai/db/core";
export { PgliteOwnerLockedError, runningPgliteOwner, type PgliteOwner } from "@jini-ai/db/pglite";

export const OWNER_LOCK_FILE = "tovu-owner.pid";

/** Keep Tovu's home and /tmp socket namespaces unchanged. */
export function defaultPgliteSocketDir({ dataDir }: { dataDir: string }, { home }: { home?: string } = {}): string {
  return jiniDefaultPgliteSocketDir({ dataDir, runDirName: "tovu" }, home === undefined ? {} : { home });
}

/** Use Tovu's historical lock filename and let callers translate only the typed lock refusal. */
export function acquireOwnerLock(
  { dataDir }: { dataDir: string },
  { lockError }: { lockError?: (required: PgliteOwnerLockedError) => Error } = {},
): () => void {
  try {
    return jiniAcquireOwnerLock({ dataDir, lockFileName: OWNER_LOCK_FILE });
  } catch (error) {
    if (lockError && error instanceof PgliteOwnerLockedError) throw lockError(error);
    throw error;
  }
}

/** Inject Tovu's driver and literal namespaces without changing the old caller contract. */
export function startPgliteOwner(
  required: { dataDir: string },
  optional: { socketDir?: string; idleInTransactionTimeoutMs?: number; maxConnections?: number; log?: (message: string) => void } = {}
): Promise<PgliteOwner> {
  return jiniStartPgliteOwner({ dataDir: required.dataDir, PGlite, lockFileName: OWNER_LOCK_FILE, runDirName: "tovu" }, optional);
}
