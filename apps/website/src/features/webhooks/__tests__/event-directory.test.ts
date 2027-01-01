import assert from "node:assert/strict";
import test from "node:test";
import { HOOK_POINTS } from "@tovu/sdk";
import { FORM_SUBMISSION_RECEIVED_EVENT } from "@jini-ai/cms/forms";
import { contributeEventDirectory, eventDirectory } from "../event-directory.js";
import { eventsRoute } from "#src/server/runtime/composition/modules/integrations-admin";

test("directory covers the SDK and public webhook payload, with multi-term search", () => {
  assert.deepEqual(eventDirectory().events.map(event => event.name), [...HOOK_POINTS.map(hook => hook.name), FORM_SUBMISSION_RECEIVED_EVENT]);
  assert.equal(eventDirectory("SUBMISSIONID forms").events.length, 1);
  assert.equal(eventDirectory("deliveryId").events[0]?.name, FORM_SUBMISSION_RECEIVED_EVENT);
  assert.equal(eventDirectory("plugin title").events[0]?.sender, "content");
  assert.deepEqual(eventDirectory("analyticsProvenance").events, []);
});

test("read tool and route search the same directory", async () => {
  const [tool] = contributeEventDirectory().build({ workspaceId: "w", authorize: async () => ({ allowed: true, reason: "owner" }) } as never, {} as never);
  assert.ok(tool?.descriptor.readOnly, "Listing supported events cannot change subscriptions");
  const input = { query: "webhook" };
  const result = await tool.handler({ input, principal: { id: "owner" } } as never);
  const response = await eventsRoute.handle({ input, authorize: async () => {} } as never);
  assert.deepEqual(response, { ok: true, value: result });
});
