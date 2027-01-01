import { deriveDuplicateName } from "#src/features/content-duplication/copy-naming-policy";
import { createContributionRegistry, resolveHostReadRefs, batchDescriptorFor } from "@jini-ai/core";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * Covers, for the 3 Forms tools, the union of what
 * `tool-registrations.contracts.test.ts` and `tool-registrations.authorization.test.ts` cover for
 * content-types: published contracts, risk cross-check, the confirmation-transport guard, the
 * model-facing output projection, and the full ADR-021 authorization half.
 *
 * Uses the REAL `InMemoryFormDefinitionRepo` / `InMemoryChangeSetRepo` (as
 * `forms/__tests__/write-service.test.ts` does) rather than hand-rolled write-log fakes, so
 * "nothing was written" is asserted against actual repo state, not against a spy.
 *
 * See APPLY-5 for the two small edits the pre-existing shared test files need.
 */
import { executeCommand } from "@jini-ai/cms/core/commands";
import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { type AgentToolDefinition } from "@jini-ai/core";
import { formsAgentToolCatalog, InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import type { FormDefinitionRecord, FormSubmissionRecord } from "@jini-ai/cms/forms";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { resolveBatchableTools } from "../batch-tool-inputs.js";
import { createRetiredReadToolIdRewriter, RETIRED_READ_TOOL_TO_CARD } from "../content-read-tool.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeFormsTools } from "../../features/forms/tool-registrations.js";
import type { FormDeliveryStatusPort, FormDeliveryStatusRow } from "@jini-ai/core/contracts/headless/form-delivery-status";
import type { FormSubmissionsPullPort, FormSubmissionsPullResult } from "@jini-ai/cms/forms/site/import-remote-submissions";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeFormsTools({ deriveDuplicateName }) });

const pointRetiredReadsAtCards = createRetiredReadToolIdRewriter({ retiredIds: new Set(RETIRED_READ_TOOL_TO_CARD.keys()) });

const WORKSPACE_ID = "ws-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

const VALID_FIELDS = [{ id: "email", label: "Email", type: "email", required: true }];

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const repo = new InMemoryFormDefinitionRepo();
  const submissionRepo = new InMemoryFormSubmissionRepo();
  const authorizeCalls: Array<Record<string, unknown>> = [];
  const order: string[] = [];

  let counter = 0;
  const deps = {
    executeCommand,
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    changeSets: new InMemoryChangeSetRepo(),
    outbox: { enqueue: async () => { order.push("outbox.enqueue"); } },
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      order.push("authorize");
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
    formDefinitionRepo: {
      findById: (r: { workspaceId: string; id: string }) => { order.push("repo.findById"); return repo.findById(r); },
      findBySlug: (r: Parameters<typeof repo.findBySlug>[0]) => { order.push("repo.findBySlug"); return repo.findBySlug(r); },
      list: (r: Parameters<typeof repo.list>[0]) => { order.push("repo.list"); return repo.list(r); },
      isSlugTaken: (r: Parameters<typeof repo.isSlugTaken>[0]) => { order.push("repo.isSlugTaken"); return repo.isSlugTaken(r); },
      create: async (record: FormDefinitionRecord) => { order.push("repo.create"); return repo.create(record); },
      update: async (record: FormDefinitionRecord) => { order.push("repo.update"); return repo.update(record); },
    },
    formSubmissionRepo: {
      findById: (r: { workspaceId: string; id: string }) => { order.push("submissionRepo.findById"); return submissionRepo.findById(r); },
      create: async (record: FormSubmissionRecord) => { order.push("submissionRepo.create"); return submissionRepo.create(record); },
      listByDefinition: (r: { workspaceId: string; formDefinitionId: string; limit: number }, optional: { cursor?: string | null } = {}) => {
        order.push("submissionRepo.listByDefinition");
        return submissionRepo.listByDefinition(r, optional);
      },
    },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, repo, submissionRepo, authorizeCalls, order };
}

