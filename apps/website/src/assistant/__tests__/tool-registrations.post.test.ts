import { openPostSearchScratch } from "#src/features/post/search-scratch-host";
import { createContributionRegistry, batchDescriptorFor } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import { DOC_NODE_HANDLERS } from "@jini-ai/cms/public-http/http/site/render/doc/doc-nodes";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { InMemoryPostRepo } from "../../features/post/index.js";
import { InMemoryPostSearchIndex } from "@jini-ai/cms/posts/search-index.memory";
import { type AgentToolDefinition as PostAgentToolDefinition } from "@jini-ai/core";
import { createRetiredReadToolIdRewriter, RETIRED_READ_TOOL_TO_CARD } from "../content-read-tool.js";
import { postAgentToolCatalog } from "#src/features/post/post-catalog-host";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { resolveBatchableTools } from "../batch-tool-inputs.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributePostTools } from "../../features/post/tool-registrations.js";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributePostTools() });

/**
 * @file The Posts + Pages tool-wiring test file — mirrors `tool-registrations.entries.test.ts`'s/
 * `tool-registrations.plugins.test.ts`'s own shape: catalog completeness, published contract
 * parity, the risk cross-check, the ADR-021 §2 authorization half (3 inline-gated reads + 2
 * executeCommand-gated writes, the same split `tool-registrations.plugins.test.ts` covers for a
 * domain with no self-enforcing write-service layer of its own), field-validation shape rejection,
 * and a multi-tool workflow test chaining create -> update(bodyJson) -> publish -> list, for both a
 * post and a page. Section 7 covers `content_post_search`, the one read with no admin route to
 * mirror.
 *
 * Real in-memory adapters throughout (`InMemoryPostRepo`, `InMemoryPostSearchIndex`,
 * `InMemoryChangeSetRepo`, `InMemoryOutbox`, `InMemoryEventBus`), no mocking of the chokepoint
 * itself, per Constitution Article V (Integration-First Testing) — mirrors
 * `tool-registrations.entries.test.ts`'s identical discipline.
 */

const WORKSPACE_ID = "ws-post-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-30T00:00:00.000Z";

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const postRepo = new InMemoryPostRepo({});
  const changeSets = new InMemoryChangeSetRepo();
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const authorizeCalls: Array<Record<string, unknown>> = [];

  let counter = 0;
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    changeSets,
    outbox,
    bus,
    postRepo,
    // The REAL search adapter, not a stub: `InMemoryPostSearchIndex` runs the same FTS5/BM25 query
    // the durable one does (see its own header), so `content_post_search`'s wiring is certified
    // against real ranking rather than against a hand-fed result list.
    postSearch: new InMemoryPostSearchIndex({ repo: postRepo, openScratch: openPostSearchScratch }),
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, postRepo, changeSets, outbox, bus, authorizeCalls };
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function catalogEntry(toolId: string): PostAgentToolDefinition {
  const entry = postAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

function postRegistrations(deps: RegistryDepsWithoutLimiter, surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })): Map<string, ToolRegistration> {
  // `content_read.content_post` (2026-09-08) is the collapsed replacement for content_post_get/
  // content_post_list — see assistant/content-read-tool.ts. Captured here alongside every other
  // "content_post_"-prefixed id so `wired(...)` keeps working for callers that ask for either the
  // old ids (still true for create/delete/search/update, never collapsed) or the new merged one.
  return new Map(
    buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: { surfaceExchanges }, options: { contributions } })
      .filter((r) => r.descriptor.id.startsWith("content_post_") || r.descriptor.id === "content_read.content_post")
      .map((r) => [r.descriptor.id, r]),
  );
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = postRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/** Publishing on this site is reversible (owner rule 2026-10-08, after a site import asked once
 * per page), so a status change runs directly even when a confirmation channel is available. */
async function publishCall(deps: RegistryDepsWithoutLimiter, toolId: string, input: Record<string, unknown>) {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registration = postRegistrations(deps, surfaceExchanges).get(toolId);
  assert.ok(registration, `expected '${toolId}' to be wired`);
  let emitted = 0;
  const result = await registration.handler(executionContext(input), { emitSurface: async () => { emitted += 1; } });
  assert.equal(emitted, 0, "publishing on this site must not ask");
  assert.equal(surfaceExchanges.size(), 0);
  return result;
}

const EMPTY_DOC = { type: "doc", content: [] };

const RICH_DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Hello World" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "This is " },
        { type: "text", text: "bold", marks: [{ type: "bold" }] },
        { type: "text", text: " and a " },
        { type: "text", text: "link", marks: [{ type: "link", attrs: { href: "https://example.com" } }] },
        { type: "text", text: "." },
      ],
    },
    {
      type: "bulletList",
      content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item one" }] }] }],
    },
  ],
};

