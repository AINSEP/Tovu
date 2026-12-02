import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { credentialSaveFixtureInput, credentialSaveFixtureRegistrations } from "./credential-save.js";

test("only an omitted API creation input becomes kind-only metadata", () => {
  assert.deepEqual(credentialSaveFixtureInput({ input: undefined, kind: "api" }), { kind: "api" });
  assert.equal(credentialSaveFixtureInput({ input: undefined, kind: "api", rotation: true }), undefined);
  assert.equal(credentialSaveFixtureInput({ input: undefined, kind: "media-provider" }), undefined);
});

test("malformed credential fixture inputs are returned unchanged", () => {
  for (const input of [undefined, null, false, true, 0, 7, NaN, Infinity, "", "  ", "bad", [], ["provider"]]) {
    assert.equal(credentialSaveFixtureInput({ input, kind: "media-provider" }), input);
  }
});

test("API creation preserves secret-shaped and unknown metadata without mutating the input", () => {
  const input = Object.freeze({ kind: "wrong-kind", label: "billing", token: "must-be-refused", extra: 7 });
  assert.deepEqual(credentialSaveFixtureInput({ input, kind: "api" }), {
    kind: "api", label: "billing", token: "must-be-refused", extra: 7,
  });
  assert.deepEqual(input, { kind: "wrong-kind", label: "billing", token: "must-be-refused", extra: 7 });
});

test("publish metadata separates target from prefill and omits an empty prefill", () => {
  const input = Object.freeze({ target: "s3", bucket: "site", region: "", token: "must-be-refused" });
  assert.deepEqual(credentialSaveFixtureInput({ input, kind: "publish-host" }), {
    kind: "publish-host", target: "s3", prefill: { bucket: "site", region: "", token: "must-be-refused" },
  });
  assert.deepEqual(input, { target: "s3", bucket: "site", region: "", token: "must-be-refused" });
  assert.deepEqual(credentialSaveFixtureInput({ input: { target: "s3" }, kind: "publish-host" }), {
    kind: "publish-host", target: "s3",
  });
  assert.deepEqual(credentialSaveFixtureInput({ input: {}, kind: "publish-host" }), {
    kind: "publish-host", target: undefined,
  });
});

test("rotation and provider fixtures rename only their domain's target key", () => {
  const cases = [
    { kind: "api", rotation: true, input: { label: "saved-api", reason: "rotate" }, expected: { kind: "api", target: "saved-api", reason: "rotate" } },
    { kind: "agent-plugin-token", input: { pluginId: "installed-plugin", reason: "connect" }, expected: { kind: "agent-plugin-token", target: "installed-plugin", reason: "connect" } },
    { kind: "media-provider", input: { provider: "image-host", reason: "cover" }, expected: { kind: "media-provider", target: "image-host", reason: "cover" } },
    { kind: "source-control", input: { provider: "git-host", label: "backup" }, expected: { kind: "source-control", target: "git-host", label: "backup" } },
    { kind: "plugin-provider", input: { provider: "mail-host", token: "must-be-refused" }, expected: { kind: "plugin-provider", target: "mail-host", token: "must-be-refused" } },
    { kind: "api", rotation: true, input: { label: "" }, expected: { kind: "api", target: "" } },
    { kind: "media-provider", input: { provider: undefined }, expected: { kind: "media-provider", target: undefined } },
    { kind: "media-provider", input: { reason: "no provider supplied" }, expected: { kind: "media-provider", reason: "no provider supplied" } },
  ];
  for (const { expected, ...required } of cases) {
    assert.deepEqual(credentialSaveFixtureInput(required), expected);
  }
});

test("fixture registrations retain prior tools and forward the configured API adapter's context", async () => {
  const calls: ToolExecutionContext[] = [];
  const result = { saved: "by-api-owner" };
  const original = credentialSaveFixtureRegistrations({ adapters: {} });
  const registrations = credentialSaveFixtureRegistrations({
    registrations: original,
    adapters: { apiCreate: async (ctx) => { calls.push(ctx); return result; } },
  });
  assert.equal(original.length, 1);
  assert.equal(registrations.length, 2);
  assert.equal(registrations[0], original[0]);
  const registration: ToolRegistration = registrations[1]!;
  assert.equal(registration.descriptor.id, "credential_save");
  const context: ToolExecutionContext = {
    executionId: "fixture-save", principal: { id: "owner" }, run: { id: "run" },
    signal: new AbortController().signal, input: { kind: "api", label: "billing" },
  };
  assert.equal(await registration.handler(context), result);
  assert.deepEqual(calls, [{ ...context, input: { label: "billing" } }]);
  assert.equal(calls[0]?.signal, context.signal);
});

test("an unbound credential kind fails loudly instead of reaching another domain adapter", async () => {
  const calls: ToolExecutionContext[] = [];
  const [registration] = credentialSaveFixtureRegistrations({
    adapters: { apiCreate: async (ctx) => { calls.push(ctx); return { saved: "api" }; } },
  });
  assert.ok(registration);
  await assert.rejects(registration.handler({
    executionId: "wrong-domain", principal: { id: "owner" }, run: { id: "run" },
    signal: new AbortController().signal, input: { kind: "media-provider", target: "image-host" },
  }), { name: "Error", message: "Unexpected credential kind in this domain fixture" });
  assert.deepEqual(calls, []);
});
