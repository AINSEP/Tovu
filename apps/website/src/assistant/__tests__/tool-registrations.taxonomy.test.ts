import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";

import { InMemoryTokenStore } from "@jini-ai/core/gated-mutations";
import { InMemoryContentTypeRepo } from "@jini-ai/cms/content-types";
import { InMemoryEntryRepo } from "@jini-ai/cms/entries";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM, type DeliverResult } from "@jini-ai/daemon/surface-exchanges";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { InMemoryPostRepo } from "../../features/post/index.js";
import { type AgentToolDefinition as TaxonomyAgentToolDefinition } from "@jini-ai/core";
import { taxonomyAgentToolCatalog } from "../../features/taxonomy/tool-registrations.js";
import {
  InMemoryEntryTermRepo,
  InMemoryTaxonomyRepo,
  InMemoryTaxonomyRevisionRepo,
  InMemoryTermRepo,
  noopStampWatermark,
} from "@jini-ai/cms/taxonomy";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeTaxonomyTools } from "../../features/taxonomy/tool-registrations.js";
import { taxonomyDerivedRisk } from "@jini-ai/cms/taxonomy";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


/**
 * @file The Taxonomy (Categories & Tags) tool-wiring test file — mirrors
 * `tool-registrations.widgets-contracts.test.ts`/`tool-registrations.database-recovery.test.ts`'s
 * own shape: catalog completeness, published contract parity, the risk cross-check, the ADR-021 §2 authorization half
 * (self-enforcing writes + inline-gated read + the gated-mutation plan()'s own authorize), the
 * merge-plan's self-merge guard, and a multi-tool workflow test chaining create -> create -> assign
 * -> plan-merge -> rename -> list, and `taxonomy_execute_merge_term`'s human confirm (section 7).
 *
 * Real in-memory adapters throughout (`InMemoryTaxonomyRepo`, `InMemoryTermRepo`,
 * `InMemoryEntryTermRepo`, `InMemoryTaxonomyRevisionRepo`, `InMemoryPostRepo`,
 * `InMemoryTokenStore`), no mocking of the chokepoint itself, per Constitution Article V
 * (Integration-First Testing).
 */

// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeTaxonomyTools() });

const WORKSPACE_ID = "ws-taxonomy-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

/** `allow: false` denies every permission; `deny` denies only the permissions it names. */
function fakeRouteDeps(options: { allow?: boolean; deny?: string[] } = {}) {
  const allow = options.allow ?? true;
  const denied = new Set(options.deny ?? []);
  const taxonomyRepo = new InMemoryTaxonomyRepo();
  const termRepo = new InMemoryTermRepo();
  const entryTermRepo = new InMemoryEntryTermRepo();
  const taxonomyRevisionRepo = new InMemoryTaxonomyRevisionRepo();
  const postRepo = new InMemoryPostRepo({});
  const entryRepo = new InMemoryEntryRepo();
  const contentTypeRepo = new InMemoryContentTypeRepo();
  const authorizeCalls: Array<Record<string, unknown>> = [];

  let counter = 0;
  const authorize = async (params: Record<string, unknown>) => {
    authorizeCalls.push(params);
    return allow && !denied.has(params.permission as string) ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
  };
  const clock = { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW };
  const idGen = { newId: () => `id-${++counter}` };

  const deps = {
    workspaceId: WORKSPACE_ID,
    clock,
    idGen,
    outbox: { enqueue: async () => undefined },
    taxonomyRepo,
    termRepo,
    entryTermRepo,
    taxonomyRevisionRepo,
    postRepo,
    entryRepo,
    contentTypeRepo,
    authorize,
    stampWatermark: noopStampWatermark,
    gatedMutations: { gatewayDeps: { clock, idGen, authorize, tokens: new InMemoryTokenStore({}) } },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, taxonomyRepo, termRepo, entryTermRepo, taxonomyRevisionRepo, postRepo, contentTypeRepo, authorizeCalls };
}

/** Seeds one real 'post' row through the real chokepoint, for assign-terms/merge-overlap tests. */
async function seedPost(deps: RegistryDepsWithoutLimiter, title = "My Post"): Promise<string> {
  const id = deps.idGen.newId();
  const { post } = await createPost({
    deps: { reservedSegments: RESERVED_SEGMENTS, repo: deps.postRepo, clock: deps.clock },
    input: { workspaceId: WORKSPACE_ID, id, title, kind: "post" },
  });
  return post.id;
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function catalogEntry(toolId: string): TaxonomyAgentToolDefinition {
  const entry = taxonomyAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

function taxonomyRegistrations(deps: RegistryDepsWithoutLimiter, includeContentReadCollapse = true): Map<string, ToolRegistration> {
  return new Map(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions, includeContentReadCollapse } }).filter((r) => r.descriptor.id.startsWith("taxonomy_") || (r.descriptor.id === "content_read.taxonomy" || r.descriptor.id === "content_read.term")).map((r) => [r.descriptor.id, r]));
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = taxonomyRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