// ---------------------------------------------------------------------------
// 1. Catalog completeness
// ---------------------------------------------------------------------------

test("exactly the 6 Posts/Pages operations are wired — the entire catalog", () => {
  const { deps } = fakeRouteDeps();
  // content_post_get/content_post_list (2026-09-08) collapse into content_read.content_post — see
  // assistant/content-read-tool.ts. The 6-entry STATIC catalog (postAgentToolCatalog) is unchanged;
  // only the WIRED aggregate id set differs, by exactly that swap.
  assert.deepEqual(
    [...postRegistrations(deps).keys()].sort(),
    [
      "content_post_create",
      "content_post_delete",
      "content_post_search",
      "content_post_update",
      "content_read.content_post",
    ],
  );
  assert.equal(postAgentToolCatalog.length, 6, "sanity: no catalog entry is silently excluded");
});

/**
 * This test previously read "no delete/purge/publish/unpublish tool exists" and asserted that no
 * wired id matched `/delete|purge|publish|unpublish/`. The delete half of that claim was retired
 * on purpose: `post.ts` now exports `deletePost`, `PostRepoPort` carries `softDelete`, and
 * `server/routes/admin/posts/delete.ts`/`.../pages/delete.ts` are the human routes
 * `content_post_delete` mirrors — so a delete tool no longer names an operation the domain cannot
 * perform, which was the rule the old assertion enforced.
 *
 * The publish/unpublish half is UNCHANGED and still enforced below, because that reason still
 * holds: `post.ts` has exactly one write path for status changes (`updatePost`'s `status` field),
 * so a `content_post_publish` tool would still be inventing a function the domain does not have.
 */
test("no purge/publish/unpublish tool exists — post.ts still has no hard-delete and no separate lifecycle function", () => {
  const { deps } = fakeRouteDeps();
  for (const id of postRegistrations(deps).keys()) {
    assert.equal(/purge|publish|unpublish/i.test(id), false, `'${id}' must not imply an operation post.ts cannot perform`);
  }
});

// Owner commit 6eac86229 (2026-10-01, "confirm destructive and protected actions only") rewrote the
// content_post_delete description on purpose: a reversible Trash move no longer raises a
// confirmation dialog, so the old HUMAN-GATED / "THIS SAME CALL performs the deletion" wording is
// gone. The two tests below pin the current wording's two promises instead.
test("the delete tool is a SOFT delete and says so — its description must not promise permanence", () => {
  const entry = catalogEntry("content_post_delete");
  // Jini 0.7.4x sections this description; the soft-delete and separate-permanent-delete promises stay.
  assert.ok(entry.description.startsWith("Move one post or page to the Trash.\n"), entry.description);
  assert.ok(entry.description.includes("\nUse when: You want to remove an entry from the site while keeping it recoverable.\n"), entry.description);
  assert.ok(
    entry.description.includes("\nSide effects: The entry can be restored through trash_restore_item or its recorded change set. Permanent deletion is a separate tool.\n"),
    entry.description,
  );
  assert.doesNotMatch(entry.description, /HUMAN-GATED|permanently (deletes|removes)|cannot be (undone|restored)/i);
});