/** Seeds one submission directly through the repo — there is no forms_submit tool (submission is a site-visitor action, not an admin one). */
async function seedSubmission(submissionRepo: InMemoryFormSubmissionRepo, formDefinitionId: string, overrides: Partial<FormSubmissionRecord> = {}): Promise<FormSubmissionRecord> {
  const record: FormSubmissionRecord = {
    id: overrides.id ?? "submission-1",
    workspaceId: WORKSPACE_ID,
    formDefinitionId,
    data: overrides.data ?? { email: "visitor@example.com" },
    sourceIp: overrides.sourceIp ?? "203.0.113.5",
    submittedAt: overrides.submittedAt ?? "2026-07-28T00:00:00.000Z",
  };
  await submissionRepo.create(record);
  return record;
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

// An independent specification of the host addition. Neither the registration under test
// nor its golden supplies expected routing fields. All engine fields remain pinned too.
function expectedRoutingSchema(schema: unknown) {
  const original = schema as { properties: { notify: { properties: { recipients: unknown } } } };
  const { notify } = original.properties;
  const routes = {
    type: "array", description: "Send to all matching routes once per address. notify.recipients is the fallback. Clear with [].",
    items: { type: "object", additionalProperties: false, required: ["when", "recipients"], properties: {
      recipients: notify.properties.recipients,
      when: { type: "object", additionalProperties: false, required: ["match", "rules"], properties: {
        match: { type: "string", enum: ["all", "any"] },
        rules: { type: "array", minItems: 1, items: {
          type: "object", additionalProperties: false, required: ["field", "op"], properties: {
            field: { type: "string" },
            op: { type: "string", enum: ["equals", "notEquals", "empty", "notEmpty"] },
            value: { type: "string", description: "Required for equals and notEquals." },
          },
        } },
      } },
    } },
  };
  assert.equal(Object.hasOwn(notify.properties, "routes"), false, "review host extension when engine adds routing");
  return { ...original, properties: { ...original.properties, notify: { ...notify, properties: { ...notify.properties, routes } } } };
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = formsAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  // Registrations publish the entry with its `{{read:<entity>}}` references resolved by the host's vocabulary.
  const resolved = resolveHostReadRefs({ value: entry }, { hostReads: contentReadVocabulary });
  if (toolId === "forms_create_definition" || toolId === "forms_update_definition") {
    return { ...resolved, inputSchema: expectedRoutingSchema(resolved.inputSchema) };
  }
  if (toolId !== "forms_set_definition_status") return resolved;
  const schema = resolved.inputSchema as { properties: Record<string, unknown> };
  return { ...resolved, inputSchema: { ...schema, properties: { ...schema.properties, expectedVersion: {
    type: "integer", minimum: 0, description: "Pass panel.version from get_page_context for the open item.",
  } } } };
}

function formsRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(
    buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } })
      .filter((r) => r.descriptor.id.startsWith("forms_") || r.descriptor.id === "content_read.form_definition")
      .map((r) => [r.descriptor.id, r]),
  );
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = formsRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/** Seeds a definition through the real create tool, so tests operate on genuine domain output. */
async function seedDefinition(deps: RegistryDepsWithoutLimiter): Promise<{ id: string }> {
  const out = (await wired("forms_create_definition", deps).handler(
    executionContext({ name: "Contact", slug: "contact", fields: VALID_FIELDS }),
  )) as { definition: { id: string } };
  return out.definition;
}

// ---------------------------------------------------------------------------
// 1. The catalog is complete and honest about what Forms can do
// ---------------------------------------------------------------------------

test("exactly the Forms definition, provider and submission operations are wired — no invented delete, publish, or archive", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...formsRegistrations(deps).keys()].sort(), [
    "content_read.form_definition",
    "forms_create_definition",
    "forms_delivery_status",
    "forms_get_submission",
    "forms_list_providers",
    "forms_list_submissions",
    "forms_pull_submissions",
    "forms_set_definition_status",
    "forms_update_definition",
  ]);
});

test("no forms_delete_submission is wired — it stays human-UI-only (see agent-tools.ts's file header)", () => {
  const { deps } = fakeRouteDeps();
  const wiredIds = [...formsRegistrations(deps).keys()];
  assert.equal(wiredIds.some((id) => /delete/i.test(id)), false);
  assert.equal(formsAgentToolCatalog.some((tool) => /delete/i.test(tool.name)), false, "the omission belongs in the catalog too");
});

test("INV-08: no wired tool is named for a delete, and none claims to delete a form definition", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of formsRegistrations(deps)) {
    const { description } = registration.descriptor;
    assert.ok(description, `'${id}' must carry a description`);
    assert.equal(/delete|destroy|purge|drop|remove/i.test(id), false, `'${id}' must not be named for a delete — FormDefinitionRepoPort exposes no delete method to call`);
    // Carve out negated clauses first ("no tool can delete...", "never permanently deleted"), then
    // match any inflection of the verb — narrowing the verb to dodge a negated false positive (the
    // trailing-`s`-only form this replaced) under-matches "delete"/"deleting"/"delete the X".
    const claim = description.replace(/\b(never|no|not|cannot|can't|won't)\b[^.;—]*/gi, "");
    assert.equal(
      /\b(delete|destroy|purge|drop)(s|d|ing)?\b/i.test(claim),
      false,
      `'${id}' must not claim to delete — disabling is the only retire path`,
    );
  }
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired Forms registration publishes its catalog entry's inputSchema and description", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of formsRegistrations(deps)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.form_definition" || id === "content_read.collection_content_type") continue;
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    // A batchable tool publishes its catalog entry plus the shared `items` field. The full assembly
    // collapses every read into its card, so retired read ids in Jini's prose point at the card.
    const catalog = pointRetiredReadsAtCards({ ...registration, descriptor: {
      ...registration.descriptor, inputSchema: catalogEntry(id).inputSchema, description: catalogEntry(id).description,
    } }).descriptor;
    const [batchable] = resolveBatchableTools({ registrations: [{ ...registration, descriptor: catalog }] });
    const expected = batchable ? batchDescriptorFor({ descriptor: catalog, tool: batchable }) : catalog;
    assert.deepEqual(registration.descriptor.inputSchema, expected.inputSchema, `${id}'s published schema must be its catalog entry's, not a second copy`);
    assert.equal(registration.descriptor.description, expected.description);
  }
});

test("requiresConfirmation is unset on every wired Forms tool — setting it with no ExecutionDelegate would park the execution forever", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of formsRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined, `${id} must not request confirmation until a transport exists`);
  }
});

test("a rejected fields payload returns the tool's own schema plus an explicit non-retryable instruction", async () => {
  const { deps } = fakeRouteDeps();
  const error = await wired("forms_create_definition", deps)
    .handler(executionContext({ name: "Contact", slug: "contact", fields: [{ id: "when", label: "When", type: "unsupported-field-type", required: false }] }))
    .then(() => null, (e: unknown) => e as Error);

  assert.ok(error, "an out-of-vocabulary field type must reject");
  assert.match(error.message, /will not resolve on retry without an input change/);
  assert.match(error.message, /"additionalProperties":false/, "the published schema must travel with the failure");
  assert.match(error.message, /"textarea"/, "the schema in the message must actually list the accepted field types");
});

