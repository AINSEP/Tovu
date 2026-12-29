import assert from "node:assert/strict";
import { once } from "node:events";
import { acquireOwnerLock, PgliteOwnerLockedError } from "../../drivers/pglite-owner.js";

/**
 * @file One starter racing for a data dir's owner lock, for `pglite-owner.test.ts`.
 * Forked with a data directory and an IPC channel. The parent starts the race after every starter
 * is ready. A timer would add scheduling jitter between the starters and could let one release
 * the lock before a slower child even tries it. A winner holds the lock until every attempt ends.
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