test("the post delete description promises an immediate Trash move and its outcome", () => {
  const entry = catalogEntry("content_post_delete");
  assert.ok(entry.description.includes("\nArguments: Moves one post or page to Trash with {id}. Omit kind to use the stored kind.\n"), entry.description);
  assert.ok(entry.description.includes("\nReturns: Read deleted, cancelled, and post for the outcome and affected entry.\n"), entry.description);
  assert.doesNotMatch(entry.description, /waits for human approval|second call|second step|dialog/i);
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

const pointRetiredReadsAtCards = createRetiredReadToolIdRewriter({ retiredIds: new Set(RETIRED_READ_TOOL_TO_CARD.keys()) });

test("every wired Posts/Pages registration publishes its catalog contract except retired read-tool references", () => {
  const { deps } = fakeRouteDeps();
  // `content_read.content_post` (2026-09-08) is excluded from this loop: its catalog entry lives in
  // assistant/content-read-tool.ts, not postAgentToolCatalog, so `catalogEntry(id)` (a lookup against
  // POST's OWN static catalog) has nothing to cross-check it against here. That is not a coverage
  // gap — content-read-tool.ts's own `deriveContentReadRegistrations` already runs the IDENTICAL
  // `buildDomainRegistrations` cross-check against ITS OWN locally-built catalog at construction
  // time, and this test suite would have failed to build `postRegistrations(deps)` at all had that
  // thrown (see the shared-shell tests above, which construct it too).
  for (const [id, registration] of postRegistrations(deps)) {
    if (id === "content_read.content_post") continue;
    // The host deliberately rewrites retired read IDs in description and schema prose (2026-10-05);
    // apply that same production rewrite to the catalog entry, then compare the entire contract.
    const entry = catalogEntry(id);
    const { descriptor: pointed } = pointRetiredReadsAtCards({ ...registration, descriptor: { ...registration.descriptor, description: entry.description, inputSchema: entry.inputSchema as typeof registration.descriptor.inputSchema } });
    const rewritten = { ...entry, description: pointed.description ?? "", inputSchema: pointed.inputSchema } as PostAgentToolDefinition;
    // A batchable tool publishes that contract plus `items`, via the real `batchDescriptorFor`.
    const [batchable] = resolveBatchableTools({ registrations: [{ ...registration, descriptor: { ...registration.descriptor, inputSchema: rewritten.inputSchema } }] });
    const expected = batchable ? batchDescriptorFor({ descriptor: { id, description: rewritten.description, inputSchema: rewritten.inputSchema }, tool: batchable }) : rewritten;
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    assert.deepEqual(registration.descriptor.inputSchema, expected.inputSchema, `${id}'s published schema must be its catalog entry's with current read-tool references`);
    assert.equal(registration.descriptor.description, expected.description);
  }
});

test("requiresConfirmation is unset on every wired Posts/Pages tool", () => {
  const { deps } = fakeRouteDeps();
  for (const [, registration] of postRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined);
  }
});

/**
 * Derive the published node vocabulary from DOC_NODE_HANDLERS, so adding a renderer node without
 * publishing it fails instead of leaving a hand-copied expectation silently stale.
 * `title` is `renderDocNode`'s one deliberate omission (it always renders empty in the generic
 * walk, so naming it would teach the model a no-op); that exclusion is restated here rather than
 * imported because this suite asserts the CATALOG's published copy, which is a different object
 * from the one `agent-tools.tiptap-node-vocabulary.test.ts`'s own richer drift guard walks. The two
 * are deliberately independent: this one proves the schema the catalog actually ships is not a
 * stale second copy.
 */
test("content_post_create's and content_post_update's published bodyJson schema names every renderDocNode node type", () => {
  const schema = catalogEntry("content_post_update").inputSchema as { properties: { bodyJson: { $defs: { blockNode: { oneOf: Array<{ properties: { type: { const: string } } }> } } } } };
  const published = new Set(schema.properties.bodyJson.$defs.blockNode.oneOf.map((entry) => entry.properties.type.const));

  // Block-level only: `DOC_NODE_HANDLERS` also carries the doc root, inline nodes and container
  // children, none of which appear in `blockNode.oneOf`.
  const notBlockLevel = new Set([
    "doc", "text", "title", "listItem", "taskItem", "tableRow", "tableCell", "tableHeader", "hardBreak", "mention",
  ]);
  // Block-level nodes the renderer keeps but the schema deliberately stops advertising. `image`
  // (2026-09-11, owner decision): `renderDocImage` stays live so undo/import can still render an old
  // body, but new authoring goes through `media`. Same opt-out, same reason, as
  // `features/post/__tests__/agent-tools.tiptap-node-vocabulary.test.ts`'s NAMED_NODE_TYPE_OPT_OUTS.
  const retiredFromAuthoring = new Set(["image"]);
  const handlerKeys = Object.keys(DOC_NODE_HANDLERS);
  const expected = handlerKeys.filter((type) => !notBlockLevel.has(type) && !retiredFromAuthoring.has(type));

  const missing = expected.filter((type) => !published.has(type));
  assert.deepEqual(
    missing,
    [],
    `renderDocNode handles ${missing.join(", ")} but content_post_update's published bodyJson schema names no such block type. `
      + "Add it to TIPTAP_DOC_SCHEMA's blockNode.oneOf in apps/website/src/features/post/agent-tools.ts, "
      + "or add it to this test's notBlockLevel set if it is genuinely not a block-level node.",
  );

  // Both directions, so the opt-out list cannot go stale silently.
  for (const retired of retiredFromAuthoring) {
    assert.ok(handlerKeys.includes(retired), `'${retired}' is no longer a DOC_NODE_HANDLERS key — remove it from retiredFromAuthoring.`);
    assert.equal(published.has(retired), false, `'${retired}' is published again — remove it from retiredFromAuthoring.`);
  }
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the independent risk classification agrees with the catalog for all 6 wired Posts/Pages tools", () => {
  const { deps } = fakeRouteDeps();
  // `content_read.content_post` excluded — see the identical exclusion note above. Its own risk
  // classification was already cross-checked, against ITS OWN catalog, inside
  // `deriveContentReadRegistrations` at construction time (the same `assertToolIsWirable` gate
  // `assertRiskMetadataIsWirable` wraps here); `assertRiskMetadataIsWirable`'s own global risk map is
  // built from `DOMAIN_SLICES`/`listToolContributors()` and never learns content_read's ids.
  for (const id of postRegistrations(deps).keys()) {
    if (id === "content_read.content_post") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a catalog entry cannot downgrade its own risk — declaring content_post_create sideEffects:'none' fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "content_post_create", catalogEntry: { ...catalogEntry("content_post_create"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("content_post_delete is classified as genuinely destructive, distinctly from an edit", () => {
  assert.equal(catalogEntry("content_post_delete").sideEffects, "deletes-durable-state");
  assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: "content_post_delete", catalogEntry: catalogEntry("content_post_delete") }, { contributions: contributions }));
});

test("content_post_delete cannot soften itself to a mere mutation — the independent check refuses it", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "content_post_delete", catalogEntry: { ...catalogEntry("content_post_delete"), sideEffects: "mutates-durable-state" } }, { contributions: contributions }),
    /declares sideEffects 'mutates-durable-state' but this layer derives 'deletes-durable-state'/,
    "folding a delete into the same bucket as an edit is exactly what the separate union member exists to catch",
  );
});