test("the immutable slug is not accepted as an update input — the schema forbids it and the domain ignores it", async () => {
  const { deps } = fakeRouteDeps();
  const { id } = await seedDefinition(deps);

  const schema = catalogEntry("forms_update_definition").inputSchema as { properties: Record<string, unknown> };
  assert.equal("slug" in schema.properties, false, "forms_update_definition must not advertise a slug input");

  const out = (await wired("forms_update_definition", deps).handler(executionContext({ formId: id, name: "Renamed", slug: "hijacked", expectedVersion: 1 }))) as {
    definition: { slug: string; name: string };
  };
  assert.equal(out.definition.slug, "contact", "slug must be unchanged even when supplied");
  assert.equal(out.definition.name, "Renamed");
});

test("an empty update patch is refused rather than reported as a successful no-op", async () => {
  const { deps } = fakeRouteDeps();
  const { id } = await seedDefinition(deps);

  await assert.rejects(
    () => wired("forms_update_definition", deps).handler(executionContext({ formId: id, expectedVersion: 1 })),
    /at least one of 'name', 'fields', or 'notify' is required/,
  );
});

test("an out-of-vocabulary status is refused rather than silently ignored", async () => {
  const { deps } = fakeRouteDeps();
  const { id } = await seedDefinition(deps);

  await assert.rejects(
    () => wired("forms_set_definition_status", deps).handler(executionContext({ formId: id, status: "archived" })),
    /'status' must be exactly 'active' or 'disabled'/,
  );
});

test("a valid 'disabled' status is accepted through the tool", async () => {
  const { deps } = fakeRouteDeps();
  const { id } = await seedDefinition(deps);

  const result = (await wired("forms_set_definition_status", deps).handler(executionContext({ formId: id, status: "disabled" }))) as {
    definition: { status: string };
  };
  assert.equal(result.definition.status, "disabled");
});

// ---------------------------------------------------------------------------
// 3. Output projection
// ---------------------------------------------------------------------------

test("a tool result is an explicit model-facing view: workspaceId and timestamps dropped, id kept for the next call's formId", async () => {
  const { deps } = fakeRouteDeps();
  const created = (await wired("forms_create_definition", deps).handler(
    executionContext({ name: "Contact", slug: "contact", fields: VALID_FIELDS }),
  )) as { definition: Record<string, unknown> };

  assert.deepEqual(Object.keys(created.definition).sort(), ["fields", "id", "name", "notify", "slug", "status", "version"]);
  assert.equal("workspaceId" in created.definition, false, "the agent is already scoped to one workspace it cannot change");
  assert.equal("createdAt" in created.definition, false);
  assert.equal(created.definition.status, "active");
});

test("the returned fields/recipients arrays are copies — a tool caller cannot mutate domain state through them", async () => {
  const { deps, repo } = fakeRouteDeps();
  const created = (await wired("forms_create_definition", deps).handler(
    executionContext({ name: "Contact", slug: "contact", fields: VALID_FIELDS, notify: { enabled: true, recipients: ["ops@example.com"] } }),
  )) as { definition: { id: string; fields: unknown[]; notify: { recipients: string[] } } };

  created.definition.fields.push({ id: "injected", label: "x", type: "text", required: false });
  created.definition.notify.recipients.push("attacker@example.com");

  const stored = await repo.findById({ workspaceId: WORKSPACE_ID, id: created.definition.id });
  assert.equal(stored?.fields.length, 1, "pushing onto the returned view must not reach the stored record");
  assert.deepEqual(stored?.notify.recipients, ["ops@example.com"]);
});

// ---------------------------------------------------------------------------
// 4. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the real Forms catalog and tool-registrations' independent classification agree for all three wired tools", () => {
  const { deps } = fakeRouteDeps();
  for (const id of formsRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.form_definition" || id === "content_read.collection_content_type") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a Forms catalog entry cannot downgrade its own risk — declaring sideEffects:'none' fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "forms_create_definition", catalogEntry: { ...catalogEntry("forms_create_definition"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("no wired Forms tool carries a confirmation-requiring actor-class rule", () => {
  const { deps } = fakeRouteDeps();
  for (const id of formsRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.form_definition" || id === "content_read.collection_content_type") continue;
    assert.notEqual(catalogEntry(id).actorClassRule, "confirmer-must-equal-own-delegatedBy");
  }
});

// ---------------------------------------------------------------------------
// 5. Authorization (ADR-021 §2) — the pass-through ToolPolicy is safe only because of this
// ---------------------------------------------------------------------------

const TOOL_INPUTS: Record<string, (seededId: string) => Record<string, unknown>> = {
  // Takes no arguments at all (see `forms/agent-tools.ts`). Included here rather than excluded
  // alongside the two submission reads because, despite being a read, it enforces through the
  // same observable shape the loop below asserts: one `requireToolPermission` call carrying
  // `admin.forms.manage` + `entityType: "form_definition"`, awaited before the repo is touched.
  "content_read.form_definition": () => ({}),
  forms_list_providers: () => ({}),
  forms_create_definition: () => ({ name: "Contact", slug: "contact-2", fields: VALID_FIELDS }),
  forms_update_definition: (id) => ({ formId: id, name: "Renamed", expectedVersion: 1 }),
  forms_set_definition_status: (id) => ({ formId: id, status: "disabled" }),
};

