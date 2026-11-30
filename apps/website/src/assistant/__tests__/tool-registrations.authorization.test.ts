import { buildConfirmedAssistantToolRegistrations } from "./fixtures/confirmed-registrations.js";
import { createContributionRegistry, createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import type { AdminChartProviderSnapshot } from "@jini-ai/core/contracts/headless/chart-providers";

import { contentTypesAgentToolCatalog } from "@jini-ai/cms/content-types";
import { ForbiddenError } from "@jini-ai/cms/content-types";
import type { ContentTypeRecord } from "@jini-ai/cms/content-types";
import { ToolInputError } from "@jini-ai/core";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeContentTypesTools } from "../../features/content-types/tool-registrations.js";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeContentTypesTools() });

/**
 * @file Proves the claim `tool-registrations.ts` makes in its header: its `ToolPolicy.authorize`
 * is a deliberate pass-through `'allow'` because each wired handler's own domain function is the
 * single ADR-021 §2 evaluator, not because the permission goes unchecked.
 *
 * The load-bearing assertions are (per tool, derived from the catalog rather than hardcoded):
 * 1. the handler calls `authorize()` with EXACTLY the permission its `agent-tools.ts` catalog
 *    entry declares, and with the run's own principal id as the acting principal;
 * 2. a denial rejects the tool call AND leaves the database untouched — no `save`, no
 *    `appendRevision`, no index provisioning — i.e. the gate really is ahead of the write, not
 *    beside it;
 * 3. `authorize` is the first thing that happens, before the repo is even read.
 *
 * Because the expectations come from `contentTypesAgentToolCatalog`, wiring a future tool whose
 * handler does not self-enforce (or that declares a different permission than its domain function
 * checks) fails this file instead of silently inheriting the pass-through policy.
 */

const WORKSPACE_ID = "ws-tools";
const PRINCIPAL_ID = "principal-under-test";
const CHART_SNAPSHOT: AdminChartProviderSnapshot = { generation: "authorization:1", siteProvider: "charts.example", providers: [] };

interface AuthorizeCall {
  principalId: string;
  permission: string;
  workspaceId: string;
  entityType: string;
}

/**
 * A `RouteDeps` stand-in for content types and delegated admin tools, plus a call log that
 * records the order of authorization, live catalog reads and mutating repo/provisioner calls.
 */
function fakeRouteDeps(options: { allow: boolean; existing?: ContentTypeRecord }, _optional = {}) {
  const authorizeCalls: AuthorizeCall[] = [];
  const order: string[] = [];
  const writes: string[] = [];

  const deps = {
    workspaceId: WORKSPACE_ID,
    ownerPrincipalId: Promise.resolve(PRINCIPAL_ID),
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => "2026-07-29T00:00:00.000Z" },
    idGen: { newId: () => "id-1" },
    // Handlers read the live host port even for non-chart components; metadata builds never do.
    chartProviderSnapshot: async (_required: Record<string, never>, _optional = {}) => {
      order.push("chart.snapshot");
      return CHART_SNAPSHOT;
    },
    authorize: async (params: AuthorizeCall) => {
      authorizeCalls.push(params);
      order.push("authorize");
      return options.allow
        ? { allowed: true, reason: "matched" }
        : { allowed: false, reason: "insufficient_permission" };
    },
    ...fakeContentTypePorts({ existing: options.existing, order, writes }),
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, authorizeCalls, order, writes };
}

function fakeContentTypePorts({ existing, order, writes }: {
  existing?: ContentTypeRecord;
  order: string[];
  writes: string[];
}, _optional = {}) {
  return {
    contentTypeRepo: {
      save: async () => {
        order.push("repo.save");
        writes.push("save");
      },
      appendRevision: async () => {
        order.push("repo.appendRevision");
        writes.push("appendRevision");
      },
      findByKey: async () => {
        order.push("repo.findByKey");
        return existing ?? null;
      },
      listByWorkspace: async () => {
        order.push("repo.listByWorkspace");
        return existing ? [existing] : [];
      },
      transaction: async <T>({ fn }: { fn: () => Promise<T> }) => fn(),
    },
    contentTypeIndexProvisioner: {
      provisionIndexesForNewContentType: async () => {
        order.push("index.provision");
        writes.push("index.provision");
      },
      applyFieldIndexTransitions: async () => {
        order.push("index.applyTransitions");
        writes.push("index.applyTransitions");
      },
      tearDownAllIndexesForContentType: async () => {
        order.push("index.tearDown");
        writes.push("index.tearDown");
      },
    },
    outbox: {
      enqueue: async () => {
        order.push("outbox.enqueue");
      },
    },
  };
}