test("content_post_delete cannot downgrade itself to 'none' either", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "content_post_delete", catalogEntry: { ...catalogEntry("content_post_delete"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'deletes-durable-state'/,
  );
});

test("no OTHER Posts/Pages tool may claim the destructive classification", () => {
  const { deps } = fakeRouteDeps();
  for (const id of postRegistrations(deps).keys()) {
    if (id === "content_post_delete" || id === "content_read.content_post") continue;
    assert.notEqual(catalogEntry(id).sideEffects, "deletes-durable-state", `${id} is not a delete`);
  }
});

test("content_post_delete does NOT use requiresConfirmation — its gate is a real MCP-UI resource, not the unwired boolean", () => {
  const { deps } = fakeRouteDeps();
  const registration = postRegistrations(deps).get("content_post_delete");
  assert.ok(registration);
  assert.equal(
    registration.descriptor.requiresConfirmation,
    undefined,
    "setting it would park the execution forever with no ExecutionDelegate wired (see ACTOR_CLASS_RULES_REQUIRING_CONFIRMATION_TRANSPORT)",
  );
  assert.equal(
    catalogEntry("content_post_delete").actorClassRule,
    undefined,
    "declaring confirmer-must-equal-own-delegatedBy would correctly fail the build for a transport this tool does not use",
  );
});

test("the ToolPolicy layer is a pass-through 'allow' for every wired Posts/Pages registration", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of postRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 4. Authorization (ADR-021 §2) — 2 inline-gated reads (content.read) + 2 executeCommand-gated
//    writes (content.write), mirroring tool-registrations.plugins.test.ts's identical split for a
//    domain with no self-enforcing write-service layer.
// ---------------------------------------------------------------------------

test("content_post_list: calls authorize() with content.read, inline (listAdminPosts has no authorize of its own)", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired("content_read.content_post", deps).handler(executionContext({ kind: "post" }));

  assert.equal(authorizeCalls.length, 1);
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "content.read");
});

test("content_post_list: a denied principal is rejected", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(() => wired("content_read.content_post", deps).handler(executionContext({ kind: "post" })), /is not authorized for 'content\.read'/);
});

test("content_post_get: calls authorize() with content.read, inline", async () => {
  const { deps, postRepo, authorizeCalls } = fakeRouteDeps();
  await postRepo.save(buildPostRecord({ id: "p1", workspaceId: WORKSPACE_ID, title: "T", slug: "t", bodyJson: EMPTY_DOC, status: "draft", kind: "post", updatedAt: NOW, version: 1 }));
  authorizeCalls.length = 0;

  await wired("content_read.content_post", deps).handler(executionContext({ id: "p1", kind: "post" }));

  assert.equal(authorizeCalls.length, 1);
  assert.equal(authorizeCalls[0].permission, "content.read");
});

test("content_post_get: a denied principal is rejected", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(() => wired("content_read.content_post", deps).handler(executionContext({ id: "nonexistent", kind: "post" })), /is not authorized for 'content\.read'/);
});

test("content_post_create: calls authorize() with content.write via executeCommand", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired("content_post_create", deps).handler(executionContext({ kind: "post", title: "My Post" }));

  assert.ok(authorizeCalls.length >= 1);
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "content.write");
});