test("every SELF-ENFORCING Forms tool has a known input fixture — a newly wired one must be added here, not silently skipped", () => {
  // Definition writes self-enforce inside write-service.ts's executeCommand; definition/provider
  // discovery uses the same permission and entity type before any reads. The loop checks both.
  // forms_list_submissions/forms_get_submission are NOT self-enforcing (no domain service layer to
  // inherit a gate from — see tool-registrations.ts's file header) and carry an extra `entityType`
  // in their authorize() call, so they get their own dedicated block further down instead, mirroring
  // how tool-registrations.authorization.test.ts splits collections_content_type_list out.
  const { deps } = fakeRouteDeps();
  const selfEnforcing = [...formsRegistrations(deps).keys()].filter((id) => !["forms_list_submissions", "forms_get_submission", "forms_pull_submissions", "forms_delivery_status"].includes(id));
  assert.deepEqual(selfEnforcing.sort(), Object.keys(TOOL_INPUTS).sort());
});

for (const toolId of Object.keys(TOOL_INPUTS)) {
  test(`${toolId}: calls authorize() with its catalog's declared permission and the run's principal`, async () => {
    const { deps, authorizeCalls } = fakeRouteDeps();
    const { id } = await seedDefinition(deps);
    authorizeCalls.length = 0;

    await wired(toolId, deps).handler(executionContext(TOOL_INPUTS[toolId](id)));

    assert.equal(authorizeCalls.length, 1, "exactly one authorization evaluation — ADR-021 §2 'one evaluator'");
    assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
    // A `content_read.*` card is catalogued in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so this cross-check has nothing to resolve for it. The
    // card's own expectation is still asserted independently just below/above.
    if (!toolId.startsWith("content_read.")) {
      assert.equal(authorizeCalls[0].permission, catalogEntry(toolId).authorization.permission);
    }
    assert.equal(authorizeCalls[0].permission, "admin.forms.manage");
    assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
    assert.equal(authorizeCalls[0].entityType, "form_definition");
  });

  test(`${toolId}: a denied principal is rejected and NOTHING is written`, async () => {
    const { deps: seedDeps, repo: seedRepo } = fakeRouteDeps();
    const { id } = await seedDefinition(seedDeps);
    const before = await seedRepo.findById({ workspaceId: WORKSPACE_ID, id });

    const { deps, repo, order } = fakeRouteDeps({ allow: false });
    assert.ok(before, "sanity: the seed really did create a definition when allowed");
    await repo.create(structuredClone(before));
    const definitionsBefore = structuredClone(await repo.list({ workspaceId: WORKSPACE_ID }));
    const changesBefore = structuredClone(await deps.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID }));
    await assert.rejects(
      () => wired(toolId, deps).handler(executionContext(TOOL_INPUTS[toolId](id))),
      (error: unknown) => {
        // `withModelFacingErrors` (forms/tool-registrations.ts) reclassifies the kit's
        // `ForbiddenError` into a `ToolInputError` prefixed `FORMS_FORBIDDEN:` so the real reason
        // reaches the model instead of the SEC-005-redacted `INTERNAL_ERROR` a non-`ToolInputError`
        // collapses into — the 2026-09-16 "always say the real reason" sweep, matching what
        // `tool-registrations.widgets-authorization.test.ts` already pins for Widgets. What this
        // test exists to prove is unchanged and still asserted below: the gate runs ahead of every
        // durable effect.
        assert.ok(error instanceof ToolInputError, `expected ToolInputError (ForbiddenError wrapped), got ${String(error)}`);
        assert.match((error as Error).message, /^FORMS_FORBIDDEN: /);
        assert.match((error as Error).message, new RegExp(PRINCIPAL_ID));
        assert.match((error as Error).message, /admin\.forms\.manage/);
        return true;
      },
    );

    assert.deepEqual(await repo.list({ workspaceId: WORKSPACE_ID }), definitionsBefore, "the permission gate must run ahead of every durable effect");
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id }), before);
    assert.deepEqual(await deps.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID }), changesBefore);
    assert.equal(order.some((effect) => ["repo.create", "repo.update", "outbox.enqueue"].includes(effect)), false, "no durable write may occur before the refusal");
    assert.ok(before, "sanity: the seed really did create a definition when allowed");
  });

  test(`${toolId}: authorize() runs before the repo is even read`, async () => {
    const { deps, order } = fakeRouteDeps();
    const { id } = await seedDefinition(deps);
    order.length = 0;

    await wired(toolId, deps).handler(executionContext(TOOL_INPUTS[toolId](id)));

    assert.equal(order[0], "authorize", `first observable effect was '${order[0]}', not the authorization check`);
    if (toolId === "content_read.form_definition") assert.ok(order.includes("repo.list"), "the definition list read must be observed");
  });
}

