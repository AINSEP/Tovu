import assert from "node:assert/strict";
import test from "node:test";
import { ToolInputError } from "@jini-ai/core";
import { runOwnerStoreCommand } from "../../commands/owner-store.js";

/** The CLI's failure text is fixed per error class: Error.message can quote input, so an error the
 * CLI does not know by class reaches the wire only as the generic failure (bug#1053).
 */
const secret = ["fixture", "private", String(4417)].join("-");

test("an error whose text can quote input, even a ToolInputError, reaches the wire only as the generic failure", async () => {
  for (const error of [new ToolInputError({ message: secret }), new Error(secret)]) {
    const written: string[] = [];
    const reply = await runOwnerStoreCommand({ action: "status" }, { readRequest: async () => { throw error; },
      output: line => written.push(line), setExitCode: () => {} });
    if (reply.ok) throw new Error("expected the request to fail");
    assert.equal(reply.error.code, "operation-failed");
    assert.equal(JSON.stringify(reply).includes(secret), false);
    assert.equal(written.join("").includes(secret), false);
  }
});
