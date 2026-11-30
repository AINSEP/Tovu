import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import type { FormsModuleDeps } from "../../runtime/composition/modules/forms.js";
import { createFormsModule } from "../../runtime/composition/modules/forms.js";

const NOW = "2026-11-29T00:00:00.000Z";
const PROOF = { receiptId: "receipt-1", policyVersion: "1" };
const EVENT = {
  id: "event-1", name: "form.submission.received", workspaceId: "ws", occurredAt: NOW,
  payload: { workspaceId: "ws", formDefinitionId: "form-1", submissionId: "submission-1",
    analyticsProvenance: { granted: true, subjectId: "visitor-1", consentProof: PROOF } },
};

async function deliveryHarness(
  { consent, capture }: {
    consent: NonNullable<FormsModuleDeps["visitorAnalyticsDeliveryAllowed"]>;
    capture: FormsModuleDeps["tracker"]["capture"];
  }, _optional = {},
) {
  const bus = new InMemoryEventBus();
  const outbox = new InMemoryOutbox();
  const formDefinitionRepo = new InMemoryFormDefinitionRepo();
  const formSubmissionRepo = new InMemoryFormSubmissionRepo();
  await formDefinitionRepo.create({
    id: "form-1", workspaceId: "ws", name: "Contact", slug: "contact", fields: [],
    notify: { enabled: true, recipients: ["ops@example.com"] }, status: "active", version: 1,
    createdAt: NOW, updatedAt: NOW,
  });
  createFormsModule({ bus, outbox, formDefinitionRepo, formSubmissionRepo,
    tracker: { ...createTracker({}), capture }, visitorAnalyticsDeliveryAllowed: consent,
    mailer: {
      capabilities: () => ({ driver: "console", supportsIdempotencyKey: false,
        supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false }),
      send: async () => { throw new Error("Source planning must enqueue a separate mail job"); },
      sendBatch: async () => [],
    },
  }).start?.();
  // The notification owner registers delivery first, then its source-event subscriber.
  await new Promise<void>(resolve => setImmediate(resolve));
  let siblings = 0;
  await bus.subscribe({ eventName: EVENT.name, handler: async () => { siblings++; } });
  return { bus, outbox, siblings: () => siblings };
}

for (const failure of ["consent", "capture-throw", "capture-reject"] as const) {
  test(`${failure} failure suppresses optional analytics and preserves notification planning and sibling delivery`, async () => {
    let captures = 0;
    const harness = await deliveryHarness({
      consent: async () => {
        if (failure === "consent") throw new Error("Consent receipt store is unavailable");
        return true;
      },
      capture: () => {
        captures++;
        const error = new Error("Analytics admission is unavailable");
        if (failure === "capture-throw") throw error;
        return Promise.reject(error);
      },
    });
    await assert.doesNotReject(harness.bus.publish(EVENT));
    assert.equal(harness.siblings(), 1);
    assert.equal(captures, failure === "consent" ? 0 : 1);
    const jobs = await harness.outbox.claimPending({ batchSize: 10, nowIso: NOW });
    assert.deepEqual(jobs.map(row => ({ id: row.id, name: row.event.name, payload: row.event.payload })), [{
      id: "forms:notify:submission-1:ops@example.com", name: "form.notification.deliver",
      payload: { workspaceId: "ws", formDefinitionId: "form-1", submissionId: "submission-1", recipient: "ops@example.com" },
    }]);
  });
}

for (const allowed of [false, true]) {
  test(`delivery consent ${allowed ? "granted" : "withdrawn"} preserves mail and gates bounded conversion metadata`, async () => {
    const captures: unknown[] = [];
    const proofs: unknown[] = [];
    const harness = await deliveryHarness({
      consent: async ({ proof }) => { proofs.push(proof); return allowed; },
      capture: (event, options) => { captures.push({ event, options }); },
    });
    await harness.bus.publish(EVENT);
    assert.deepEqual(proofs, [PROOF]);
    assert.deepEqual(captures, allowed ? [{
      event: { name: "form_submitted", userId: "visitor-1" },
      options: { properties: { eventId: "event-1", formId: "form-1", formSlug: "contact", deliveryMode: "live" } },
    }] : []);
    assert.equal(harness.siblings(), 1);
    assert.equal((await harness.outbox.claimPending({ batchSize: 10, nowIso: NOW })).length, 1);
  });
}
