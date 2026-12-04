import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeDirectoryTree } from "@jini-ai/platform/fs";

export function createTempDirAllocator(
  { registerCleanup }: { registerCleanup: (cleanup: () => Promise<void>) => void },
  _options = {},
): ({ prefix }: { prefix: string }) => string {
  const roots: string[] = [];

  registerCleanup(async () => {
    // Let every removal finish before the runner can tear down the worker.
    const results = await Promise.allSettled(roots.splice(0).map(async root => removeDirectoryTree({ root })));
    const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length > 0) throw new AggregateError(errors, "Failed to clean up test temporary directories");
  });

  return ({ prefix }) => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    // Callers can fail during fixture setup or canonicalization.
    roots.push(root);
    return root;
  };
}
