import { deriveDuplicateName } from "#src/features/content-duplication/copy-naming-policy";
import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry } from "@jini-ai/core";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";
import { executeCommand, InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { buildFormsRegistrations, type FormsToolDeps } from "../tool-registrations.js";
import { submitForm } from "../index.js";
import { InMemoryEventBus } from "@jini-ai/infra/events/memory-bus";
import { createRouteIncidentReporter } from "../../../server/__tests__/helpers/route-incident-reporter.js";

test("assistant tools create/edit a dropdown with options and persist only declared submissions", async () => {
  let id = 0;
  const deps: FormsToolDeps = {
    workspaceId: "ws", executeCommand, clock: { nowMs: () => 1000 }, idGen: { newId: () => `id-${++id}` },
    authorize: async () => ({ allowed: true, reason: "owner" }), changeSets: new InMemoryChangeSetRepo(),
    formDefinitionRepo: new InMemoryFormDefinitionRepo(), formSubmissionRepo: new InMemoryFormSubmissionRepo(),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
  };
  const registry = createToolRegistry({});
  for (const registration of buildFormsRegistrations(deps, { deriveDuplicateName })) registry.register(registration);
  const toolExecutor = createToolExecutor({ registry });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: "formsfields" });
  let callId = 0;
  const call = (toolId: string, input: unknown) => delegatedToolExecuteRoute.handle({ input: { runId: run.id, toolUseId: `call-${++callId}`, toolId, input }, deps: { reportInternalError: createRouteIncidentReporter().reportInternalError, lifecycle, toolExecutor, resolvePrincipal: () => ({ id: "owner" }) } });
  const field = { id: "topic", label: "Topic", type: "select", required: true, options: [{ value: "sales", label: "Sales" }] };
  const created = await call("forms_create_definition", { name: "Contact", slug: "contact", fields: [field] });
  assert.equal(created.ok, true);
  const definition = (await deps.formDefinitionRepo.list({ workspaceId: "ws" }))[0];
  assert.ok(definition, "The form definition must be saved");
  assert.ok(definition.fields[0], "The saved form must retain its first control");
  assert.equal(definition.fields[0].type, "select");
  const updated = await call("forms_update_definition", { formId: definition.id, expectedVersion: definition.version, fields: [{ ...field, options: [...field.options, { value: "help", label: "Help" }], helpText: "Pick a topic" }] });
  assert.equal(updated.ok, true);
  const submitDeps = { crypto: globalThis.crypto, definitionRepo: deps.formDefinitionRepo, submissionRepo: deps.formSubmissionRepo, clock: deps.clock, idGen: deps.idGen, outbox: deps.outbox, bus: new InMemoryEventBus(), rateLimiter: { check: async () => ({ allowed: true as const }) } };
  const input = { workspaceId: "ws", slug: "contact", sourceIp: "127.0.0.1", body: { topic: "help" } };
  await submitForm({ deps: submitDeps, input });
  await assert.rejects(submitForm({ deps: submitDeps, input: { ...input, body: { topic: "unknown" } } }));
  const page = await deps.formSubmissionRepo.listByDefinition({ workspaceId: "ws", formDefinitionId: definition.id, limit: 10 });
  assert.deepEqual(page.items.map((row) => row.data), [{ topic: "help" }]);
});

import { JSDOM } from "jsdom";
import { conditions } from "../conditions.js";
import { TOVU_WIDGET_RENDER_HOST } from "#src/server/runtime/composition/widget-render-host";

const fields = [
  { type: "text" as const, id: "topic", label: "Topic", required: false },
  { type: "email" as const, id: "reply", label: "Reply", required: true, attributes: {
    "data-show-when": JSON.stringify({ match: "all", rules: [{ field: "topic", op: "notEmpty" }, { field: "topic", op: "equals", value: "help" }] }),
  } },
  { type: "text" as const, id: "extra", label: "Extra", required: false, attributes: {
    "data-show-when": JSON.stringify({ match: "any", rules: [{ field: "reply", op: "empty" }, { field: "topic", op: "notEquals", value: "help" }] }),
  } },
];

test("conditions remove hidden forged data before validation and storage", async () => {
  const repo = new InMemoryFormSubmissionRepo();
  const definition = { id: "def", workspaceId: "ws", slug: "contact", fields, name: "Contact", status: "active", version: 1 };
  let id = 0;
  const deps = {
    crypto: globalThis.crypto, definitionRepo: { findBySlug: async () => definition }, submissionRepo: repo,
    clock: { nowMs: () => 1000 }, idGen: { newId: () => String(++id) }, bus: new InMemoryEventBus(),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
    rateLimiter: { check: async () => ({ allowed: true }) },
  } as unknown as Parameters<typeof submitForm>[0]["deps"];
  const submit = (body: Record<string, unknown>) => submitForm({ deps, input: { workspaceId: "ws", slug: "contact", sourceIp: "127.0.0.1", body } });
  await assert.rejects(submit({ topic: "help" }), /validation|required|invalid/i);
  await submit({ topic: "sales", reply: "invalid", extra: "keep" });
  await submit({ topic: "help", reply: "a@example.com", extra: "discard" });
  const page = await repo.listByDefinition({ workspaceId: "ws", formDefinitionId: "def", limit: 10 });
  assert.deepEqual(page.items.map(row => row.data).sort((a, b) => String(a.topic).localeCompare(String(b.topic))), [
    { topic: "help", reply: "a@example.com" }, { topic: "sales", extra: "keep" },
  ]);
  assert.throws(() => conditions(fields.slice(1)), /circular references/);
});

test("builder controls toggle on input and remain fillable without JavaScript", () => {
  const host = TOVU_WIDGET_RENDER_HOST.contactForm;
  const html = "<form>" + host.forms.renderHtmlFormBody({ fields, hooks: host.presentation.hooks }) + "</form>";
  const plain = new JSDOM(html);
  assert.equal(plain.window.document.querySelector("[required],[disabled]"), null);
  const { window } = new JSDOM(html, { runScripts: "dangerously" });
  const input = (id: string) => window.document.querySelector<HTMLInputElement>('[name="' + id + '"]');
  const topic = input("topic");
  assert.ok(topic, "The topic controller must be rendered");
  assert.equal(input("reply")?.disabled, true);
  topic.value = "help";
  topic.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(input("reply")?.disabled, false);
  assert.equal(input("reply")?.parentElement?.hidden, false);
  window.close();
  plain.window.close();
});

test("restoring a controller applies its retained answer to dependents in the same input event", () => {
  const host = TOVU_WIDGET_RENDER_HOST.contactForm;
  const html = "<form>" + host.forms.renderHtmlFormBody({ fields, hooks: host.presentation.hooks }) + "</form>";
  const { window } = new JSDOM(html, { runScripts: "dangerously" });
  function change(name: string, value: string) {
    const input = window.document.querySelector<HTMLInputElement>(`[name="${name}"]`);
    assert.ok(input, `expected ${name} control`);
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  try {
    change("topic", "help");
    change("reply", "a@example.com");
    change("topic", "sales");
    change("topic", "help");
    const data = new window.FormData(window.document.forms[0]);
    assert.equal(data.get("reply"), "a@example.com");
    assert.equal(data.has("extra"), false);
  } finally {
    window.close();
  }
});