test("content_post_create: a denied principal is rejected and nothing is written", async () => {
  const { deps, postRepo } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () => wired("content_post_create", deps).handler(executionContext({ kind: "post", title: "My Post" })),
    /is not authorized for 'content\.write'/,
  );
  assert.equal((await postRepo.list({ workspaceId: WORKSPACE_ID })).length, 0);
});

test("content_post_update: a denied principal is rejected and nothing is written", async () => {
  const { deps, postRepo } = fakeRouteDeps({ allow: false });
  await postRepo.save(buildPostRecord({ id: "p1", workspaceId: WORKSPACE_ID, title: "T", slug: "t", bodyJson: EMPTY_DOC, status: "draft", kind: "post", updatedAt: NOW, version: 1 }));

  await assert.rejects(
    () => wired("content_post_update", deps).handler(executionContext({ id: "p1", kind: "post", expectedVersion: 1, title: "T2", slug: "t", bodyJson: EMPTY_DOC })),
    /is not authorized for 'content\.write'/,
  );

  const untouched = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "p1" });
  assert.equal(untouched?.title, "T", "the denied call must not have changed the existing row");
  assert.equal(untouched?.version, 1);
});

// ---------------------------------------------------------------------------
// 5. Field-validation shape rejection
// ---------------------------------------------------------------------------

test("content_post_create rejects a malformed slug, with the schema attached for retry", async () => {
  const { deps } = fakeRouteDeps();

  const error = await wired("content_post_create", deps)
    .handler(executionContext({ kind: "post", title: "Bad Slug", slug: "Not Valid!" }))
    .then(
      () => null,
      (e: unknown) => e as Error,
    );

  assert.ok(error, "a malformed slug must reject");
  assert.match(error.message, /slug must use lowercase letters, numbers, and dashes/);
  assert.match(error.message, /will not resolve on retry without an input change/);
  assert.match(error.message, /"required":\["title"\]/, "the published schema must travel with the failure");
});

test("content_post_update rejects a non-JSON-object bodyJson", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await postRepo.save(buildPostRecord({ id: "p1", workspaceId: WORKSPACE_ID, title: "T", slug: "t", bodyJson: EMPTY_DOC, status: "draft", kind: "post", updatedAt: NOW, version: 1 }));

  await assert.rejects(
    () => wired("content_post_update", deps).handler(executionContext({ id: "p1", kind: "post", title: "T", slug: "t", expectedVersion: 1, bodyJson: "not an object" })),
    /\(object\) is required/,
  );
});

test("content_post_get: kind:'page' rejects a row whose actual kind is 'post' (the guarded, pages/get-by-id.ts-mirroring branch)", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await postRepo.save(buildPostRecord({ id: "p1", workspaceId: WORKSPACE_ID, title: "T", slug: "t", bodyJson: EMPTY_DOC, status: "draft", kind: "post", updatedAt: NOW, version: 1 }));

  await assert.rejects(() => wired("content_read.content_post", deps).handler(executionContext({ id: "p1", kind: "page" })), /page 'p1' was not found/);
});

test("content_post_get: kind:'post' still returns a row whose actual kind is 'page' (the disclosed, posts/get-by-id.ts-mirroring legacy laxity)", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await postRepo.save(buildPostRecord({ id: "pg1", workspaceId: WORKSPACE_ID, title: "T", slug: "t", bodyJson: EMPTY_DOC, status: "draft", kind: "page", updatedAt: NOW, version: 1 }));

  const out = (await wired("content_read.content_post", deps).handler(executionContext({ id: "pg1", kind: "post" }))) as { post: { id: string; kind: string } };
  assert.equal(out.post.id, "pg1");
  assert.equal(out.post.kind, "page", "the legacy lookup does not filter by the requested kind");
});

// ---------------------------------------------------------------------------
// 6. Multi-tool workflow — create -> update(bodyJson) -> publish -> list, id/version threaded
//    throughout, for both a post and a page.
// ---------------------------------------------------------------------------

