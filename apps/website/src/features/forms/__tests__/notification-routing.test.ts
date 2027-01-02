import { submitForm } from "../index.js";
import type { DomainEvent } from "@jini-ai/core/contracts/events";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryEventBus } from "@jini-ai/infra/events/memory-bus";
import { FormFieldValidationError, InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo, registerFormNotifySubscriber } from "@jini-ai/cms/forms";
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
  // A bad condition is an input error that names the setting, as a bad address is.
  const malformed = { ...route("equals", "sales@example.org"), when: { match: "all" as const, rules: [] } };
  assert.throws(() => validateRoutes({ fields, notify: { ...notify, routes: [malformed] } }),
    (error: unknown) => error instanceof FormFieldValidationError && error.fieldErrors[0]?.field === "notify.routes");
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

test("the same rule controls visibility and delivery without putting recipients in visitor markup", async () => {
  const { visibleDefinition } = await import("../conditions.js");
  const { createContactFormResolver } = await import("@jini-ai/cms/widgets/resolvers");
  const { renderWidgetIr } = await import("#src/server/inbound/public-http/http/site/render/content-html");
  const formDefinitionRepo = new InMemoryFormDefinitionRepo();
  const when = route("equals", "sales@example.org").when;
  const definition = {
    id: "f", workspaceId: "w", slug: "contact", name: "Contact", version: 1, status: "active" as const,
    createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), notify,
    fields: [...fields, { id: "detail", type: "text" as const, label: "Detail", required: false,
      attributes: { "data-show-when": JSON.stringify(when) } }],
  };
  await formDefinitionRepo.create(definition);
  const body = { topic: "", detail: "sales" };
  const visible = visibleDefinition(definition, body);
  assert.deepEqual(visible.fields, fields);
  assert.deepEqual(body, { topic: "" });
  assert.deepEqual(recipients(notify, body), ["other@example.org"]);
  const resolver = createContactFormResolver({ formDefinitionRepo, crypto: globalThis.crypto });
  const forms = await resolver.resolveMany([{ id: "contact", widgetType: "contact-form", config: { formDefinitionId: "f" } }],
    { workspaceId: "w", preview: false });
  const result = forms.get("contact");
  assert.ok(result?.ok, "The submission must be accepted");
  assert.doesNotMatch(JSON.stringify(result.ir), /@example\.org/i);
  const html = renderWidgetIr(result.ir);
  assert.match(html, /name="topic"/);
  assert.doesNotMatch(html, /@example\.org/i);
});

async function notificationFixture(routed: boolean) {
  const bus = new InMemoryEventBus();
  const formDefinitionRepo = new InMemoryFormDefinitionRepo();
  const formSubmissionRepo = new InMemoryFormSubmissionRepo();
  const workspaceId = "w", formDefinitionId = "f", now = new Date(0).toISOString();
  await formDefinitionRepo.create({ workspaceId, id: formDefinitionId, name: "Contact", slug: "contact",
    fields: fields.map(field => ({ ...field, required: true })),
    notify: routed ? notify : { enabled: true, recipients: notify.recipients },
    status: "active", createdAt: now, updatedAt: now, version: 1 });
  const jobs: DomainEvent<unknown>[] = [];
  const sent: unknown[] = [];
  const outbox = { enqueue: async (event: DomainEvent<unknown>) => { jobs.push(event); },
    claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} };
  await registerFormNotifySubscriber({
    ...notificationPorts({ bus, formDefinitionRepo, formSubmissionRepo }),
    sender: { email: "forms@example.org" }, logger: { warn: () => {} }, outbox,
    mailer: { send: async message => { sent.push(message); return { ok: true, providerMessageId: "mock", acceptedAt: now }; } },
  });
  return { bus, formDefinitionRepo, formSubmissionRepo, workspaceId, formDefinitionId, now, jobs, sent, outbox };
}

test("failed validation produces no submission or notification with or without routes", async () => {
  for (const routed of [false, true]) {
    const f = await notificationFixture(routed);
    await assert.rejects(submitForm({ deps: {
      crypto: globalThis.crypto, definitionRepo: f.formDefinitionRepo, submissionRepo: f.formSubmissionRepo,
      clock: { nowMs: () => 1000 }, idGen: { newId: () => "id" }, bus: f.bus, outbox: f.outbox,
      rateLimiter: { check: async () => ({ allowed: true }) },
    }, input: { workspaceId: f.workspaceId, slug: "contact", body: {}, sourceIp: "127.0.0.1" } }), /validation|required|invalid/i);
    const rows = await f.formSubmissionRepo.listByDefinition({ workspaceId: f.workspaceId, formDefinitionId: f.formDefinitionId, limit: 10 });
    assert.deepEqual(rows.items, []);
    assert.deepEqual(f.jobs, []);
    assert.deepEqual(f.sent, []);
  }
});

test("removing a submission before delivery suppresses queued and replayed mail with or without routes", async () => {
  for (const routed of [false, true]) {
    const { bus, workspaceId, formDefinitionId, now, jobs, sent, formSubmissionRepo } = await notificationFixture(routed);
    const submissionId = "s";
    const event = { id: "received", workspaceId, name: "form.submission.received", occurredAt: now,
      payload: { workspaceId, formDefinitionId, submissionId } };
    await formSubmissionRepo.create({ workspaceId, id: submissionId, formDefinitionId, data: { topic: "sales" }, sourceIp: null, submittedAt: now });
    await bus.publish(event);
    assert.deepEqual(jobs.map(job => job.id), ["forms:notify:s:" + (routed ? "sales" : "other") + "@example.org"]);
    await formSubmissionRepo.hardDelete({ workspaceId, id: submissionId });
    await bus.publish(event);
    for (const job of jobs) await bus.publish(job);
    assert.deepEqual(sent, []);
  }
});