/** Minimal but valid input for each wired tool — enough to get past argument parsing into the domain call. */
const TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  collections_content_type_define: {
    key: "recipe",
    label: "Recipe",
    fields: [{ name: "title", kind: "text", required: true, queryable: false }],
  },
  collections_content_type_update_fields: {
    key: "recipe",
    fields: [{ name: "title", kind: "text", required: true, queryable: false }],
    expectedVersion: 1,
  },
  collections_content_type_deprecate: { key: "recipe", expectedVersion: 1 },
  collections_content_type_reactivate: { key: "recipe", expectedVersion: 1 },
  collections_content_type_tombstone: { key: "recipe", expectedVersion: 1 },
};

/** The repo state each tool needs to reach its write (status/version the domain function demands). */
function existingFor(toolId: string): ContentTypeRecord | undefined {
  if (toolId === "collections_content_type_define") return undefined;
  return {
    workspaceId: WORKSPACE_ID,
    key: "recipe",
    label: "Recipe",
    fields: [{ name: "title", kind: "text", required: true, queryable: false }],
    status: toolId === "collections_content_type_tombstone" ? "deprecated" : "active",
    version: 1,
    tombstonedAt: null,
  };
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
  };
}

function permissionFor(toolId: string): string {
  const entry = contentTypesAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for wired tool '${toolId}'`);
  return entry.authorization.permission;
}

function registrationsById(): Map<string, ToolRegistration> {
  const { deps } = fakeRouteDeps({ allow: true });
  return new Map(buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).map((registration) => [registration.descriptor.id, registration]));
}

for (const { toolId, input } of [
  { toolId: "assistant_admin_screen_link", input: { path: "settings" } },
  { toolId: "search_components", input: { query: "button" } },
  { toolId: "describe_component", input: { id: "shadcn.button" } },
  { toolId: "assistant_demo_image", input: {} },
]) {
  for (const allow of [false, true]) {
    test(`${toolId}: the executor ${allow ? "admits" : "denies"} the handler after one workspace permission decision`, async () => {
      const { deps, authorizeCalls, order } = fakeRouteDeps({ allow });
      const registration = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((entry) => entry.descriptor.id === toolId);
      assert.ok(registration, "the delegated admin tool is present in the assembled registry");
      let handlerEntries = 0;
      const registry = createToolRegistry({});
      registry.register({ ...registration, handler: (ctx, optional) => {
        handlerEntries++;
        return registration.handler(ctx, optional);
      } });
      const result = await createToolExecutor({ registry }).execute({ principal: { id: PRINCIPAL_ID }, run: { id: "delegated-admin" }, toolId, input });
      assert.equal(result.status, allow ? "completed" : "denied", "the workspace decision controls delegated admin execution");
      assert.equal(handlerEntries, allow ? 1 : 0, "denial prevents handler entry and allowance invokes it once");
      assert.deepEqual(authorizeCalls, [{ workspaceId: WORKSPACE_ID, principalId: PRINCIPAL_ID, permission: "admin.assistant.use" }], "the executor requests exactly one assistant permission decision for its workspace and principal");
      const readsCatalog = toolId === "search_components" || toolId === "describe_component";
      assert.deepEqual(order, allow && readsCatalog ? ["authorize", "chart.snapshot"] : ["authorize"], "permission is decided before any live catalog read; denial never reads it");
      if (allow && toolId === "search_components") {
        assert.ok(Array.isArray(result.output));
        assert.ok(result.output.some((hit: { id: string }) => hit.id === "shadcn.button"), "the admitted handler returns a real component search hit");
      }
      if (allow && toolId === "describe_component") {
        assert.equal((result.output as { id: string }).id, input.id, "the admitted handler describes the requested component");
      }
    });
  }
}

test("every wired CONTENT-TYPES tool has a known input fixture — a newly wired tool must be added here, not silently skipped", () => {
  // Scoped to this domain deliberately: each domain owns its own fixtures in its own sibling file
  // (`tool-registrations.forms.test.ts`, ...), so adding a domain does not force every existing
  // fixture table to grow. The per-domain tripwire is what stays load-bearing.
  //
  // Filters on the CONTENT-TYPE-level sub-prefix, not the bare `collections_` prefix: `features/
  // entries/agent-tools.ts` now also publishes `collections_entry_*` (the sibling half of this SAME
  // ADR-043 "Collections" domain, per `server/routes/admin/content-types/deps.ts`'s own file
  // header) — a bare `collections_` filter would silently pull those into this content-types-only
  // fixture table too.
  //
  // `collections_content_type_list` is excluded from THIS table on purpose: unlike the five below,
  // it is not self-enforcing (see `tool-registrations.ts`'s file header) — its handler calls the
  // route's own `requireToolPermission` explicitly rather than a domain function that self-enforces.
  // It has its own dedicated block further down (asserted per-field, not via the strict `deepEqual`
  // the shared loop below uses), the same split `tool-registrations.comments.test.ts` uses between
  // its shared mutation loop and `comments_list_moderation_queue`'s own tests.
  const wiredIds = [...registrationsById().keys()]
    .filter((id) => id.startsWith("collections_content_type_") && id !== "content_read.collection_content_type")
    .sort();
  assert.deepEqual(wiredIds, Object.keys(TOOL_INPUTS).sort());
  assert.equal(wiredIds.length, 5);
});

