import { test as base, expect } from "./bug-pin-fixtures.js";

/** Secrets are entered only in the real-service project, whose worker capture options are off.
 * Worker teardown follows the isolated-site owner: scan the final server log and CLI artifacts
 * only after that owner stops all descendants and removes the disposable site.
 */
export const test = base.extend<{}, { credentialAuditFinalizers: Array<() => Promise<void>> }>({
  credentialAuditFinalizers: [async ({}, use) => {
    const finalizers: Array<() => Promise<void>> = [];
    try { await use(finalizers); }
    finally {
      const results = await Promise.allSettled(finalizers.map(finalize => finalize()));
      if (results.some(result => result.status === "rejected")) {
        throw new Error("Supabase credential evidence scan or owned CLI artifact cleanup failed; inspect the redacted journey assertions.");
      }
    }
  }, { scope: "worker", timeout: 180_000 }],
});

export { expect };
export type { Page, FrameLocator } from "@playwright/test";
