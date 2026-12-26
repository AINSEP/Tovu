import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { DAY_MS, parseDisposableRetentionDays } from "@tovu/contracts/disposable-retention";
import { sweepOwnedTempRoots } from "@jini-ai/platform/fs";
import { serverLogFilePaths } from "#src/platform/server-logs/index";
import { siteStaticCopyRoot, siteTempRootLock } from "#src/platform/temp/site-temp-roots";
import { createSiteTempRootPolicy } from "./temp-roots.js";

/** The site server owns this archive. The other process's log can rotate independently. */
export function pruneServerLogArchive({ siteDir, cutoff }: { siteDir: string; cutoff: number }, _optional = {}): number {
  const archive = serverLogFilePaths({ siteDir: realpathSync(siteDir) }).server + ".1";
  const parent = path.dirname(archive);
  if (!lstatSync(parent, { throwIfNoEntry: false }) || realpathSync(parent) !== parent) return 0;
  const info = lstatSync(archive, { throwIfNoEntry: false });
  if (!info?.isFile() || info.nlink !== 1 || info.mtimeMs > cutoff) return 0;
  // Same-process rotation cannot replace the archive between this stat and unlink.
  unlinkSync(archive);
  return 1;
}

export function disposableFilesSweep({
  siteDir, readDays, clock, signal, reportError, log,
}: {
  siteDir: string;
  readDays: () => Promise<unknown>;
  clock: { now(): number };
  signal: AbortSignal;
  reportError: (required: { error: Error; policyId?: string }, optional: Record<string, never>) => void;
  log: (line: string) => void;
}, _optional = {}): () => Promise<void> {
  const actions = [
    { id: "server-log-archive", sweep: (now: number, graceMs: number) => pruneServerLogArchive({ siteDir, cutoff: now - graceMs }) },
    { id: "static-export-temp", sweep: async (now: number, graceMs: number) => {
      const policy = createSiteTempRootPolicy({
        roots: [siteStaticCopyRoot({ siteDir })], sweepOwnedTempRoots, fs: fsPromises, fileLock: siteTempRootLock, signal,
      }, { graceMs });
      return (await policy.sweep({ now })).removed;
    } },
  ];
  return async () => {
    const days = parseDisposableRetentionDays({ value: await readDays() });
    if (days === undefined || days === 0 || signal.aborted) return;
    const now = clock.now();
    for (const action of actions) {
      if (signal.aborted) return;
      try {
        const removed = await action.sweep(now, days * DAY_MS);
        if (removed > 0) log(`[storage-retention] Removed ${removed} expired items from ${action.id}.`);
      } catch (cause) {
        reportError({ error: new Error("Automatic storage cleanup could not finish.", { cause }), policyId: action.id }, {});
      }
    }
  };
}
