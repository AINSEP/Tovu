import { deriveDuplicateName } from "#src/features/content-duplication/copy-naming-policy";
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { executeCommand, InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { buildFormsRegistrations, type FormsToolDeps } from "../tool-registrations.js";

/**
 * @file A taken form slug, on the assistant's create path, names a free slug so a separate form is created
 * instead of the older form being reused. The admin form's own message is pinned elsewhere and not changed here.
 */

const FIELDS = [{ id: "email", label: "Email", type: "email", required: true }];

function harness(): { create: (input: unknown) => Promise<unknown>; repo: InMemoryFormDefinitionRepo; tools: ToolRegistration[] } {
  let id = 0;
  const repo = new InMemoryFormDefinitionRepo();
  const deps: FormsToolDeps = {
    workspaceId: "ws", executeCommand, clock: { nowMs: () => 0 }, idGen: { newId: () => { id += 1; return `id-${id}`; } },
    authorize: async () => ({ allowed: true, reason: "owner" }), changeSets: new InMemoryChangeSetRepo(),
    formDefinitionRepo: repo, formSubmissionRepo: new InMemoryFormSubmissionRepo(),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
  };
  const tools = buildFormsRegistrations(deps, { deriveDuplicateName });
  const create = async (input: unknown) => {
    const context: ToolExecutionContext = { executionId: "exec", principal: { id: "owner" }, run: { id: "run" }, input, signal: new AbortController().signal };
    const tool = tools.find(item => item.descriptor.id === "forms_create_definition");
    assert.ok(tool, "the create tool is registered");
    return tool.handler(context);
  };
  return { create, repo, tools };
}

test("a taken slug is refused with the next free slug named, and nothing is written", async () => {
  const { create, repo } = harness();
  await create({ name: "Contact", slug: "contact", fields: FIELDS });
  await assert.rejects(create({ name: "Contact again", slug: "contact", fields: FIELDS }), (error: unknown) => {
    assert.ok(error instanceof Error, "an error was thrown");
    assert.match(error.message, /^FORMS_SLUG_CONFLICT: a form with slug 'contact' already exists\./, error.message);
    assert.match(error.message, /use another slug such as 'contact-2'/, error.message);
    assert.match(error.message, /not reused/, error.message);
    return true;
  });
  assert.equal((await repo.list({ workspaceId: "ws" })).length, 1, "the refused create stored no second form");
});

test("the suggestion skips slugs that are taken too", async () => {
  const { create } = harness();
  for (const slug of ["contact", "contact-2"]) await create({ name: slug, slug, fields: FIELDS });
  await assert.rejects(create({ name: "Contact again", slug: "contact", fields: FIELDS }), /use another slug such as 'contact-3'/);
});

test("the suggested slug creates a separate form beside the first", async () => {
  const { create, repo } = harness();
  await create({ name: "Contact", slug: "contact", fields: FIELDS });
  await create({ name: "Contact again", slug: "contact-2", fields: FIELDS });
  assert.deepEqual((await repo.list({ workspaceId: "ws" })).map(form => form.slug).sort(), ["contact", "contact-2"]);
});

test("a refusal that is not a slug conflict carries no suggestion", async () => {
  const { create } = harness();
  await assert.rejects(create({ name: "New", slug: "new", fields: FIELDS }), (error: unknown) => {
    assert.ok(error instanceof Error, "an error was thrown");
    assert.doesNotMatch(error.message, /another slug such as/, error.message);
    assert.match(error.message, /slug 'new' is reserved/, error.message);
    return true;
  });
});