test("content_read.collection_content_type is wired alongside the five mutations — the 6th of 7 catalog entries", () => {
  // The read entry ships under `content_read.collection_content_type` since the 2026-09-08 collapse
  // (assistant/content-read-tool.ts), so a bare `collections_content_type_` prefix no longer reaches
  // it — it would count 5 and silently look like the read tool was never wired at all.
  const wiredIds = [...registrationsById().keys()].filter(
    (id) => id.startsWith("collections_content_type_") || id === "content_read.collection_content_type",
  );
  assert.equal(wiredIds.length, 6);
});

for (const toolId of Object.keys(TOOL_INPUTS)) {
  test(`${toolId}: calls authorize() with its catalog's declared permission and the run's principal`, async () => {
    const expectedPermission = permissionFor(toolId);
    const { deps, authorizeCalls } = fakeRouteDeps({ allow: true, existing: existingFor(toolId) });
    const wired = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((r) => r.descriptor.id === toolId);
    assert.ok(wired);
    await wired.handler(executionContext(TOOL_INPUTS[toolId]));

    assert.equal(authorizeCalls.length, 1, "exactly one authorization evaluation — ADR-021 §2 'one evaluator'");
    // `entityType: "content-type"` is threaded through by Jini's `a93e7b62` fix ("thread entityType
    // through entries/content-types authorize chokepoints"): before it, these five domain functions
    // omitted `entityType` while their fronting HTTP routes pre-checked WITH it, so a principal
    // holding only a `resourceType: "content-type"`-scoped grant passed the route but was denied at
    // the chokepoint with `resource_scope_mismatch`. This expectation intentionally matches that fix.
    assert.deepEqual(authorizeCalls[0], {
      principalId: PRINCIPAL_ID,
      permission: expectedPermission,
      workspaceId: WORKSPACE_ID,
      entityType: "content-type",
    });
  });

  test(`${toolId}: a denied principal is rejected and NOTHING is written`, async () => {
    const { deps, writes } = fakeRouteDeps({ allow: false, existing: existingFor(toolId) });
    const wired = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((r) => r.descriptor.id === toolId);
    assert.ok(wired);

    await assert.rejects(
      () => wired.handler(executionContext(TOOL_INPUTS[toolId])),
      (error: unknown) => {
        assert.ok(error instanceof ForbiddenError, `expected ForbiddenError, got ${String(error)}`);
        assert.match((error as Error).message, new RegExp(PRINCIPAL_ID));
        return true;
      }
    );

    assert.deepEqual(writes, [], "the permission gate must run ahead of every durable effect, not alongside it");
  });

  test(`${toolId}: authorize() runs before the repo is even read`, async () => {
    const { deps, order } = fakeRouteDeps({ allow: true, existing: existingFor(toolId) });
    const wired = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((r) => r.descriptor.id === toolId);
    assert.ok(wired);

    await wired.handler(executionContext(TOOL_INPUTS[toolId]));

    assert.equal(order[0], "authorize", `first observable effect was '${order[0]}', not the authorization check`);
  });
}