const WIRED_TAXONOMY_TOOL_IDS = [
  "content_read.taxonomy",
  "content_read.term",
  "taxonomy_assign_terms",
  "taxonomy_get_assigned_terms",
  "taxonomy_unassign_terms",
  "taxonomy_create_taxonomy",
  "taxonomy_create_term",
  "taxonomy_execute_merge_term",
  "taxonomy_plan_merge_term",
  "taxonomy_rename_term",
  // Jini 0.7.4x: one action-variant assignment tool; the assign/unassign ids stay as its aliases.
  "taxonomy_set_term_assignments",
].sort();

// ---------------------------------------------------------------------------
// 1. Catalog completeness — all 8 entries, the merge execute one behind a human confirm (2026-09-24)
// ---------------------------------------------------------------------------

test("all 11 taxonomy entries are registered", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...taxonomyRegistrations(deps).keys()].sort(), WIRED_TAXONOMY_TOOL_IDS);
  assert.equal(taxonomyAgentToolCatalog.length, 11);
});

test("taxonomy_execute_merge_term is registered, classified mutates-durable-state, and refused without its human-confirmed handler", () => {
  const { deps } = fakeRouteDeps();
  assert.equal(taxonomyRegistrations(deps).has("taxonomy_execute_merge_term"), true);
  assert.equal(taxonomyDerivedRisk.get("taxonomy_execute_merge_term"), "mutates-durable-state");
  assert.equal(catalogEntry("taxonomy_execute_merge_term").sideEffects, "mutates-durable-state");
  // The handler-less check stands for "a plain handler": still refused at build time.
  assert.throws(() => assertRiskMetadataIsWirable({ toolId: "taxonomy_execute_merge_term", catalogEntry: catalogEntry("taxonomy_execute_merge_term") }, { contributions: contributions }), {
    message:
      "tool-registrations: 'taxonomy_execute_merge_term' declares actorClassRule 'confirmer-must-equal-own-delegatedBy', which needs a human confirmer — " +
      "build its handler with humanConfirmedHandler so a human answers through the host's confirmation transport (see ACTOR_CLASS_RULES_REQUIRING_CONFIRMATION_TRANSPORT)",
  });
});

test("taxonomy_execute_merge_term keeps its confirmer-must-equal-own-delegatedBy rule", () => {
  assert.equal(catalogEntry("taxonomy_execute_merge_term").actorClassRule, "confirmer-must-equal-own-delegatedBy");
});

test("no taxonomy tool is named for a confirm step, and only taxonomy_execute_merge_term executes a merge — saying the user confirms", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of taxonomyRegistrations(deps)) {
    const { description } = registration.descriptor;
    assert.ok(description, `'${id}' must carry a description`);
    assert.equal(/confirm/i.test(id), false, `'${id}' must not be named for a confirm step`);
    if (id === "taxonomy_execute_merge_term") {
      // Jini 0.7.4x sections the description; it still says a human confirms before anything merges.
      assert.match(description, /^Combine one tag or category into another after human confirmation\.\n/);
      assert.match(description, /\nFails when: [^\n]*the user declines the confirmation\.$/);
      continue;
    }
    assert.equal(/execute_merge/i.test(id), false, `'${id}' must not be named for an execute step`);
    // Carve out negated clauses — mirrors `tool-registrations.widgets-contracts.test.ts`'s
    // negation-aware discipline. Only a POSITIVE claim of confirming a merge is disqualifying.
    const claim = description.replace(/\b(never|no|not|cannot|can't|won't|requires? a human to|asks the user to)\b[^.;—]*/gi, "");
    assert.equal(/\bconfirms?\b.*merge|\bmerge\b.*\bconfirms?\b/i.test(claim), false, `'${id}' must not claim it can confirm a merge`);
  }
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired taxonomy registration publishes its catalog entry's inputSchema and description verbatim", () => {
  const { deps } = fakeRouteDeps();
  // Compare the source catalog before the host read-id projection; contracts.test.ts checks that projection.
  for (const [id, registration] of taxonomyRegistrations(deps, false)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id.startsWith("content_read.")) continue;
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    assert.deepEqual(registration.descriptor.inputSchema, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }, { readsCollapsed: false }).inputSchema, `${id}'s published schema must be its catalog entry's`);
    assert.equal(registration.descriptor.description, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }, { readsCollapsed: false }).description);
  }
});

