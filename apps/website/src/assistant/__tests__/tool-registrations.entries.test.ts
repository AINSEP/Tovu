import { buildConfirmedAssistantToolRegistrations } from "./fixtures/confirmed-registrations.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { InMemoryContentTypeRepo, NoopContentTypeIndexProvisioner } from "@jini-ai/cms/content-types";
import { registerContentType } from "../../features/content-types/write-service.js";
import { entriesAgentToolCatalog } from "@jini-ai/cms/entries";
import type { AgentToolDefinition as EntriesAgentToolDefinition } from "@jini-ai/core";
import { InMemoryEntryRepo } from "@jini-ai/cms/entries";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeEntriesTools } from "@jini-ai/cms/entries/site/tool-registrations";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeEntriesTools() });

/**
 * @file The Entries (Collections authoring surface) tool-wiring test file — mirrors
 * `tool-registrations.widgets-contracts.test.ts`/`tool-registrations.settings.test.ts`'s own shape:
 * catalog completeness, published contract parity, the risk cross-check, the ADR-021 §2
 * authorization half (mixed self-enforcing writes + inline-gated read), field-validation shape
 * rejection, and a multi-tool workflow test chaining create -> update -> publish -> unpublish.
 *
 * Real in-memory adapters throughout (`InMemoryEntryRepo`, `InMemoryContentTypeRepo`), no mocking
 * of the chokepoint itself, per Constitution Article V (Integration-First Testing) — mirrors
 * `tool-registrations.widgets-contracts.test.ts`'s identical discipline.
 */

const WORKSPACE_ID = "ws-entries-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";
const CONTENT_TYPE_KEY = "article";

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const entryRepo = new InMemoryEntryRepo();
  const contentTypeRepo = new InMemoryContentTypeRepo();
  const authorizeCalls: Array<Record<string, unknown>> = [];

  let counter = 0;
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    outbox: { enqueue: async () => undefined },
    entryRepo,
    contentTypeRepo,
    authorize: async (params: Record<string, unknown>, optional: Record<string, unknown> = {}) => {
      authorizeCalls.push({ ...params, ...optional });
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, entryRepo, contentTypeRepo, authorizeCalls };
}

/** Registers a real, active content type with one required 'summary' text field, through the real
 * chokepoint — so field-validation tests exercise genuine domain rejection, not a fixture stub. */
async function seedContentType(deps: RegistryDepsWithoutLimiter): Promise<void> {
  const routeDeps = deps as unknown as { contentTypeRepo: InMemoryContentTypeRepo };
  const ctDeps = {
    repo: routeDeps.contentTypeRepo,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    ids: { newId: () => `ct-${Math.random()}` },
    authorize: async () => ({ allowed: true, reason: "matched" }),
    indexProvisioner: new NoopContentTypeIndexProvisioner(),
    outbox: { enqueue: async () => undefined },
  };
  const result = await registerContentType({
    deps: ctDeps,
    input: {
      actorId: PRINCIPAL_ID,
      workspaceId: WORKSPACE_ID,
      key: CONTENT_TYPE_KEY,
      label: "Article",
      fields: [{ name: "summary", kind: "text", required: true, queryable: false }],
    },
  });
  if (!result.ok) throw result.error;
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function catalogEntry(toolId: string): EntriesAgentToolDefinition {
  const entry = entriesAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

function entriesRegistrations(deps: RegistryDepsWithoutLimiter, includeContentReadCollapse = true): Map<string, ToolRegistration> {
  return new Map(buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions, includeContentReadCollapse } }).filter((r) => r.descriptor.id.startsWith("collections_entry_") || r.descriptor.id === "collection_entry_set_visibility" || r.descriptor.id === "content_read.collection_entry").map((r) => [r.descriptor.id, r]));
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = entriesRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

const VALID_FIELDS_JSON = { ext: { site: { summary: "hello" } } };

// ---------------------------------------------------------------------------
// 1. Catalog completeness
// ---------------------------------------------------------------------------