test("workflow (post): create a post, give it a real TipTap body, publish it, then confirm it appears in the published list", async () => {
  const { deps } = fakeRouteDeps();

  // Step 1: create.
  const created = (await wired("content_post_create", deps).handler(executionContext({ kind: "post", title: "My Article" }))) as {
    post: { id: string; kind: string; status: string; version: number; bodyJson: unknown };
  };
  assert.equal(created.post.kind, "post");
  assert.equal(created.post.status, "draft");
  assert.equal(created.post.version, 1);
  assert.deepEqual(created.post.bodyJson, EMPTY_DOC, "an omitted bodyJson must default to the empty TipTap doc");
  const postId = created.post.id;

  // Step 2: update its bodyJson with real TipTap content, using the id step 1 returned.
  const updated = (await wired("content_post_update", deps).handler(
    executionContext({ id: postId, kind: "post", title: "My Article", slug: "my-article", bodyJson: RICH_DOC, expectedVersion: created.post.version }),
  )) as { post: { id: string; bodyJson: unknown; version: number; status: string } };
  assert.equal(updated.post.id, postId, "the update must operate on the SAME post created in step 1");
  assert.deepEqual(updated.post.bodyJson, RICH_DOC);
  assert.equal(updated.post.version, 2, "version must have advanced from step 1's version 1");
  assert.equal(updated.post.status, "draft", "this update must not itself have published the post");

  // Step 3: publish — a content_post_update call with status:'published', chained off step 2's own
  // returned version/slug/bodyJson (post.ts has no separate publish function to call instead).
  const published = (await publishCall(deps, "content_post_update",
    { id: postId, kind: "post", title: "My Article", slug: "my-article", bodyJson: RICH_DOC, status: "published", expectedVersion: updated.post.version },
  )) as { post: { id: string; status: string; version: number } };
  assert.equal(published.post.id, postId);
  assert.equal(published.post.status, "published");
  assert.equal(published.post.version, 3);

  // Step 4: list — the published post must appear in a FRESH read, proving state actually
  // persisted rather than the tool merely reporting success.
  // includeBody:true — the listing is compact (excerpt, no bodyJson) by default since 2026-09-28.
  const listed = (await wired("content_read.content_post", deps).handler(executionContext({ kind: "post", includeBody: true }))) as {
    posts: Array<{ id: string; status: string; version: number; bodyJson: unknown }>;
  };
  const row = listed.posts.find((p) => p.id === postId);
  assert.ok(row, "the post must appear in the post list");
  assert.equal(row.status, "published");
  assert.equal(row.version, 3);
  assert.deepEqual(row.bodyJson, RICH_DOC, "the rich TipTap body from step 2 must still be intact after publishing");
});

test("workflow (page): create a page, give it a real TipTap body, publish it, then confirm it appears in the published list — and is invisible to the post list", async () => {
  const { deps } = fakeRouteDeps();

  // Step 1: create, kind:'page'.
  const created = (await wired("content_post_create", deps).handler(executionContext({ kind: "page", title: "About Us" }))) as {
    post: { id: string; kind: string; status: string; version: number };
  };
  assert.equal(created.post.kind, "page");
  assert.equal(created.post.status, "draft");
  const pageId = created.post.id;

  // Step 2: update its bodyJson.
  const updated = (await wired("content_post_update", deps).handler(
    executionContext({ id: pageId, kind: "page", title: "About Us", slug: "about-us", bodyJson: RICH_DOC, expectedVersion: created.post.version }),
  )) as { post: { id: string; bodyJson: unknown; version: number } };
  assert.equal(updated.post.id, pageId);
  assert.deepEqual(updated.post.bodyJson, RICH_DOC);

  // Step 3: publish.
  const published = (await publishCall(deps, "content_post_update",
    { id: pageId, kind: "page", title: "About Us", slug: "about-us", bodyJson: RICH_DOC, status: "published", expectedVersion: updated.post.version },
  )) as { post: { id: string; status: string; version: number } };
  assert.equal(published.post.status, "published");
  assert.equal(published.post.version, 3);

  // Step 4a: list(kind:'page') — the published page must appear.
  const pages = (await wired("content_read.content_post", deps).handler(executionContext({ kind: "page" }))) as {
    posts: Array<{ id: string; status: string }>;
  };
  const pageRow = pages.posts.find((p) => p.id === pageId);
  assert.ok(pageRow, "the page must appear in the page list");
  assert.equal(pageRow.status, "published");

  // Step 4b: list(kind:'post') — a page must never surface on the post list (PostKind's own doc).
  const posts = (await wired("content_read.content_post", deps).handler(executionContext({ kind: "post" }))) as {
    posts: Array<{ id: string }>;
  };
  assert.equal(
    posts.posts.some((p) => p.id === pageId),
    false,
    "a page must not surface in the post list",
  );

  // Step 5: content_post_get(kind:'page') cross-check — confirms the same row is independently
  // readable by id, not just present in the list projection.
  const fetched = (await wired("content_read.content_post", deps).handler(executionContext({ id: pageId, kind: "page" }))) as { post: { id: string; status: string } };
  assert.equal(fetched.post.id, pageId);
  assert.equal(fetched.post.status, "published");
});