test("requiresConfirmation is unset on every wired taxonomy tool", () => {
  const { deps } = fakeRouteDeps();
  for (const [, registration] of taxonomyRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined);
  }
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the independent risk classification agrees with the catalog for all 9 wired taxonomy tools", () => {
  const { deps } = fakeRouteDeps();
  for (const id of taxonomyRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id.startsWith("content_read.")) continue;
    // Its actor-class rule needs the handler too — checked in section 1 above.
    if (id === "taxonomy_execute_merge_term") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a catalog entry cannot downgrade its own risk — declaring taxonomy_create_taxonomy sideEffects:'none' fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "taxonomy_create_taxonomy", catalogEntry: { ...catalogEntry("taxonomy_create_taxonomy"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("the ToolPolicy layer is a pass-through 'allow' for every wired taxonomy registration", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of taxonomyRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 4. Authorization (ADR-021 §2) — self-enforcing writes + inline-gated read + gateway's own plan() check
// ---------------------------------------------------------------------------

test("taxonomy_list: calls authorize() with admin.taxonomy.manage, inline (listTaxonomiesWithTerms has no authorize of its own)", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired("content_read.taxonomy", deps).handler(executionContext(undefined));

  assert.equal(authorizeCalls.length, 1);
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "admin.taxonomy.manage");
});

test("taxonomy_list: a denied principal is rejected", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(() => wired("content_read.taxonomy", deps).handler(executionContext(undefined)), /is not authorized for 'admin\.taxonomy\.manage'/);
});

test("taxonomy_create_taxonomy: calls authorize() with admin.taxonomy.manage (createTaxonomy's own self-enforced check)", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired("taxonomy_create_taxonomy", deps).handler(executionContext({ name: "Category", hierarchical: true }));

  assert.ok(authorizeCalls.length >= 1);
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "admin.taxonomy.manage");
});

for (const fixture of [
  { toolId: "taxonomy_create_taxonomy", input: { name: "Category", hierarchical: true }, permission: "admin.taxonomy.manage" },
  { toolId: "taxonomy_rename_term", input: { termId: "nonexistent", newName: "New Name" }, permission: "admin.taxonomy.manage" },
  // Tagging checks the content's own edit permission first, as the admin routes do.
  { toolId: "taxonomy_assign_terms", input: { contentType: "post", contentId: "nonexistent", termIds: [] }, permission: "content.write" },
  { toolId: "taxonomy_unassign_terms", input: { contentType: "post", contentId: "nonexistent", termIds: [] }, permission: "content.write" },
]) {
  test(`${fixture.toolId}: a denied principal is rejected`, async () => {
    const { deps } = fakeRouteDeps({ allow: false });
    await assert.rejects(() => wired(fixture.toolId, deps).handler(executionContext(fixture.input)), {
      message: `TAXONOMY_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for '${fixture.permission}' (insufficient_permission)`,
    });
  });
}

test("taxonomy_create_term: a denied principal is rejected", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () => wired("taxonomy_create_term", deps).handler(executionContext({ taxonomyId: "nonexistent", name: "Term" })),
    /is not authorized for 'admin\.taxonomy\.manage'/,
  );
});

