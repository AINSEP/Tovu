import type { DesktopRetirementPort } from "../../apps/desktop/src/desktop-partition-lock.ts";

/** Test-only binding for profiles without retirement records. Production binds the real ledger. */
export const NO_RETIREMENT: DesktopRetirementPort = { invalidate: async () => {}, invalidateSync: () => {} };