// ---------------------------------------------------------------------------
// 7. content_post_search — the one read with no admin route to mirror.
//
// Certified through the REAL ranking path (`InMemoryPostSearchIndex`, which runs the same FTS5 +
// BM25 query the durable adapter does), not a stubbed port: the interesting failures of a search
// tool are ranking and filtering, and a hand-fed result list would assert neither. The index
// itself — sync-on-write, backfill, trash exclusion at the storage layer — is certified separately
// against the durable adapter in `features/post/__tests__/search-index.sqlite.test.ts`.
// ---------------------------------------------------------------------------

/** Seeds three findable rows through the real create/update tools, so what is searched is what the
 * write path actually persisted rather than a record hand-built past it. */
async function seedSearchCorpus(deps: RegistryDepsWithoutLimiter): Promise<Record<string, string>> {
  const body = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const ids: Record<string, string> = {};

  for (const spec of [
    { key: "pricing", kind: "post", title: "Pricing and plans", slug: "pricing", text: "Every plan is billed monthly.", status: "published" },
    { key: "about", kind: "page", title: "About the team", slug: "about", text: "We mention pricing here only in passing.", status: "published" },
    { key: "draft", kind: "post", title: "Draft pricing rework", slug: "pricing-rework", text: "Not published yet.", status: "draft" },
  ] as const) {
    const input = { kind: spec.kind, title: spec.title, slug: spec.slug, bodyJson: body(spec.text), status: spec.status };
    const created = (await (spec.status === "published"
      ? publishCall(deps, "content_post_create", input)
      : wired("content_post_create", deps).handler(executionContext(input)))) as { post: { id: string } };
    ids[spec.key] = created.post.id;
  }

  return ids;
}

interface SearchResult {
  hits: Array<{ id: string; kind: string; title: string; slug: string; status: string; updatedAt: string; snippet: string; score: number }>;
}

async function search(deps: RegistryDepsWithoutLimiter, input: Record<string, unknown>): Promise<SearchResult> {
  return (await wired("content_post_search", deps).handler(executionContext(input))) as SearchResult;
}

test("content_post_search: ranks a title/slug match above a passing body mention", async () => {
  const { deps } = fakeRouteDeps();
  const ids = await seedSearchCorpus(deps);

  const { hits } = await search(deps, { query: "pricing" });
  const found = hits.map((hit) => hit.id);

  assert.ok(found.includes(ids.pricing), "the page named 'Pricing and plans' must be found");
  assert.ok(found.includes(ids.about), "a body-only mention must still be found (terms are OR'd, not filtered out)");
  assert.ok(
    found.indexOf(ids.pricing) < found.indexOf(ids.about),
    "a title+slug match must outrank a single body mention — that is what the BM25 column weights encode",
  );
  assert.ok(hits[0].score > hits[hits.length - 1].score, "scores must be reported highest-is-best");
});

test("content_post_search: returns summaries only — never bodyJson", async () => {
  const { deps } = fakeRouteDeps();
  await seedSearchCorpus(deps);

  const { hits } = await search(deps, { query: "pricing" });
  assert.ok(hits.length > 0);
  for (const hit of hits) {
    assert.deepEqual(
      Object.keys(hit).sort(),
      ["id", "kind", "score", "slug", "snippet", "status", "title", "updatedAt"],
      "the hit shape is fixed: no bodyJson, no version",
    );
  }
});

test("content_post_search: kind and status narrow the result set", async () => {
  const { deps } = fakeRouteDeps();
  const ids = await seedSearchCorpus(deps);

  const pagesOnly = await search(deps, { query: "pricing", kind: "page" });
  assert.deepEqual(pagesOnly.hits.map((hit) => hit.id), [ids.about]);

  const publishedOnly = await search(deps, { query: "pricing", status: "published" });
  assert.deepEqual(publishedOnly.hits.map(({ id }) => id), [ids.pricing, ids.about]);
  assert.equal(
    publishedOnly.hits.some((hit) => hit.id === ids.draft),
    false,
    "status:'published' must exclude the draft",
  );

  const everything = await search(deps, { query: "pricing" });
  assert.ok(
    everything.hits.some((hit) => hit.id === ids.draft),
    "with no status filter, drafts are included — this mirrors listAdminPosts' admin-facing lens",
  );
});

test("content_post_search: limit is honored and clamped rather than rejected", async () => {
  const { deps } = fakeRouteDeps();
  await seedSearchCorpus(deps);

  const one = await search(deps, { query: "pricing", limit: 1 });
  assert.equal(one.hits.length, 1);

  // Far past MAX_POST_SEARCH_LIMIT: clamped, not a rejection (see MAX_POST_SEARCH_LIMIT's own doc).
  const clamped = await search(deps, { query: "pricing", limit: 10_000 });
  assert.ok(clamped.hits.length > 0, "an oversized limit must still return results");
});