test("taxonomy_unassign_terms: calls authorize() with admin.taxonomy.manage (unassignTerms' own self-enforced check), actually removes the row, and is idempotent on a second call", async () => {
  const { deps, entryTermRepo, authorizeCalls } = fakeRouteDeps();

  const taxonomy = (await wired("taxonomy_create_taxonomy", deps).handler(executionContext({ name: "Topic", hierarchical: false }))) as { taxonomy: { id: string } };
  const term = (await wired("taxonomy_create_term", deps).handler(executionContext({ taxonomyId: taxonomy.taxonomy.id, name: "Alpha" }))) as { term: { id: string } };
  const postId = await seedPost(deps, "Unassign target");
  await wired("taxonomy_assign_terms", deps).handler(executionContext({ contentType: "post", contentId: postId, termIds: [term.term.id] }));
  assert.equal(await entryTermRepo.countByTerm({ termId: term.term.id }), 1, "sanity: the term is actually assigned before unassigning");

  authorizeCalls.length = 0;
  const result = (await wired("taxonomy_unassign_terms", deps).handler(
    executionContext({ contentType: "post", contentId: postId, termIds: [term.term.id] }),
  )) as { contentType: string; contentId: string; unassignedTermIds: string[] };

  assert.deepEqual(
    authorizeCalls.map((call) => [call.principalId, call.permission]),
    [
      [PRINCIPAL_ID, "content.write"],
      [PRINCIPAL_ID, "admin.taxonomy.manage"],
    ],
  );
  assert.equal(result.contentId, postId);
  assert.deepEqual(result.unassignedTermIds, [term.term.id]);
  assert.equal(await entryTermRepo.countByTerm({ termId: term.term.id }), 0, "the assignment row must actually be gone");

  // Idempotent: unassigning an already-unassigned term is a no-op, not an error (mirrors
  // taxonomy_assign_terms' own idempotent-add discipline in the opposite direction).
  await wired("taxonomy_unassign_terms", deps).handler(executionContext({ contentType: "post", contentId: postId, termIds: [term.term.id] }));
  assert.equal(await entryTermRepo.countByTerm({ termId: term.term.id }), 0);
});

/** A live `recipe` collection holding one entry, plus a taxonomy with two terms made through the tools. */
async function seedTaggableEntry(deps: RegistryDepsWithoutLimiter, contentTypeRepo: InMemoryContentTypeRepo) {
  const entryRepo = (deps as unknown as { entryRepo: InMemoryEntryRepo }).entryRepo;
  await contentTypeRepo.save({ workspaceId: WORKSPACE_ID, key: "recipe", label: "Recipes", fields: [], status: "active", version: 1, tombstonedAt: null });
  await entryRepo.save({
    id: "entry-1",
    workspaceId: WORKSPACE_ID,
    type: "recipe",
    slug: "soup",
    status: "draft",
    title: "Soup",
    bodyJson: null,
    fieldsJson: {},
    publishedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  });
  const taxonomy = (await wired("taxonomy_create_taxonomy", deps).handler(executionContext({ name: "Tag", hierarchical: false }))) as { taxonomy: { id: string } };
  const termIds: string[] = [];
  for (const name of ["Quick", "Vegan"]) {
    const created = (await wired("taxonomy_create_term", deps).handler(executionContext({ taxonomyId: taxonomy.taxonomy.id, name }))) as { term: { id: string } };
    termIds.push(created.term.id);
  }
  return termIds;
}

/** How many pieces of content hold each term — each test below tags one piece of content only. */
async function termCounts(entryTermRepo: InMemoryEntryTermRepo, termIds: string[]): Promise<number[]> {
  return Promise.all(termIds.map((termId) => entryTermRepo.countByTerm({ termId })));
}

test("taxonomy_assign_terms / taxonomy_unassign_terms: a collection entry is tagged and untagged, checking admin.collections.manage", async () => {
  const { deps, entryTermRepo, contentTypeRepo, authorizeCalls } = fakeRouteDeps();
  const [quick, vegan] = await seedTaggableEntry(deps, contentTypeRepo);
  const target = { contentType: "recipe", contentId: "entry-1" };

  authorizeCalls.length = 0;
  assert.deepEqual(await wired("taxonomy_assign_terms", deps).handler(executionContext({ ...target, termIds: [quick, vegan] })), {
    ...target,
    assignedTermIds: [quick, vegan],
  });
  assert.deepEqual(authorizeCalls.map((call) => call.permission), ["admin.collections.manage", "admin.taxonomy.manage"]);
  assert.deepEqual(await termCounts(entryTermRepo, [quick!, vegan!]), [1, 1]);

  assert.deepEqual(await wired("taxonomy_unassign_terms", deps).handler(executionContext({ ...target, termIds: [quick] })), {
    ...target,
    unassignedTermIds: [quick],
    notAssignedTermIds: [],
  });
  assert.deepEqual(await termCounts(entryTermRepo, [quick!, vegan!]), [0, 1]);
});

