import assert from "node:assert/strict";
import test from "node:test";

import { SHARE_TABLES } from "../share-policy.js";

test("site transfer preserves the agent pause while leaving blob cleanup work on the source", () => {
  assert.equal(SHARE_TABLES.has("agent_pause_holds"), true);
  assert.equal(SHARE_TABLES.has("blob_gc_journal"), false);
});