test("content_post_search: a trashed post disappears from results", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  const ids = await seedSearchCorpus(deps);

  const before = await search(deps, { query: "pricing" });
  assert.ok(before.hits.some((hit) => hit.id === ids.pricing));

  // Straight through the repo port — `content_post_delete`'s own two-step MCP-UI gate is certified
  // in `features/post/__tests__/agent-tools.delete-confirmation.test.ts`; what matters here is that
  // the trash marker alone removes the row from search.
  await postRepo.softDelete({ workspaceId: WORKSPACE_ID, id: ids.pricing, deletedAt: NOW, updatedAt: NOW, version: 2 });

  const after = await search(deps, { query: "pricing" });
  assert.equal(after.hits.some((hit) => hit.id === ids.pricing), false, "a trashed post must never be returned");
  assert.ok(after.hits.some((hit) => hit.id === ids.about), "trashing one row must not affect the others");
});

test("content_post_search: an edit changes what the post is findable by", async () => {
  const { deps } = fakeRouteDeps();
  const ids = await seedSearchCorpus(deps);
  const body = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

  await wired("content_post_update", deps).handler(
    executionContext({ id: ids.pricing, kind: "post", expectedVersion: 1, title: "Sponsorship tiers", slug: "sponsorship", bodyJson: body("Nothing about money here.") }),
  );

  const byNewTitle = await search(deps, { query: "sponsorship" });
  assert.ok(byNewTitle.hits.some((hit) => hit.id === ids.pricing), "the new title must be findable");
  assert.equal(byNewTitle.hits.find((hit) => hit.id === ids.pricing)?.status, "published", "a direct content patch must preserve publication status");

  const byOldTitle = await search(deps, { query: "plans" });
  assert.equal(
    byOldTitle.hits.some((hit) => hit.id === ids.pricing),
    false,
    "the replaced text must be gone from the index, not merely outranked",
  );
});

test("content_post_search: calls authorize() with content.read, inline (searchAdminPosts has no authorize of its own)", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  await search(deps, { query: "anything" });

  // Owner decision 2026-10-03, entityId omitted: a search names no single entity, so the
  // authorize request carries no entityId key at all (not an own property set to undefined).
  assert.deepEqual(authorizeCalls, [
    { principalId: PRINCIPAL_ID, permission: "content.read", workspaceId: WORKSPACE_ID, entityType: "post" },
  ]);
  assert.equal(Object.hasOwn(authorizeCalls[0]!, "entityId"), false);
});

test("content_post_search: a denied principal is rejected", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(() => search(deps, { query: "anything" }), /not authorized for 'content.read'/);
});

test("content_post_search: a query with no searchable term is rejected, with the schema attached for retry", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(
    () => search(deps, { query: "!!! ???" }),
    (error: Error) => {
      assert.match(error.message, /at least one letter or digit/);
      assert.match(error.message, /Schema for 'content_post_search'/);
      return true;
    },
  );
});

test("content_post_search: an empty corpus returns no hits rather than failing", async () => {
  const { deps } = fakeRouteDeps();
  const { hits } = await search(deps, { query: "nothing has been written yet" });
  assert.deepEqual(hits, []);
});

// FIX 19 (P10-H2): an assistant tool write is attributed to the agent channel on its outbox events,
// not just on the change set — `content.*`/`entry.*` events carry `{ id: principal, kind: "agent" }`.
test("content_post_create: every content event it enqueues carries the agent actor kind", async () => {
  const { deps, outbox } = fakeRouteDeps();
  const enqueued: { name: string; actor?: unknown }[] = [];
  const original = outbox.enqueue.bind(outbox);
  outbox.enqueue = async (arg: Parameters<typeof outbox.enqueue>[0]) => {
    const raw = arg as unknown as { event?: { name: string; actor?: unknown } } & { name: string; actor?: unknown };
    enqueued.push(raw.event ?? raw);
    return original(arg);
  };
  await wired("content_post_create", deps).handler(executionContext({ kind: "post", title: "My Post", status: "published" }));
  const contentEvents = enqueued.filter((event) => /^(content|entry)\./.test(event.name));
  assert.ok(contentEvents.length > 0, `expected content events, saw ${enqueued.map((e) => e.name).join(",")}`);
  for (const event of contentEvents) assert.deepEqual(event.actor, { id: PRINCIPAL_ID, kind: "agent" }, event.name);
});