test("taxonomy_assign_terms / taxonomy_unassign_terms: tagging an entry without admin.collections.manage is refused and changes nothing", async () => {
  const { deps, entryTermRepo, contentTypeRepo } = fakeRouteDeps({ deny: ["admin.collections.manage"] });
  const [quick] = await seedTaggableEntry(deps, contentTypeRepo);

  for (const toolId of ["taxonomy_assign_terms", "taxonomy_unassign_terms"]) {
    await assert.rejects(() => wired(toolId, deps).handler(executionContext({ contentType: "recipe", contentId: "entry-1", termIds: [quick] })), {
      message: `TAXONOMY_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for 'admin.collections.manage' (insufficient_permission)`,
    });
  }
  assert.deepEqual(await termCounts(entryTermRepo, [quick!]), [0]);
});

test("taxonomy_assign_terms: tagging a post without content.write is refused and changes nothing", async () => {
  const { deps, entryTermRepo, contentTypeRepo } = fakeRouteDeps({ deny: ["content.write"] });
  const [quick] = await seedTaggableEntry(deps, contentTypeRepo);
  const postId = await seedPost(deps);

  await assert.rejects(() => wired("taxonomy_assign_terms", deps).handler(executionContext({ contentType: "post", contentId: postId, termIds: [quick] })), {
    message: `TAXONOMY_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for 'content.write' (insufficient_permission)`,
  });
  assert.deepEqual(await termCounts(entryTermRepo, [quick!]), [0]);
});

test("taxonomy_assign_terms: an entry whose collection is tombstoned is refused", async () => {
  const { deps, entryTermRepo, contentTypeRepo } = fakeRouteDeps();
  const [quick] = await seedTaggableEntry(deps, contentTypeRepo);
  const collection = await contentTypeRepo.findByKey({ workspaceId: WORKSPACE_ID, key: "recipe" });
  await contentTypeRepo.save({ ...collection!, status: "tombstone", tombstonedAt: NOW });

  await assert.rejects(() => wired("taxonomy_assign_terms", deps).handler(executionContext({ contentType: "recipe", contentId: "entry-1", termIds: [quick] })), {
    name: "ToolInputError",
    message: "content type 'recipe' does not support taxonomy assignments. Use post, page, or a live collection key.",
  });
  assert.deepEqual(await termCounts(entryTermRepo, [quick!]), [0]);
});

test("taxonomy_plan_merge_term: gateway.plan() authorizes with admin.taxonomy.manage before computing anything", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired("taxonomy_plan_merge_term", deps).handler(executionContext({ fromTermId: "term-a", intoTermId: "term-b" }));

  assert.ok(authorizeCalls.some((call) => call.permission === "admin.taxonomy.manage"));
});

test("taxonomy_plan_merge_term: a denied principal is rejected", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () => wired("taxonomy_plan_merge_term", deps).handler(executionContext({ fromTermId: "term-a", intoTermId: "term-b" })),
    /is not authorized for 'admin\.taxonomy\.manage'/,
  );
});

// ---------------------------------------------------------------------------
// 5. taxonomy_plan_merge_term's self-merge guard (REQ-15a) — rejected before any computation
// ---------------------------------------------------------------------------

test("taxonomy_plan_merge_term rejects fromTermId === intoTermId before computing any overlap", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(
    () => wired("taxonomy_plan_merge_term", deps).handler(executionContext({ fromTermId: "same-term", intoTermId: "same-term" })),
    /cannot merge term 'same-term' into itself/,
  );
});

// ---------------------------------------------------------------------------
// 6. Multi-tool workflow — create taxonomy -> create 2 terms -> assign both to a post -> plan a
//    merge (proving the overlap disclosure reflects the REAL assignment) -> rename -> list
// ---------------------------------------------------------------------------