test("exactly the 6 Entries operations are wired — the entire catalog, no delete/purge tool", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual(
    [...entriesRegistrations(deps).keys()].sort(),
    ["collection_entry_set_visibility", "collections_entry_create", "collections_entry_publish", "collections_entry_unpublish", "collections_entry_update", "content_read.collection_entry"],
  );
  assert.equal(entriesAgentToolCatalog.length, 6, "sanity: no catalog entry is silently excluded");
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired Entries registration publishes its catalog entry's inputSchema and description verbatim", () => {
  const { deps } = fakeRouteDeps();
  // Compare the source catalog before the host read-id projection; contracts.test.ts checks that projection.
  for (const [id, registration] of entriesRegistrations(deps, false)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.collection_entry") continue;
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    assert.deepEqual(registration.descriptor.inputSchema, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }, { readsCollapsed: false }).inputSchema, `${id}'s published schema must be its catalog entry's`);
    assert.equal(registration.descriptor.description, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }, { readsCollapsed: false }).description);
  }
});

test("requiresConfirmation is unset on every wired Entries tool", () => {
  const { deps } = fakeRouteDeps();
  for (const [, registration] of entriesRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined);
  }
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the independent risk classification agrees with the catalog for all 5 wired Entries tools", () => {
  const { deps } = fakeRouteDeps();
  for (const id of entriesRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.collection_entry") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a catalog entry cannot downgrade its own risk — declaring collections_entry_create sideEffects:'none' fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "collections_entry_create", catalogEntry: { ...catalogEntry("collections_entry_create"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("the ToolPolicy layer is a pass-through 'allow' for every wired Entries registration", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of entriesRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 4. Authorization (ADR-021 §2) — mixed shape: 4 self-enforcing writes + 1 inline-gated read
// ---------------------------------------------------------------------------

test("collections_entry_list: calls authorize() with admin.collections.read, inline (listEntries has no authorize of its own)", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired("content_read.collection_entry", deps).handler(executionContext(undefined));

  assert.equal(authorizeCalls.length, 1);
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "admin.collections.read");
});

test("collections_entry_list: a denied principal is rejected", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(() => wired("content_read.collection_entry", deps).handler(executionContext(undefined)), /ENTRIES_FORBIDDEN: .*is not authorized for 'admin\.collections\.read'/);
});

test("collections_entry_create: calls authorize() with admin.collections.manage (createEntry's own self-enforced check)", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  await seedContentType(deps);
  authorizeCalls.length = 0;

  await wired("collections_entry_create", deps).handler(executionContext({ type: CONTENT_TYPE_KEY, slug: "hello-world", title: "Hello World", fieldsJson: VALID_FIELDS_JSON }));

  assert.ok(authorizeCalls.length >= 1);
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "admin.collections.manage");
});

test("collections_entry_create: a denied principal is rejected and nothing is written", async () => {
  const { deps, entryRepo } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () => wired("collections_entry_create", deps).handler(executionContext({ type: CONTENT_TYPE_KEY, slug: "s", title: "T" })),
    /ENTRIES_FORBIDDEN: principal '.*' cannot create an entry \(insufficient_permission\)/,
  );
  assert.equal((await entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID })).length, 0);
});

for (const toolId of ["collections_entry_update", "collections_entry_publish", "collections_entry_unpublish"]) {
  test(`${toolId}: a denied principal is rejected`, async () => {
    const { deps } = fakeRouteDeps({ allow: false });
    // `createEntry`/`resolveExistingEntryForTransition` (`write-service.ts`) throw their OWN
    // domain-worded `ForbiddenError` — a different message shape than the kit's
    // `requireToolPermission` helper (used only by the inline-gated read), but the SAME class and
    // the SAME "denied means nothing runs" guarantee.
    await assert.rejects(
      () => wired(toolId, deps).handler(executionContext({ id: "nonexistent", expectedVersion: 1 })),
      /ENTRIES_FORBIDDEN: principal '.*' cannot modify entry 'nonexistent' \(insufficient_permission\)/,
    );
  });
}

// ---------------------------------------------------------------------------
// 5. Field-validation shape rejection
// ---------------------------------------------------------------------------

test("collections_entry_create rejects fieldsJson missing a required field, with the schema attached for retry", async () => {
  const { deps } = fakeRouteDeps();
  await seedContentType(deps);

  const error = await wired("collections_entry_create", deps)
    .handler(executionContext({ type: CONTENT_TYPE_KEY, slug: "bad", title: "Bad", fieldsJson: { ext: { site: {} } } }))
    .then(
      () => null,
      (e: unknown) => e as Error,
    );

  assert.ok(error, "missing required field must reject");
  assert.match(error.message, /required field is missing/);
  assert.match(error.message, /will not resolve on retry without an input change/);
  assert.match(error.message, /"required":\["type","slug","title"\]/, "the published schema must travel with the failure");
});