test("the ToolPolicy layer is a pass-through 'allow' for every Forms registration — enforcement is the domain layer's, by design", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of formsRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

test("all three definition tools declare admin.forms.manage, and it is a capability Forms actually declares", () => {
  for (const toolId of Object.keys(TOOL_INPUTS)) {
    // A `content_read.*` card is catalogued in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so this cross-check has nothing to resolve for it. The
    // card's own expectation is still asserted independently just below/above.
    if (!toolId.startsWith("content_read.")) {
      assert.equal(catalogEntry(toolId).authorization.permission, "admin.forms.manage");
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Submission reads — a separate permission tier, not self-enforcing
// ---------------------------------------------------------------------------

test("forms_list_submissions / forms_get_submission declare admin.forms.submissions.read — never admin.forms.manage", () => {
  assert.equal(catalogEntry("forms_list_submissions").authorization.permission, "admin.forms.submissions.read");
  assert.equal(catalogEntry("forms_get_submission").authorization.permission, "admin.forms.submissions.read");
});

test("forms_list_submissions: calls authorize() with admin.forms.submissions.read before reading the repo, and returns submissions newest-first", async () => {
  const { deps, submissionRepo, authorizeCalls, order } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  await seedSubmission(submissionRepo, formId, { id: "s-1", submittedAt: "2026-07-28T00:00:00.000Z" });
  await seedSubmission(submissionRepo, formId, { id: "s-2", submittedAt: "2026-07-29T00:00:00.000Z" });
  authorizeCalls.length = 0;
  order.length = 0;

  const result = (await wired("forms_list_submissions", deps).handler(executionContext({ formId }))) as {
    submissions: Array<{ id: string; data: Record<string, unknown>; sourceIp: string }>;
    nextCursor: string | null;
  };

  assert.equal(authorizeCalls.length, 1, "exactly one authorization evaluation");
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "admin.forms.submissions.read");
  assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
  assert.equal(order[0], "authorize", "the gate must run before the repo is read");
  assert.deepEqual(result.submissions.map((s) => s.id), ["s-2", "s-1"], "newest-first");
  assert.deepEqual(Object.keys(result.submissions[0]).sort(), ["data", "formDefinitionId", "id", "sourceIp", "submittedAt"]);
  assert.equal("workspaceId" in result.submissions[0], false, "the agent is already scoped to one workspace it cannot change");
});

test("forms_list_submissions: a denied principal is rejected and the submission repo is never read", async () => {
  const { deps, order } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () => wired("forms_list_submissions", deps).handler(executionContext({ formId: "some-form" })),
    (error: unknown) => {
      // Same reclassification as the definition tools above; the "never read the repo" guarantee
      // this test owns is asserted below and is untouched by it.
      assert.ok(error instanceof ToolInputError, `expected ToolInputError (ForbiddenError wrapped), got ${String(error)}`);
      assert.match((error as Error).message, /^FORMS_FORBIDDEN: /);
      assert.match((error as Error).message, /admin\.forms\.submissions\.read/);
      return true;
    },
  );
  assert.equal(order.includes("submissionRepo.listByDefinition"), false, "the gate must run ahead of the read, not alongside it");
});

test("forms_list_submissions: an out-of-range limit is refused", async () => {
  const { deps } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  await assert.rejects(
    () => wired("forms_list_submissions", deps).handler(executionContext({ formId, limit: 500 })),
    /'limit' must be an integer between 1 and 100/,
  );
});

// A non-string cursor used to read as "no cursor" and silently restart at page 1.
test("forms_list_submissions: a non-string cursor is refused before the repo is read", async () => {
  const { deps, order } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  for (const cursor of [123, null, ["c-1"]]) {
    await assert.rejects(
      () => wired("forms_list_submissions", deps).handler(executionContext({ formId, cursor })),
      (error: unknown) => error instanceof ToolInputError && error.message === "'cursor' must be a string",
    );
  }
  assert.equal(order.includes("submissionRepo.listByDefinition"), false);
});

test("forms_list_submissions: an unknown formId is reported not found", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(
    () => wired("forms_list_submissions", deps).handler(executionContext({ formId: "no-such-form" })),
    /form definition 'no-such-form' was not found/,
  );
});

test("forms_list_submissions: a provided cursor is threaded through to the repo read", async () => {
  const { deps, submissionRepo } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  await seedSubmission(submissionRepo, formId, { id: "s-1" });

  let observedCursor: string | undefined;
  const originalList = submissionRepo.listByDefinition.bind(submissionRepo);
  submissionRepo.listByDefinition = (async (r: { workspaceId: string; formDefinitionId: string; limit: number }, optional: { cursor?: string | null } = {}) => {
    observedCursor = optional.cursor ?? undefined;
    return originalList(r, optional);
  }) as typeof submissionRepo.listByDefinition;

  await wired("forms_list_submissions", deps).handler(executionContext({ formId, cursor: "cursor-abc" }));
  assert.equal(observedCursor, "cursor-abc");
});

test("forms_get_submission: calls authorize() with admin.forms.submissions.read and an entityId, and returns the one submission", async () => {
  const { deps, submissionRepo, authorizeCalls } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  await seedSubmission(submissionRepo, formId, { id: "s-only", data: { email: "a@b.test" } });
  authorizeCalls.length = 0;

  const result = (await wired("forms_get_submission", deps).handler(executionContext({ formId, submissionId: "s-only" }))) as {
    submission: { id: string; data: Record<string, unknown> };
  };

  assert.equal(authorizeCalls.length, 1);
  assert.equal(authorizeCalls[0].permission, "admin.forms.submissions.read");
  assert.equal(authorizeCalls[0].entityId, "s-only");
  assert.equal(result.submission.id, "s-only");
  assert.deepEqual(result.submission.data, { email: "a@b.test" });
});

test("forms_get_submission: authorize() runs before the submission repo is even read", async () => {
  const { deps, submissionRepo, order } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  await seedSubmission(submissionRepo, formId, { id: "s-only" });
  order.length = 0;

  await wired("forms_get_submission", deps).handler(executionContext({ formId, submissionId: "s-only" }));

  assert.equal(order[0], "authorize", `first observable effect was '${order[0]}', not the authorization check`);
  assert.ok(order.includes("submissionRepo.findById"), "the submission read must be observed");
});

test("forms_get_submission: a denied principal is rejected and the submission repo is never read", async () => {
  const { deps, order } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () => wired("forms_get_submission", deps).handler(executionContext({ formId: "some-form", submissionId: "some-submission" })),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError, `expected ToolInputError (ForbiddenError wrapped), got ${String(error)}`);
      assert.match((error as Error).message, /^FORMS_FORBIDDEN: /);
      assert.match((error as Error).message, /admin\.forms\.submissions\.read/);
      return true;
    },
  );
  assert.deepEqual(order, ["authorize"], "the gate must run ahead of every read, not alongside it");
});

