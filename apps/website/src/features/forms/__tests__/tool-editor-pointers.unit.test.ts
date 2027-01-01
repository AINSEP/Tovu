import { deriveDuplicateName } from "#src/features/content-duplication/copy-naming-policy";
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionContext } from "@jini-ai/core";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { executeCommand, InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { buildFormsRegistrations, type FormsToolDeps } from "../tool-registrations.js";

test("form writes return the editor address and the button that changes status next", async () => {
  let id = 0;
  const deps: FormsToolDeps = {
    workspaceId: "ws", executeCommand, clock: { nowMs: () => 0 }, idGen: { newId: () => `id-${++id}` },
    authorize: async () => ({ allowed: true, reason: "owner" }), changeSets: new InMemoryChangeSetRepo(),
    formDefinitionRepo: new InMemoryFormDefinitionRepo(), formSubmissionRepo: new InMemoryFormSubmissionRepo(),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
  };
  const tools = buildFormsRegistrations(deps, { deriveDuplicateName });
  const call = async (toolId: string, input: unknown) => {
    const context: ToolExecutionContext = { executionId: "exec", principal: { id: "owner" }, run: { id: "run" }, input, signal: new AbortController().signal };
    const tool = tools.find(item => item.descriptor.id === toolId);
    assert.ok(tool, "the editor pointer tool is registered");
    return await tool.handler(context) as { definition: { id: string }; adminUrl?: string; statusButtonLabel?: string };
  };
  const created = await call("forms_create_definition", { name: "Contact", slug: "contact",
    fields: [{ id: "email", label: "Email", type: "email", required: true }] });
  assert.equal(created.adminUrl, `/admin/forms/${created.definition.id}`);
  assert.equal(created.statusButtonLabel, "Disable");
  const disabled = await call("forms_set_definition_status", { formId: created.definition.id, status: "disabled" });
  assert.equal(disabled.statusButtonLabel, "Enable");
});

test("assistant create and update return the routed notification settings", async () => {
  let id = 0;
  const tools = buildFormsRegistrations({
    workspaceId: "ws", executeCommand, clock: { nowMs: () => 0 }, idGen: { newId: () => "id-" + ++id },
    authorize: async () => ({ allowed: true, reason: "owner" }), changeSets: new InMemoryChangeSetRepo(),
    formDefinitionRepo: new InMemoryFormDefinitionRepo(), formSubmissionRepo: new InMemoryFormSubmissionRepo(),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
  }, { deriveDuplicateName });
  const call = async (id: string, input: unknown) => {
    const tool = tools.find(t => t.descriptor.id === id);
    assert.ok(tool, "The form tool should be registered");
    return await tool.handler({ executionId: "exec", principal: { id: "owner" }, run: { id: "run" },
      input, signal: new AbortController().signal }) as { definition: { id: string; version: number; notify: unknown } };
  };
  const when = { match: "any", rules: [{ field: "topic", op: "empty" }] };
  const notify = { enabled: true, recipients: [], routes: [{ when, recipients: ["office@example.org"] }] };
  const { definition } = await call("forms_create_definition", { name: "Contact", slug: "contact", notify,
    fields: [{ id: "topic", type: "text", label: "Topic", required: false }] });
  assert.deepEqual(definition.notify, notify);
  const edited = { ...notify, routes: [] };
  const saved = await call("forms_update_definition", { formId: definition.id, expectedVersion: definition.version, notify: edited });
  assert.deepEqual(saved.definition.notify, edited);
});