test("workflow: create a taxonomy, create two terms, assign both to a post, plan their merge, rename one, then list — state stays consistent throughout", async () => {
  const { deps } = fakeRouteDeps();

  // Step 1: create the taxonomy.
  const createdTaxonomy = (await wired("taxonomy_create_taxonomy", deps).handler(executionContext({ name: "Topic", hierarchical: false }))) as {
    taxonomy: { id: string; name: string; version: number };
  };
  const taxonomyId = createdTaxonomy.taxonomy.id;
  assert.equal(createdTaxonomy.taxonomy.name, "Topic");

  // Step 2: create two terms under it, using the id step 1 returned.
  const term1 = (await wired("taxonomy_create_term", deps).handler(executionContext({ taxonomyId, name: "Alpha" }))) as { term: { id: string; taxonomyId: string } };
  const term2 = (await wired("taxonomy_create_term", deps).handler(executionContext({ taxonomyId, name: "Beta" }))) as { term: { id: string; taxonomyId: string } };
  assert.equal(term1.term.taxonomyId, taxonomyId);
  assert.equal(term2.term.taxonomyId, taxonomyId);
  assert.notEqual(term1.term.id, term2.term.id);

  // Step 3: assign BOTH terms to the same real post — the exact overlap the merge-plan disclosure
  // must reflect.
  const postId = await seedPost(deps);
  const assigned = (await wired("taxonomy_assign_terms", deps).handler(
    executionContext({ contentType: "post", contentId: postId, termIds: [term1.term.id, term2.term.id] }),
  )) as { contentType: string; contentId: string; assignedTermIds: string[] };
  assert.equal(assigned.contentId, postId);
  assert.deepEqual(assigned.assignedTermIds.sort(), [term1.term.id, term2.term.id].sort());

  // Step 4: plan a merge of term1 into term2 — since the SAME post is assigned to both (step 3),
  // the plan must disclose exactly 1 overlapping content row, not 0 and not fabricated.
  const plan = (await wired("taxonomy_plan_merge_term", deps).handler(
    executionContext({ fromTermId: term1.term.id, intoTermId: term2.term.id }),
  )) as { planId: string; planHash: string; details: { overlapLossDisclosed: boolean; overlappingContentCount: number; fromTermId: string; intoTermId: string } };
  assert.equal(plan.details.fromTermId, term1.term.id);
  assert.equal(plan.details.intoTermId, term2.term.id);
  assert.equal(plan.details.overlappingContentCount, 1, "the post assigned to both terms in step 3 must be counted");
  assert.equal(plan.details.overlapLossDisclosed, true);
  assert.ok(plan.planId.length > 0);
  assert.ok(plan.planHash.length > 0);
  const planInput = { fromTermId: term1.term.id, intoTermId: term2.term.id };
  const repeated = await wired("taxonomy_plan_merge_term", deps).handler(executionContext(planInput)) as typeof plan;
  assert.equal(repeated.planHash, plan.planHash, "identical overlap produces the same confirmation hash");
  await wired("taxonomy_unassign_terms", deps).handler(executionContext({ contentType: "post", contentId: postId, termIds: [term2.term.id] }));
  const changed = await wired("taxonomy_plan_merge_term", deps).handler(executionContext(planInput)) as typeof plan;
  assert.equal(changed.details.overlappingContentCount, 0);
  assert.notEqual(changed.planHash, plan.planHash, "an overlap change invalidates the confirmed hash");

  // Step 5: rename term2 (the merge survivor) — proves an ordinary write still works mid-workflow,
  // chained off the SAME term id the earlier steps minted, not a fresh lookup.
  const renamed = (await wired("taxonomy_rename_term", deps).handler(executionContext({ termId: term2.term.id, newName: "Beta Renamed" }))) as {
    term: { id: string; name: string; version: number };
  };
  assert.equal(renamed.term.id, term2.term.id);
  assert.equal(renamed.term.name, "Beta Renamed");
  assert.equal(renamed.term.version, 2, "rename must have advanced the term's version from its creation version 1");

  // Step 6: list — the final cross-check that every prior step's state is visible together and
  // consistent (same taxonomy, same 2 terms, term2's name reflects step 5's rename).
  const listed = (await wired("content_read.taxonomy", deps).handler(executionContext(undefined))) as {
    items: Array<{ taxonomy: { id: string; name: string }; terms: Array<{ id: string; name: string }> }>;
  };
  const row = listed.items.find((item) => item.taxonomy.id === taxonomyId);
  assert.ok(row, "the taxonomy created in step 1 must appear in the list");
  const names = row.terms.map((t) => t.name).sort();
  assert.deepEqual(names, ["Alpha", "Beta Renamed"], "the list must reflect BOTH the original term1 name and term2's step-5 rename");
});

// ---------------------------------------------------------------------------
// 7. taxonomy_execute_merge_term — the human confirms in chat, then the merge runs (2026-09-24)
// ---------------------------------------------------------------------------

const MERGE_TOOL = "taxonomy_execute_merge_term";

/** Two terms, a post tagged with the first — the state a merge acts on. */
async function seedMergeableTerms(deps: RegistryDepsWithoutLimiter): Promise<{ taxonomyId: string; fromTermId: string; intoTermId: string; postId: string }> {
  const created = (await wired("taxonomy_create_taxonomy", deps).handler(executionContext({ name: "Topic", hierarchical: false }))) as { taxonomy: { id: string } };
  const taxonomyId = created.taxonomy.id;
  const from = (await wired("taxonomy_create_term", deps).handler(executionContext({ taxonomyId, name: "Alpha" }))) as { term: { id: string } };
  const into = (await wired("taxonomy_create_term", deps).handler(executionContext({ taxonomyId, name: "Beta" }))) as { term: { id: string } };
  const postId = await seedPost(deps);
  await wired("taxonomy_assign_terms", deps).handler(executionContext({ contentType: "post", contentId: postId, termIds: [from.term.id] }));
  return { taxonomyId, fromTermId: from.term.id, intoTermId: into.term.id, postId };
}