test("END TO END: forms_list_submissions -> forms_get_submission by the listed id returns the SAME data", async () => {
  const { deps, submissionRepo } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  await seedSubmission(submissionRepo, formId, { id: "s-chain", data: { email: "chain@example.test" }, sourceIp: "198.51.100.7" });

  const { submissions } = (await wired("forms_list_submissions", deps).handler(executionContext({ formId }))) as {
    submissions: Array<{ id: string; data: Record<string, unknown>; sourceIp: string; submittedAt: string }>;
  };
  assert.equal(submissions.length, 1);
  const listed = submissions[0];

  const { submission: fetched } = (await wired("forms_get_submission", deps).handler(executionContext({ formId, submissionId: listed.id }))) as {
    submission: { id: string; data: Record<string, unknown>; sourceIp: string; submittedAt: string };
  };

  assert.deepEqual(fetched, listed, "the two tools must agree on the same submission's shape and values");
  assert.equal(fetched.data.email, "chain@example.test");
});

test("forms_get_submission: a submission belonging to a different form is reported not found", async () => {
  const { deps, submissionRepo } = fakeRouteDeps();
  const { id: formId } = await seedDefinition(deps);
  const otherOut = (await wired("forms_create_definition", deps).handler(
    executionContext({ name: "Other", slug: "other-form", fields: VALID_FIELDS }),
  )) as { definition: { id: string } };
  await seedSubmission(submissionRepo, otherOut.definition.id, { id: "s-other" });

  await assert.rejects(
    () => wired("forms_get_submission", deps).handler(executionContext({ formId, submissionId: "s-other" })),
    /was not found/,
  );
});

test('normalization: creates three real form definitions in one batch and isolates an ambiguous item', async () => {
  const { executeRegisteredTool } = await import('./fixtures/execute-registered-tool.js');
  const { deps, repo } = fakeRouteDeps();
  const registration = wired('forms_create_definition', deps);
  const items = ['Contact', 'Inquiry', 'Newsletter'].map(name => ({ name, slug: name.toLowerCase(), fields: VALID_FIELDS }));
  const result = await executeRegisteredTool({ registration, input: { items } }, { principalId: PRINCIPAL_ID });
  assert.equal(result.status, 'completed');
  assert.equal((result.output as { succeeded: number }).succeeded, 3);
  for (const item of items) assert.ok(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: item.slug }));
  const partial = await executeRegisteredTool({ registration, input: { items: [
    { ...items[0], slug: 'bad', SLUG: 'other' }, { ...items[1], slug: 'valid-next' },
  ] } }, { principalId: PRINCIPAL_ID });
  const batch = partial.output as { failed: number; succeeded: number; results: { error?: string }[] };
  assert.equal(batch.failed, 1); assert.equal(batch.succeeded, 1);
  assert.match(batch.results[0]!.error!, /Send only 'slug'/);
  assert.equal(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: 'bad' }), null);
  assert.ok(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: 'valid-next' }));
});

test('normalization: one form object in items uses the batch owner and reports the shorthand', async () => {
  const { executeRegisteredTool } = await import('./fixtures/execute-registered-tool.js');
  const { deps, repo } = fakeRouteDeps();
  const result = await executeRegisteredTool({ registration: wired('forms_create_definition', deps), input: {
    items: { name: 'Single', slug: 'single', fields: VALID_FIELDS },
  } }, { principalId: PRINCIPAL_ID });
  assert.equal(result.status, 'completed');
  assert.equal((result.output as { succeeded: number }).succeeded, 1);
  assert.ok(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: 'single' }));
  assert.deepEqual(result.normalizationNotes, ['items: object→one-item array']);
});

