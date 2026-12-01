import assert from "node:assert/strict";
import test from "node:test";

import * as headless from "../index.js";
import * as approvals from "../assistant-tool-approval-policy.js";
import * as permanentDeletes from "../assistant-permanent-deletes-policy.js";
import * as secrets from "../secret-form-cards.js";

/** @file The browser contract barrel exposes metadata unchanged; implementations stay with their owners. */
test("the headless barrel exposes exactly the owning modules' runtime values", () => {
  const expected: Record<string, unknown> = {
    ...approvals, ...permanentDeletes, ...secrets,
  };
  assert.deepEqual(Object.keys(headless).sort(), Object.keys(expected).sort());
  for (const [name, value] of Object.entries(expected)) {
    assert.equal((headless as Record<string, unknown>)[name], value, name);
  }
});

test("browser consumers receive the exact execution escalation settings and owner-only delete setting identity", () => {
  assert.deepEqual(headless.ASSISTANT_EXECUTION_APPROVAL_SETTINGS, [
    { namespace: "core.execution", key: "localCli.permissionLevel", reason: "Changes the assistant's permission level" },
    { namespace: "core.execution", key: "mode", reason: "Changes which execution service receives assistant requests" },
    { namespace: "core.execution", key: "localCli.agentId", reason: "Changes the assistant runtime and its access to requests" },
    { namespace: "core.execution", key: "byok.protocol", reason: "Changes the protocol used to send assistant requests" },
    { namespace: "core.execution", key: "byok.providerId", reason: "Changes which provider receives assistant requests" },
    { namespace: "core.execution", key: "byok.baseUrl", reason: "Changes the endpoint receiving assistant requests" },
  ]);
  assert.equal(headless.ASSISTANT_PERMANENT_DELETES_NAMESPACE, "core.assistant-permanent-deletes");
  assert.equal(headless.ASSISTANT_PERMANENT_DELETES_KEY, "policy");
  assert.equal(headless.ASSISTANT_PERMANENT_DELETES_WRITE_REASON, "Only the owner can change permanent delete access through the Admin AI Assistant danger confirmation.");
  assert.equal(headless.CREDENTIAL_SAVE_TOOL_ID, "credential_save");
});