/**
 * Starts the merge against one exchange store, waits for its dialog, and hands back the answer seam.
 * `answer(principalId, decision)` posts a click the way `mcp-ui-tool-calls-route.ts` does.
 */
async function startMerge(deps: RegistryDepsWithoutLimiter, input: Record<string, unknown>) {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const tool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: { surfaceExchanges }, options: { contributions } }).find((r) => r.descriptor.id === MERGE_TOOL);
  assert.ok(tool, `expected '${MERGE_TOOL}' to be wired`);
  const emitted: unknown[] = [];
  const pending = tool.handler(executionContext(input), { emitSurface: async (s) => void emitted.push(s) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(emitted.length, 1, "exactly one confirm dialog is shown");
  const html = (emitted[0] as { payload: { resource: UIResource } }).payload.resource.resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the dialog carries its exchange id");
  const answer = (principalId: string, decision: "confirm" | "cancel"): DeliverResult =>
    surfaceExchanges.deliver({ exchangeId: match[1]!, principalId, params: { decision } }, { toolId: MERGE_TOOL });
  return { pending, html, answer };
}

test(`${MERGE_TOOL}: the human confirms in the dialog, then the merge runs — assignments move and the source term is deprecated`, async () => {
  const { deps, entryTermRepo, termRepo } = fakeRouteDeps();
  const { taxonomyId, fromTermId, intoTermId } = await seedMergeableTerms(deps);

  const { pending, html, answer } = await startMerge(deps, { fromTermId, intoTermId });
  assert.match(html, /Merge Alpha into Beta\?/);
  assert.match(html, /Everything tagged Alpha is re-tagged Beta, and Alpha is retired\. This can(&#39;|&#x27;|'|\\u0027)t be undone\./);
  assert.deepEqual(answer(PRINCIPAL_ID, "confirm"), { ok: true });

  const result = (await pending) as { merged: boolean };
  assert.equal(result.merged, true);
  assert.equal(await entryTermRepo.countByTerm({ termId: fromTermId }), 0);
  assert.equal(await entryTermRepo.countByTerm({ termId: intoTermId }), 1);
  const fromTerm = (await termRepo.listByTaxonomy({ taxonomyId })).find((term) => term.id === fromTermId);
  assert.equal(fromTerm?.status, "deprecated");
});

test(`${MERGE_TOOL}: the human cancels — notConfirmedResult comes back and nothing is merged`, async () => {
  const { deps, entryTermRepo, termRepo } = fakeRouteDeps();
  const { taxonomyId, fromTermId, intoTermId } = await seedMergeableTerms(deps);
  const beforeTerms = structuredClone(await termRepo.listByTaxonomy({ taxonomyId }));
  // This adapter has no assignment read port; snapshot its complete backing state.
  const beforeAssignments = JSON.stringify(entryTermRepo);

  const { pending, answer } = await startMerge(deps, { fromTermId, intoTermId });
  answer(PRINCIPAL_ID, "cancel");

  assert.deepEqual(await pending, { merged: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.equal(await entryTermRepo.countByTerm({ termId: fromTermId }), 1);
  assert.deepEqual(await termRepo.listByTaxonomy({ taxonomyId }), beforeTerms);
  assert.equal(JSON.stringify(entryTermRepo), beforeAssignments);
});

test(`${MERGE_TOOL}: overlapping assignments merge into exactly one survivor assignment`, async () => {
  const { deps, entryTermRepo } = fakeRouteDeps();
  const { fromTermId, intoTermId, postId } = await seedMergeableTerms(deps);
  await wired("taxonomy_assign_terms", deps).handler(executionContext({ contentType: "post", contentId: postId, termIds: [intoTermId] }));
  const { pending, answer } = await startMerge(deps, { fromTermId, intoTermId });
  assert.deepEqual(answer(PRINCIPAL_ID, "confirm"), { ok: true });
  assert.equal((await pending as { merged: boolean }).merged, true);
  assert.equal(await entryTermRepo.countByTerm({ termId: fromTermId }), 0);
  assert.equal(await entryTermRepo.countByTerm({ termId: intoTermId }), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(entryTermRepo)), { rows: [{ contentType: "post", contentId: postId, termId: intoTermId, addedAt: NOW }] });
});

test(`${MERGE_TOOL}: nothing in the model's input can stand in for the click — a confirm/token key is refused before any dialog`, async () => {
  const { deps } = fakeRouteDeps();
  const { fromTermId, intoTermId } = await seedMergeableTerms(deps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const tool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: { surfaceExchanges }, options: { contributions } }).find((r) => r.descriptor.id === MERGE_TOOL);
  assert.ok(tool);

  for (const key of ["confirm", "confirmationToken"]) {
    await assert.rejects(
      () => tool.handler(executionContext({ fromTermId, intoTermId, [key]: key === "confirm" ? true : "tok" }), { emitSurface: async () => undefined }),
      { message: `'${key}' is not an input of this tool. Only a click in the confirm dialog confirms it — nothing in the tool input can.` },
    );
  }
  assert.equal(surfaceExchanges.size(), 0, "no dialog was opened");

  // And with no dialog channel at all (a headless run), the merge is refused outright.
  await assert.rejects(() => tool.handler(executionContext({ fromTermId, intoTermId })), {
    message:
      "TAXONOMY_NO_CONFIRMATION_CHANNEL: taxonomy_execute_merge_term: this execution context has no interactive " +
      "confirmation channel (no emitSurface), so a human cannot approve this action here. Nothing was changed.",
  });
});

test(`${MERGE_TOOL}: a click from anyone but the delegating human is refused and leaves the dialog waiting`, async () => {
  const { deps, entryTermRepo } = fakeRouteDeps();
  const { fromTermId, intoTermId } = await seedMergeableTerms(deps);

  const { pending, answer } = await startMerge(deps, { fromTermId, intoTermId });
  assert.deepEqual(answer("someone-else", "confirm"), { ok: false, reason: "binding-mismatch" });
  assert.equal(await entryTermRepo.countByTerm({ termId: fromTermId }), 1, "the other principal's confirm did not merge");

  answer(PRINCIPAL_ID, "cancel");
  assert.deepEqual(await pending, { merged: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.equal(await entryTermRepo.countByTerm({ termId: fromTermId }), 1);
});

test("taxonomy_unassign_terms returns only removed ids, reporting existing but unassigned terms separately", async () => {
  const { deps, entryTermRepo, contentTypeRepo } = fakeRouteDeps();
  const [quick, vegan] = await seedTaggableEntry(deps, contentTypeRepo);
  const target = { contentType: "recipe", contentId: "entry-1" };
  await wired("taxonomy_assign_terms", deps).handler(executionContext({ ...target, termIds: [quick] }));
  assert.deepEqual(await wired("taxonomy_unassign_terms", deps).handler(executionContext({ ...target, termIds: [quick, vegan] })), {
    ...target, unassignedTermIds: [quick], notAssignedTermIds: [vegan],
  });
  assert.deepEqual(await termCounts(entryTermRepo, [quick!, vegan!]), [0, 0]);
  assert.deepEqual(await wired("taxonomy_unassign_terms", deps).handler(executionContext({ ...target, termIds: [quick, vegan] })), {
    ...target, unassignedTermIds: [], notAssignedTermIds: [quick, vegan],
  });
});

test("the assistant can move a category, rejects loops and can clear its parent", async () => {
  const { deps } = fakeRouteDeps();
  const call = (id: string, input: Record<string, unknown>) => wired(id, deps).handler(executionContext(input));
  const { taxonomy } = await call("taxonomy_create_taxonomy", { name: "Topics", hierarchical: true }) as { taxonomy: { id: string } };
  const create = async (name: string) => (await call("taxonomy_create_term", { taxonomyId: taxonomy.id, name }) as { term: { id: string } }).term.id;
  const [a, b, c] = [await create("A"), await create("B"), await create("C")];
  const move = async (termId: string, parentId: string | null) =>
    (await call("taxonomy_rename_term", { termId, parentId }) as { term: { parentId: string | null } }).term.parentId;
  assert.equal(await move(b, a), a);
  assert.equal(await move(c, b), b);
  await assert.rejects(move(a, c), /loop/i);
  await assert.rejects(move(b, b), /loop/i);
  assert.equal(await move(b, null), null);
  assert.equal(await move(a, c), c);
});