test('delegated normalization: real forms persist for array and single-object batches; an ambiguous item has no effect', async () => {
  const { executeDelegatedRegisteredTool, delegatedText } = await import('./fixtures/execute-registered-tool.js');
  const { deps, repo } = fakeRouteDeps();
  const registration = wired('forms_create_definition', deps);
  for (const items of [
    ['Contact', 'Inquiry', 'Newsletter'].map(name => ({ name, slug: name.toLowerCase(), fields: VALID_FIELDS })),
    { name: 'Single', slug: 'single', fields: VALID_FIELDS },
  ]) {
    const reply = await executeDelegatedRegisteredTool({ registration, input: { items } }, { principalId: PRINCIPAL_ID });
    assert.equal(reply.isError, undefined, delegatedText(reply));
    const visible = JSON.parse(delegatedText(reply));
    assert.equal(visible.status, 'completed');
    assert.equal(visible.output.succeeded, Array.isArray(items) ? 3 : 1);
    for (const item of Array.isArray(items) ? items : [items]) assert.ok(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: item.slug }));
  }
  const partial = await executeDelegatedRegisteredTool({ registration, input: { items: [
    { name: 'Bad', slug: 'bad', SLUG: 'other', fields: VALID_FIELDS },
    { name: 'Next', slug: 'next', fields: VALID_FIELDS },
  ] } }, { principalId: PRINCIPAL_ID });
  const visible = JSON.parse(delegatedText(partial));
  assert.deepEqual([visible.output.failed, visible.output.succeeded], [1, 1]);
  assert.match(visible.output.results[0].error, /Send only 'slug'/);
  assert.equal(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: 'bad' }), null);
  assert.ok(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: 'next' }));
});

// ---------------------------------------------------------------------------
// forms_pull_submissions — the composed form destination pull (RouteDeps.formSubmissionsPull)
// ---------------------------------------------------------------------------

test("forms_pull_submissions: authorizes admin.forms.manage first, then returns the pull's own report", async () => {
  const { deps, authorizeCalls, order } = fakeRouteDeps();
  const calls: unknown[][] = [];
  (deps as unknown as Record<string, unknown>).formSubmissionsPull = { pull: async (...args: unknown[]) => { order.push("pull"); calls.push(args); return { message: "Imported 1 new form submission from 1 published site.", destinations: [] }; } };
  const out = await wired("forms_pull_submissions", deps).handler(executionContext({ targetId: "host-a" }));
  assert.deepEqual(out, { message: "Imported 1 new form submission from 1 published site.", destinations: [] });
  assert.deepEqual(order, ["authorize", "pull"]);
  assert.deepEqual({ permission: authorizeCalls[0]?.permission, entityType: authorizeCalls[0]?.entityType }, { permission: "admin.forms.manage", entityType: "form_submission" });
  assert.deepEqual(calls, [[{ workspaceId: WORKSPACE_ID }, { targetId: "host-a" }]]);
  await wired("forms_pull_submissions", deps).handler(executionContext({}));
  assert.deepEqual(calls[1], [{ workspaceId: WORKSPACE_ID }, {}]);
});

test("forms_pull_submissions: a denied principal never reaches the host", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  let pulls = 0;
  (deps as unknown as Record<string, unknown>).formSubmissionsPull = { pull: async () => { pulls += 1; return { message: "", destinations: [] }; } };
  await assert.rejects(() => wired("forms_pull_submissions", deps).handler(executionContext({})), /FORMS_FORBIDDEN: /);
  assert.equal(pulls, 0);
});

test("forms_pull_submissions: without the composed port it says it is unavailable and what to do", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(() => wired("forms_pull_submissions", deps).handler(executionContext({})),
    (error: unknown) => error instanceof ToolInputError && /not available on this site's server\. Restart the site, then try again\./.test((error as Error).message));
});

// ---------------------------------------------------------------------------
// forms_delivery_status — per-binding delivery status (RouteDeps.formDeliveryStatus)
// ---------------------------------------------------------------------------

test("forms_delivery_status: a denied principal is refused before any delivery status is read", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps({ allow: false });
  let reads = 0;
  const formDeliveryStatus: FormDeliveryStatusPort = {
    forSubmission: async () => { reads += 1; return []; },
    recentUnfinished: async () => { reads += 1; return []; },
  };
  for (const input of [{ submissionId: "s1" }, {}]) {
    await assert.rejects(() => wired("forms_delivery_status", { ...deps, formDeliveryStatus }).handler(executionContext(input)), /FORMS_FORBIDDEN: /);
  }
  assert.equal(reads, 0);
  assert.deepEqual(authorizeCalls.map(call => call.permission), ["admin.forms.submissions.read", "admin.forms.submissions.read"]);
});

// The repo's `recentUnfinished` no longer re-checks `limit`; this refusal is the only guard.
test("forms_delivery_status: a limit outside 1-50 or not an integer is refused before any delivery status is read", async () => {
  const { deps } = fakeRouteDeps({ allow: true });
  const limits: (number | undefined)[] = [];
  const formDeliveryStatus: FormDeliveryStatusPort = {
    forSubmission: async () => [],
    recentUnfinished: async (_required, optional) => { limits.push(optional?.limit); return []; },
  };
  for (const limit of [0, 51, 1.5, "10"]) {
    await assert.rejects(() => wired("forms_delivery_status", { ...deps, formDeliveryStatus }).handler(executionContext({ limit })),
      (error: unknown) => error instanceof ToolInputError && (error as Error).message === "'limit' must be an integer between 1 and 50");
  }
  assert.deepEqual(limits, []);
  await wired("forms_delivery_status", { ...deps, formDeliveryStatus }).handler(executionContext({}));
  assert.deepEqual(limits, [50], "an omitted limit reads the maximum");
});

const RETRYING_ROW: FormDeliveryStatusRow = { bindingId: "b1", adapterId: "sheets", formId: "f1", submissionId: "s1",
  status: "retrying", attempts: 2, nextRetryAt: "2026-07-29T01:00:00.000Z", errorCode: "rate-limited" };

