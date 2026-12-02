import assert from "node:assert/strict";
import test from "node:test";
import { ToolInputError } from "@jini-ai/core";
import { runOwnerStoreCommand } from "../../commands/owner-store.js";

test("Shared Keys identifies invalid tool input without echoing its details", async () => {
  const privateDetail = "private request details";
  const output: string[] = [];
  const reply = await runOwnerStoreCommand({ action: "import" }, {
    readRequest: async () => { throw new ToolInputError({ message: privateDetail }); },
    output: line => output.push(line), setExitCode: () => {},
  });
  assert.equal(reply.ok, false);
  if (reply.ok) assert.fail("invalid input must be refused");
  assert.equal(reply.error.code, "invalid-input");
  assert.doesNotMatch(output.join(""), /private request details/);
});