test("ToolPolicy passes through domain authorization; the owner-only audit tool denies other principals", async () => {
  for (const [toolId, registration] of registrationsById()) {
    const request = {
      principal: { id: PRINCIPAL_ID },
      run: { id: "run-1" },
      tool: registration.descriptor,
      input: TOOL_INPUTS[toolId],
    };
    const decision = await registration.policy.authorize(request);
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
    // 4a59ce34a deliberately gates this read before dispatch as well as inside its handler.
    if (toolId === "tool_gaps_list") {
      assert.equal(await registration.policy.authorize({ ...request, principal: { id: "other-admin" } }), "deny");
    }
  }
});

test("all five wired tools declare admin.collections.manage — the mutating permission, never the read one", () => {
  for (const toolId of Object.keys(TOOL_INPUTS)) {
    assert.equal(permissionFor(toolId), "admin.collections.manage");
  }
});

// ---------------------------------------------------------------------------
// collections_content_type_list — not self-enforcing, so it is not part of the shared loop above.
// Its handler calls `requireToolPermission` explicitly (the route's own gate, done in the route's
// place), which is why it gets its own block rather than joining TOOL_INPUTS.
// ---------------------------------------------------------------------------

test("collections_content_type_list declares admin.collections.read — the read permission, never the mutating one", () => {
  // Deliberately the ORIGINAL id: `permissionFor` reads contentTypesAgentToolCatalog, this domain's
  // own static catalog, which the 2026-09-08 `content_read` collapse does not rewrite — only the
  // final wired list is. That the SHIPPED card actually enforces this same permission at runtime is
  // asserted separately by the `content_read.collection_content_type` authorize() test just below.
  assert.equal(permissionFor("collections_content_type_list"), "admin.collections.read");
});

test("content_read.collection_content_type: calls authorize() with 'admin.collections.read' and the run's principal, before touching the repo", async () => {
  const { deps, authorizeCalls, order } = fakeRouteDeps({ allow: true });
  const wired = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((r) => r.descriptor.id === "content_read.collection_content_type");
  assert.ok(wired);

  await wired.handler(executionContext({}));

  assert.equal(authorizeCalls.length, 1, "exactly one authorization evaluation — ADR-021 §2 'one evaluator'");
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "admin.collections.read");
  assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
  assert.equal(order[0], "authorize", `first observable effect was '${order[0]}', not the authorization check`);
});

test("content_read.collection_content_type: a denied principal is rejected and the repo is never read", async () => {
  const { deps, order } = fakeRouteDeps({ allow: false });
  const wired = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((r) => r.descriptor.id === "content_read.collection_content_type");
  assert.ok(wired);

  await assert.rejects(
    () => wired.handler(executionContext({})),
    (error: unknown) => {
      // `contributeContentTypesTools` wraps every registration with `withModelFacingRegistrationErrors`
      // (S15, 2026-09-24): the kit's `ForbiddenError` (still plain `Error`) is reclassified to a
      // `ToolInputError` coded `CONTENT_TYPES_FORBIDDEN` so the refusal reaches the model as its real
      // reason, not a redacted `INTERNAL_ERROR` — see `contracts/core/model-facing-tool-errors.ts`.
      assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${String(error)}`);
      assert.match((error as Error).message, /^CONTENT_TYPES_FORBIDDEN: /);
      assert.match((error as Error).message, new RegExp(PRINCIPAL_ID));
      return true;
    },
  );
  assert.equal(order.includes("repo.listByWorkspace"), false, "the permission gate must run ahead of the read, not alongside it");
});

test("content_read.collection_content_type: a populated input is refused — this tool accepts no arguments", async () => {
  const { deps } = fakeRouteDeps({ allow: true });
  const wired = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((r) => r.descriptor.id === "content_read.collection_content_type");
  assert.ok(wired);

  await assert.rejects(() => wired.handler(executionContext({ unexpected: true })), /accepts no input/);
});