test("forms_delivery_status: with submissionId, authorizes that submission and reads only its per-binding rows", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  const reads: unknown[] = [];
  const formDeliveryStatus: FormDeliveryStatusPort = {
    forSubmission: async (required) => { reads.push(["forSubmission", required]); return [RETRYING_ROW]; },
    recentUnfinished: async (required, optional) => { reads.push(["recentUnfinished", required, optional]); return []; },
  };
  const out = await wired("forms_delivery_status", { ...deps, formDeliveryStatus }).handler(executionContext({ submissionId: "s1" }));
  assert.deepEqual(out, { deliveries: [RETRYING_ROW] });
  assert.deepEqual(reads, [["forSubmission", { workspaceId: WORKSPACE_ID, submissionId: "s1" }]]);
  assert.deepEqual({ entityType: authorizeCalls[0]?.entityType, entityId: authorizeCalls[0]?.entityId }, { entityType: "form_submission", entityId: "s1" });
});

test("forms_delivery_status: without submissionId, lists recent unfinished deliveries with the given limit", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  const reads: unknown[] = [];
  const formDeliveryStatus: FormDeliveryStatusPort = {
    forSubmission: async (required) => { reads.push(["forSubmission", required]); return []; },
    recentUnfinished: async (required, optional) => { reads.push(["recentUnfinished", required, optional]); return [RETRYING_ROW]; },
  };
  const out = await wired("forms_delivery_status", { ...deps, formDeliveryStatus }).handler(executionContext({ limit: 7 }));
  assert.deepEqual(out, { deliveries: [RETRYING_ROW] });
  assert.deepEqual(reads, [["recentUnfinished", { workspaceId: WORKSPACE_ID }, { limit: 7 }]]);
  assert.equal("entityId" in (authorizeCalls[0] ?? {}), false, "a listing is not authorized against one submission");
});

test("forms_delivery_status: only the reported fields reach the model, whatever else a status row carries (security pin)", async () => {
  const { deps } = fakeRouteDeps();
  const secret = "s" + "k-" + "x".repeat(20);
  // A row from a future repo shape: extra fields must be dropped by the tool's projection.
  const wider = { ...RETRYING_ROW, answers: { email: "visitor@example.com" }, connectionRef: secret };
  const formDeliveryStatus: FormDeliveryStatusPort = { forSubmission: async () => [wider], recentUnfinished: async () => [wider] };
  for (const input of [{ submissionId: "s1" }, {}]) {
    const out = await wired("forms_delivery_status", { ...deps, formDeliveryStatus }).handler(executionContext(input));
    assert.deepEqual(out, { deliveries: [RETRYING_ROW] });
  }
});

test("forms_delivery_status: without the composed status port it says it is unavailable and what to do", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(() => wired("forms_delivery_status", deps).handler(executionContext({})),
    (error: unknown) => error instanceof ToolInputError
      && (error as Error).message === "Form delivery status is not available on this site's server. Restart the site, then try again.");
});

test("forms_delivery_status: the catalog declares it read-only under the submissions read permission, limit 1-50", () => {
  const entry = catalogEntry("forms_delivery_status");
  assert.deepEqual({ sideEffects: entry.sideEffects, authorization: entry.authorization }, { sideEffects: "none", authorization: { permission: "admin.forms.submissions.read" } });
  const limit = (entry.inputSchema as { properties: Record<string, { minimum?: number; maximum?: number }> }).properties.limit;
  assert.deepEqual([limit?.minimum, limit?.maximum], [1, 50]);
});

test("forms_pull_submissions: returns the pull's per-form counts and totals unchanged", async () => {
  const { deps } = fakeRouteDeps();
  const report: FormSubmissionsPullResult = {
    message: "Imported 2 new form submissions from 1 published site.", destinations: [], ran: true,
    forms: [{ formId: "f1", formSlug: "contact", imported: 2, alreadyImported: 1, unmapped: 0, failed: 1 }],
    totals: { imported: 2, alreadyImported: 1, unmapped: 0, failed: 1 },
  };
  const formSubmissionsPull: FormSubmissionsPullPort = { pull: async () => report };
  assert.deepEqual(await wired("forms_pull_submissions", { ...deps, formSubmissionsPull }).handler(executionContext({})), report);
});

test("forms_pull_submissions: a pull refused by the receiver lease reports ran: false with its reason", async () => {
  const { deps } = fakeRouteDeps();
  const refused: FormSubmissionsPullResult = {
    message: "A pull of this host is already running.", destinations: [], ran: false, reason: "already-running",
    forms: [], totals: { imported: 0, alreadyImported: 0, unmapped: 0, failed: 0 },
  };
  const formSubmissionsPull: FormSubmissionsPullPort = { pull: async () => refused };
  assert.deepEqual(await wired("forms_pull_submissions", { ...deps, formSubmissionsPull }).handler(executionContext({})), refused);
});

test("form status refuses a stale panel version without overwriting the newer row", async () => {
  const { deps, repo } = fakeRouteDeps();
  const { id } = await seedDefinition(deps);
  const status = wired("forms_set_definition_status", deps);
  const before = await repo.findById({ id, workspaceId: WORKSPACE_ID });
  assert.ok(before);
  const expectedVersion = before.version;
  await status.handler(executionContext({ formId: id, status: "disabled", expectedVersion }));
  await assert.rejects(() => status.handler(executionContext({ formId: id, status: "active", expectedVersion })), /This item changed since it was opened, so nothing was changed\. Open it again to see the latest version, then retry\./);
  assert.equal((await repo.findById({ id, workspaceId: WORKSPACE_ID }))?.status, "disabled");
});
