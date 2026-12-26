import assert from "node:assert/strict";
import test from "node:test";

import { checkShareLimits, SHARE_TABLES } from "../share-policy.js";

test("site transfer preserves the agent pause while leaving blob cleanup work on the source", () => {
  assert.equal(SHARE_TABLES.has("agent_pause_holds"), true);
  assert.equal(SHARE_TABLES.has("blob_gc_journal"), false);
});

test("archive naming cannot change the file cap", () => {
  const check = (path: string, mib: number) => checkShareLimits({ files: [{ path, bytes: mib * 1024 * 1024 }] });
  for (const path of ["themes/example.pdf", "media/example.png", "media/blob"]) {
    assert.throws(() => check(path, 65), /64 MiB ordinary-file cap/);
  }
  for (const path of ["media/example.pdf", "media/example.docx", "media/example.txt"]) {
    assert.doesNotThrow(() => check(path, 64));
    assert.throws(() => check(path, 64 + 1 / (1024 * 1024)), /64 MiB ordinary-file cap/);
    assert.throws(() => check(path, 100), /64 MiB ordinary-file cap/);
    assert.throws(() => check(path, 101), /64 MiB ordinary-file cap/);
  }
});
