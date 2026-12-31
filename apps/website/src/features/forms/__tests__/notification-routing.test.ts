import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryEventBus } from "@jini-ai/infra/events/memory-bus";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo, registerFormNotifySubscriber } from "@jini-ai/cms/forms";
import { notificationPorts, recipients, validateRoutes, type RoutedNotify } from "../notification-routing.js";

const route = (op: "equals" | "notEquals" | "empty" | "notEmpty", email: string) => ({
  when: { match: "all" as const, rules: [{ field: "topic", op, value: "sales" }] }, recipients: [email],
});
const notify: RoutedNotify = { enabled: true, recipients: ["other@example.org"],
  routes: [route("equals", "sales@example.org"), route("notEmpty", "Sales@example.org")] };
const fields = [{ id: "topic", label: "Topic", type: "text" as const, required: false }];

test("matches arrays, whitespace and missing values using declared rules only", () => {
  assert.deepEqual(recipients(notify, { topic: ["sales", "other"] }), ["sales@example.org"]);
  assert.deepEqual(recipients(notify, { topic: " " }), notify.recipients);
  assert.deepEqual(recipients({ ...notify, routes: [route("empty", "empty@example.org"), route("notEquals", "other@example.org")] }, {}),
    ["empty@example.org", "other@example.org"]);
  assert.equal(recipients({ ...notify, routes: [] }, {}), notify.recipients);
});

test("rejects removed fields and malformed addresses", () => {
  assert.throws(() => validateRoutes({ fields: [], notify }));
  assert.throws(() => validateRoutes({ fields, notify: { ...notify, routes: [route("empty", "bad")] } }));
});

test("concurrent accepted submissions enqueue isolated, deduplicated jobs", async () => {
  const bus = new InMemoryEventBus();
  const formDefinitionRepo = new InMemoryFormDefinitionRepo();
  const formSubmissionRepo = new InMemoryFormSubmissionRepo();
  const workspaceId = "w", formDefinitionId = "f", now = new Date(0).toISOString();
  await formDefinitionRepo.create({ workspaceId, id: formDefinitionId, fields, notify, name: "Contact", slug: "contact",
    status: "active", createdAt: now, updatedAt: now, version: 1 });
  const jobs: string[] = [];
  await registerFormNotifySubscriber({
    ...notificationPorts({ bus, formDefinitionRepo, formSubmissionRepo }),
    sender: { email: "forms@example.org" }, logger: { warn: () => {} },
    mailer: { send: async () => assert.fail() },
    outbox: { enqueue: async event => { jobs.push(event.id); } },
  });
  await Promise.all(["sales", ""].map(async (topic, i) => {
    const submissionId = String(i);
    await formSubmissionRepo.create({ workspaceId, id: submissionId, formDefinitionId, data: { topic }, sourceIp: null, submittedAt: now });
    await bus.publish({ id: submissionId, workspaceId, name: "form.submission.received", occurredAt: now,
      payload: { workspaceId, formDefinitionId, submissionId } });
  }));
  assert.deepEqual(jobs.sort(), ["forms:notify:0:sales@example.org", "forms:notify:1:other@example.org"]);
});
