import assert from "node:assert/strict";
import test from "node:test";
import { withLowSpaceWarning } from "../low-space.js";
import type { SiteStorageReport } from "../measure.js";

const MIB = 1024 ** 2;

function report(databaseBytes: number): SiteStorageReport {
  return {
    siteDir: "/site", totalBytes: databaseBytes, knownBytes: databaseBytes,
    categories: {} as SiteStorageReport["categories"], classes: {} as SiteStorageReport["classes"],
    databases: [{ category: "content-database", path: "/site/content.db", mainBytes: databaseBytes, walBytes: 0, shmBytes: 0 }],
    skippedSymlinks: [], unknownPaths: [],
  };
}

/** A volume of `total` bytes with `free` of them left, in 4 KiB blocks. */
function volume(total: number, free: number) {
  return async () => ({ bsize: 4096, blocks: total / 4096, bavail: free / 4096 });
}

async function warning(databaseBytes: number, total: number, free: number) {
  return (await withLowSpaceWarning({ report: report(databaseBytes) }, { stat: volume(total, free) })).lowSpace;
}

test("warns when a small volume has under a tenth left", async () => {
  assert.deepEqual(await warning(MIB, 1024 * MIB, 52 * MIB), { freeBytes: 52 * MIB });
  assert.equal(await warning(MIB, 1024 * MIB, 500 * MIB), undefined);
});

test("warns when the database no longer fits, even with more than a tenth left", async () => {
  assert.deepEqual(await warning(400 * MIB, 1024 * MIB, 300 * MIB), { freeBytes: 300 * MIB });
});

test("a large disk warns only under 1 GiB, not under a tenth of its size", async () => {
  assert.equal(await warning(MIB, 1024 * 1024 * MIB, 2048 * MIB), undefined);
  assert.deepEqual(await warning(MIB, 1024 * 1024 * MIB, 512 * MIB), { freeBytes: 512 * MIB });
});

test("a volume that cannot be read gives the plain report", async () => {
  const unreadable = async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); };
  const answer = await withLowSpaceWarning({ report: report(MIB) }, { stat: unreadable });
  assert.deepEqual(answer, report(MIB));
});
