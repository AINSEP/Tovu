import assert from "node:assert/strict";
import test from "node:test";
import { MailActivityUnavailableError } from "@jini-ai/platform/mail";
import { planMailDeliveryCaptureClear } from "../mail-capture-clear-planner.js";

test("capture clear without a content kernel refuses before asking permission or constructing a plan", () => {
  const authorizations: unknown[] = [];
  const input = {
    deps: { workspaceId: "site-one", authorize: async (request: unknown) => { authorizations.push(request); return { allowed: true, reason: "fixture" }; } },
    ctx: { principal: { id: "owner" } },
  } as unknown as Parameters<typeof planMailDeliveryCaptureClear>[0];
  assert.throws(() => planMailDeliveryCaptureClear(input), error => {
    assert.ok(error instanceof MailActivityUnavailableError);
    assert.equal(error.name, "MailActivityUnavailableError");
    assert.match(error.message, /Email activity is unavailable/);
    return true;
  });
  assert.deepEqual(authorizations, []);
});