// ---------------------------------------------------------------------------
// 6. Multi-tool workflow — create -> update -> publish -> unpublish, id/version threaded throughout
// ---------------------------------------------------------------------------

test("workflow: create an entry, update it, publish it, then unpublish it — version and id thread through consistently", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  await seedContentType(deps);
  const assertManageGate = () => {
    assert.equal(authorizeCalls[0]?.permission, "admin.collections.manage");
    assert.equal(authorizeCalls[0]?.principalId, PRINCIPAL_ID);
    assert.equal(authorizeCalls[0]?.workspaceId, WORKSPACE_ID);
    assert.equal(authorizeCalls[0]?.entityType, "entry");
  };

  // Step 1: create.
  const created = (await wired("collections_entry_create", deps).handler(
    executionContext({ type: CONTENT_TYPE_KEY, slug: "my-article", title: "My Article", fieldsJson: VALID_FIELDS_JSON }),
  )) as { entry: { id: string; status: string; version: number; title: string } };
  assert.equal(created.entry.status, "draft");
  assert.equal(created.entry.version, 1);
  const entryId = created.entry.id;

  authorizeCalls.length = 0;
  // Step 2: update, using the id AND version step 1 returned.
  const updated = (await wired("collections_entry_update", deps).handler(
    executionContext({ id: entryId, expectedVersion: created.entry.version, title: "My Updated Article" }),
  )) as { entry: { id: string; title: string; version: number; status: string } };
  assertManageGate();
  assert.equal(updated.entry.id, entryId, "the update must operate on the SAME entry created in step 1");
  assert.equal(updated.entry.title, "My Updated Article");
  assert.equal(updated.entry.version, 2, "version must have advanced from step 1's version 1");
  assert.equal(updated.entry.status, "draft", "updating must not itself change status");

  // A stale version from step 1 must now be rejected (proves the version returned really is live).
  await assert.rejects(
    () => wired("collections_entry_update", deps).handler(executionContext({ id: entryId, expectedVersion: 1, title: "Stale Write" })),
    /expected version 1/,
  );

  authorizeCalls.length = 0;
  // Step 3: publish, using step 2's own returned version.
  const published = (await wired("collections_entry_publish", deps).handler(
    executionContext({ id: entryId, expectedVersion: updated.entry.version }),
  )) as { entry: { id: string; status: string; version: number; publishedAt: string | null } };
  assertManageGate();
  assert.equal(published.entry.id, entryId);
  assert.equal(published.entry.status, "published");
  assert.equal(published.entry.version, 3);
  assert.ok(published.entry.publishedAt, "publishedAt must be set");

  authorizeCalls.length = 0;
  // Step 4: unpublish, chained off step 3's own returned version — proves the full chain leaves
  // consistent, inspectable state end to end, not just that each tool works alone.
  const unpublished = (await wired("collections_entry_unpublish", deps).handler(
    executionContext({ id: entryId, expectedVersion: published.entry.version }),
  )) as { entry: { id: string; status: string; version: number; publishedAt: string | null; title: string } };
  assertManageGate();
  assert.equal(unpublished.entry.id, entryId);
  assert.equal(unpublished.entry.status, "unpublished");
  assert.equal(unpublished.entry.version, 4);
  assert.equal(unpublished.entry.publishedAt, published.entry.publishedAt, "publishedAt is left as-is by unpublish, not cleared");
  assert.equal(unpublished.entry.title, "My Updated Article", "the title from step 2 must still be intact after two lifecycle transitions");

  // Cross-check via the read tool: the list must reflect the SAME final state.
  const listed = (await wired("content_read.collection_entry", deps).handler(executionContext({ type: CONTENT_TYPE_KEY }))) as {
    items: Array<{ id: string; status: string; version: number }>;
  };
  const row = listed.items.find((item) => item.id === entryId);
  assert.ok(row, "the entry must appear in the list");
  assert.equal(row.status, "unpublished");
  assert.equal(row.version, 4);
});
