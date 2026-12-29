import assert from "node:assert/strict";
import { once } from "node:events";
import { acquireOwnerLock, PgliteOwnerLockedError } from "../../drivers/pglite-owner.js";

/**
 * @file One starter racing for a data dir's owner lock, for `pglite-owner.test.ts`.
 * Former usage: `node --import tsx owner-lock-race-child.ts <dataDir> <startAtEpochMs>`; spins until
 * `startAt` so every starter tries at once, holds the lock (if it got it) long enough for the others
 * to finish trying, releases it, and prints one JSON line `{ owner }`.
 * The old fixture chose to spin: a timer would add scheduling jitter between the starters.
 * A late contender could take the lock after the winner released it and be counted as another
 * owner. The parent now forks the child with a data directory and IPC. It waits for every starter
 * to be ready and for every attempt to end.
 */

const [dataDir] = process.argv.slice(2);
if (dataDir === undefined || !process.send) throw new Error("owner-lock-race-child requires a data directory and IPC");

const start = once(process, "message");
process.send("ready");
assert.equal((await start)[0], "acquire", "the parent starts the lock race");
let release: (() => void) | undefined;
try {
  release = acquireOwnerLock({ dataDir });
} catch (error) {
  if (!(error instanceof PgliteOwnerLockedError)) throw error;
}
try {
  const finish = once(process, "message");
  process.send(release !== undefined);
  assert.equal((await finish)[0], "release", "the parent releases the winner after every attempt");
} finally {
  release?.();
  process.disconnect?.();
}
