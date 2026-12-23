import assert from "node:assert/strict";
import test from "node:test";
import { ToolInputError } from "@jini-ai/core";
import { ownerStoreSafeError } from "../../commands/owner-store.js";
import { LegacySourceControlKeyError } from "../../commands/owner-store-mapping.js";

/** The CLI's failure text is fixed per error class: Error.message can quote input, so only a class
 * whose sentence is written here may pass it through (bug#1053).
 */
const secret = ["fixture", "private", String(4417)].join("-");

test("an older source-control key that cannot be imported keeps its plain sentence under its own code", () => {
  const reply = ownerStoreSafeError({ error: new LegacySourceControlKeyError() });
  assert.equal(reply.code, "legacy-key-unreadable");
  assert.match(reply.message, /^This older source-control key cannot be imported\. Save a replacement in Shared Keys\./);
});

test("any other error text, including another ToolInputError, stays hidden behind the generic failure", () => {
  for (const error of [new ToolInputError({ message: secret }), new Error(secret)]) {
    const reply = ownerStoreSafeError({ error });
    assert.equal(reply.code, "operation-failed");
    assert.equal(JSON.stringify(reply).includes(secret), false);
  }
});
