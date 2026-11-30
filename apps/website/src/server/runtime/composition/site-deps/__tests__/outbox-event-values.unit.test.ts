import assert from "node:assert/strict";
import test from "node:test";
import type { DomainEvent } from "@jini-ai/core/contracts/events";
import { outboxEventValues } from "@jini-ai/db/events";
import { OUTBOX_TRACEPARENT_METADATA_KEY as KEY } from "#src/contracts/core/events/outbox-trace-parent";
import { createSiteOutboxEventValues } from "../outbox-event-values.js";

const PARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const NEXT = "00-11111111111111111111111111111111-2222222222222222-01";
const event: DomainEvent = {
  id: "e1", workspaceId: "w1", name: "form.delivery", occurredAt: "2030-01-01T00:00:00.000Z",
  payload: { submissionId: "s1" }, metadata: { source: "form", [KEY]: NEXT },
};

test("site row encoding reads the current parent per write and preserves envelope and row fields", () => {
  let parent: string | undefined;
  const encode = createSiteOutboxEventValues({ activeTraceparent: () => parent });
  for (const current of [PARENT, NEXT, undefined, "invalid"]) {
    parent = current;
    const row = encode(event);
    const expected = { ...event, metadata: { source: "form", ...([PARENT, NEXT].includes(current ?? "") ? { [KEY]: current } : {}) } };
    assert.deepEqual(row, outboxEventValues(expected));
  }
  assert.equal(event.metadata?.[KEY], NEXT, "caller-owned metadata is never changed");
});

test("a broken trace reader cannot block event persistence or retain a caller-supplied parent", () => {
  const encode = createSiteOutboxEventValues({ activeTraceparent: () => { throw new Error("trace context unavailable"); } });
  assert.deepEqual(encode(event), outboxEventValues({ ...event, metadata: { source: "form" } }));
});
