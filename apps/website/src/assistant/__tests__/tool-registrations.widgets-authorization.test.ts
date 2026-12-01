import { buildConfirmedAssistantToolRegistrations } from "./fixtures/confirmed-registrations.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * @file The ADR-021 §2 half of the Widgets tool wiring — the sibling of
 * `tool-registrations.widgets-contracts.test.ts`, and the Widgets counterpart of
 * `tool-registrations.forms.test.ts`'s authorization section / `tool-registrations.identity-
 * authorization.test.ts`.
 *
 * What is pinned:
 * 1. every one of the 12 wired tools calls `authorize()` with its catalog's declared
 *    `widgets.*` permission and the run's principal, before any durable write;
 * 2. a denied caller is refused and writes nothing, for every tool;
 * 3. the 9 tools whose underlying domain function self-gates (`createWidgetInstance` et al.
 *    calling `requireWidgetPermission` as their own first line) and the 3 that instead rely on
 *    THIS wiring file's own inline `requireWidgetPermission` call (`widgets_list_regions`/
 *    `widgets_get_region`/`widgets_bind_region` — see `tool-registrations.ts`'s widgets section
 *    header) are both proven to actually gate, not just declared to;
 * 4. the `ToolPolicy` layer is a pass-through for all 12, consistent with (3).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { InMemoryContentTypeRepo } from "@jini-ai/cms/content-types";
import { InMemoryEntryRepo } from "@jini-ai/cms/entries";
import { type AgentToolDefinition } from "@jini-ai/core";
import { widgetsAgentToolCatalog } from "@jini-ai/cms/widgets";
import { InMemoryWidgetRegionBindingRepo } from "@jini-ai/cms/widgets";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { InMemoryPostRepo } from "#src/features/post/index";
import { contributeWidgetsTools } from "../../features/widgets/tool-registrations.js";
import { createFakeClock } from "#src/__tests__/support/fake-clock";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeWidgetsTools() });

const WORKSPACE_ID = "ws-widgets-auth";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const entryRepo = new InMemoryEntryRepo();
  const contentTypeRepo = new InMemoryContentTypeRepo();
  const entryRefsRepo = new InMemoryEntryRefsRepo();
  const widgetBindingRepo = new InMemoryWidgetRegionBindingRepo();
  const authorizeCalls: Array<Record<string, unknown>> = [];

  let counter = 0;
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    outbox: { enqueue: async () => undefined },
    entryRepo,
    contentTypeRepo,
    entryRefsRepo,
    widgetBindingRepo,
    postRepo: new InMemoryPostRepo({}),
    widgetPostWrites: READ_ONLY_WIDGET_POST_WRITES,
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, entryRepo, entryRefsRepo, widgetBindingRepo, authorizeCalls };
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

const WIDGETS_TOOL_IDS: ReadonlySet<string> = new Set(widgetsAgentToolCatalog.map((tool) => tool.name));

// widgets_get_instance/widgets_list_instances -> content_read.widget_instance,
// widgets_get_region/widgets_list_regions -> content_read.widget_region (2026-09-08 collapse, see
// assistant/content-read-tool.ts). `EXPECTED_PERMISSIONS`/`toolInputs`/`catalogEntry` below stay
// keyed by the OLD id (that is where widgetsAgentToolCatalog's own permission declaration still
// lives, and the collapsed card copies it verbatim) — only the id actually CALLED changes.
const WIDGETS_COLLAPSED_ID: Readonly<Record<string, string>> = {
  widgets_get_instance: "content_read.widget_instance",
  widgets_list_instances: "content_read.widget_instance",
  widgets_get_region: "content_read.widget_region",
  widgets_list_regions: "content_read.widget_region",
};

function widgetsWiredId(toolId: string): string {
  return WIDGETS_COLLAPSED_ID[toolId] ?? toolId;
}

function widgetsRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(
    buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } })
      .filter((r) => WIDGETS_TOOL_IDS.has(r.descriptor.id) || Object.values(WIDGETS_COLLAPSED_ID).includes(r.descriptor.id))
      .map((r) => [r.descriptor.id, r]),
  );
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const resolvedId = widgetsWiredId(toolId);
  const found = widgetsRegistrations(deps).get(resolvedId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = widgetsAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

/** Seed a full workspace fixture (a widget instance, a bound region containing it, and an inline embed) so every tool's happy-path input has real state to act on before the gate. */
async function seedFixture(deps: RegistryDepsWithoutLimiter): Promise<{ widgetInstanceId: string; regionKey: string; areaVersion: number; hostEntryId: string; hostVersion: number; placementId: string }> {
  const created = (await wired("widgets_create_instance", deps).handler(executionContext({ widgetType: "text", title: "Seed", config: { body: "x" } }))) as {
    instance: { id: string };
  };
  const bound = (await wired("widgets_bind_region", deps).handler(executionContext({ regionKey: "footer" }))) as { area: { version: number } };
  const placed = (await wired("widgets_set_region_placements", deps).handler(
    executionContext({ regionKey: "footer", baseVersion: bound.area.version, placements: [{ widgetEntryId: created.instance.id, enabled: true }] }),
  )) as { area: { version: number } };

  // A non-widget host entry for the embed tools — same envelope shape `write-service.ts`'s own
  // `createEntry` chokepoint requires (ADR-022 §2).
  const contentTypeRepo = (deps as unknown as { contentTypeRepo: InMemoryContentTypeRepo }).contentTypeRepo;
  const entryRepo = (deps as unknown as { entryRepo: InMemoryEntryRepo }).entryRepo;
  const { registerContentType } = await import("../../features/content-types/write-service.js");
  const { createEntry } = await import("@jini-ai/cms/entries");
  const { NoopContentTypeIndexProvisioner } = await import("@jini-ai/cms/content-types");
  const { PRE_AUTHORIZED } = await import("@jini-ai/cms/widgets");
  await registerContentType({
    deps: { repo: contentTypeRepo, clock: createFakeClock({ startIso: NOW }), ids: { newId: () => "ct-seed" }, authorize: PRE_AUTHORIZED, indexProvisioner: new NoopContentTypeIndexProvisioner(), outbox: { enqueue: async () => undefined } },
    input: { actorId: PRINCIPAL_ID, workspaceId: WORKSPACE_ID, key: "article", label: "Article", fields: [] },
  });
  const hostCreated = await createEntry({
    deps: { entryRepo, contentTypeRepo, clock: createFakeClock({ startIso: NOW }), ids: { newId: () => "entry-seed" }, authorize: PRE_AUTHORIZED, outbox: { enqueue: async () => undefined } },
    input: { actorId: PRINCIPAL_ID, actor: { id: PRINCIPAL_ID, kind: "user" }, workspaceId: WORKSPACE_ID, type: "article", slug: "host-seed", title: "Host", fieldsJson: { ext: { site: {} } }, bodyJson: { type: "doc", content: [] } },
  });
  if (!hostCreated.ok) throw hostCreated.error;

  const embedded = (await wired("widgets_insert_embed", deps).handler(
    executionContext({ hostEntryId: hostCreated.value.entry.id, baseVersion: hostCreated.value.entry.version, widgetEntryId: created.instance.id }),
  )) as { entryVersion: number; placementId: string };

  return {
    widgetInstanceId: created.instance.id,
    regionKey: "footer",
    areaVersion: placed.area.version,
    hostEntryId: hostCreated.value.entry.id,
    hostVersion: embedded.entryVersion,
    placementId: embedded.placementId,
  };
}

// ---------------------------------------------------------------------------
// 1. Coverage — a newly wired tool cannot silently skip this file
// ---------------------------------------------------------------------------

test("every wired widgets tool has an input fixture here — wiring one without adding it fails rather than going untested", async () => {
  const { deps } = fakeRouteDeps();
  const wiredIds = [...widgetsRegistrations(deps).keys()].sort();
  assert.deepEqual(
    wiredIds,
    [...new Set(widgetsAgentToolCatalog.map((tool) => widgetsWiredId(tool.name)))].sort(),
    "every catalog entry must be wired (under its collapsed id where one applies), and nothing else",
  );
  // 10, not 12: the 2026-09-08 collapse merges widgets_get_instance/widgets_list_instances into one
  // wired id (content_read.widget_instance) and widgets_get_region/widgets_list_regions into another
  // (content_read.widget_region) — same 12 catalog entries, 10 distinct WIRED ids.
  assert.equal(wiredIds.length, 10);
});

// ---------------------------------------------------------------------------
// 2/3. Every tool actually gates on its declared permission, whichever layer enforces it
// ---------------------------------------------------------------------------

function toolInputs(fixture: Awaited<ReturnType<typeof seedFixture>>): Record<string, Record<string, unknown>> {
  return {
    widgets_list_instances: {},
    widgets_get_instance: { widgetInstanceId: fixture.widgetInstanceId },
    widgets_list_regions: {},
    widgets_get_region: { regionKey: fixture.regionKey },
    widgets_create_instance: { widgetType: "text", title: "Another", config: { body: "y" } },
    widgets_update_instance: { widgetInstanceId: fixture.widgetInstanceId, baseVersion: 1, config: { body: "updated" } },
    widgets_trash_instance: { widgetInstanceId: fixture.widgetInstanceId },
    widgets_bind_region: { regionKey: "sidebar" },
    widgets_set_region_placements: { regionKey: fixture.regionKey, baseVersion: fixture.areaVersion, placements: [{ widgetEntryId: fixture.widgetInstanceId, enabled: true }] },
    widgets_insert_embed: { hostEntryId: fixture.hostEntryId, baseVersion: fixture.hostVersion, widgetEntryId: fixture.widgetInstanceId },
    widgets_remove_embed: { hostEntryId: fixture.hostEntryId, baseVersion: fixture.hostVersion, placementId: fixture.placementId },
    widgets_reorder_embeds: { hostEntryId: fixture.hostEntryId, baseVersion: fixture.hostVersion, orderedWidgetEntryIds: [fixture.widgetInstanceId] },
  };
}

const EXPECTED_PERMISSIONS: Record<string, string> = {
  widgets_list_instances: "widgets.read",
  widgets_get_instance: "widgets.read",
  widgets_list_regions: "widgets.read",
  widgets_get_region: "widgets.read",
  widgets_create_instance: "widgets.create",
  widgets_update_instance: "widgets.update",
  widgets_trash_instance: "widgets.delete",
  widgets_bind_region: "widgets.place",
  widgets_set_region_placements: "widgets.place",
  widgets_insert_embed: "widgets.place",
  widgets_remove_embed: "widgets.place",
  widgets_reorder_embeds: "widgets.place",
};

test("every wired widgets tool declares exactly the permission EXPECTED_PERMISSIONS pins — a drift here means the catalog and this test disagree", () => {
  for (const toolId of Object.keys(EXPECTED_PERMISSIONS)) {
    assert.equal(catalogEntry(toolId).authorization.permission, EXPECTED_PERMISSIONS[toolId]);
  }
});

for (const toolId of Object.keys(EXPECTED_PERMISSIONS)) {
  test(`${toolId}: calls authorize() with its declared permission and the run's principal`, async (t) => {
    // `widgets_trash_instance` now raises a confirmation dialog before writing (2026-09-08,
    // ADS-memory/reports/2026-09-08-delete-confirmation-build.md) — its pre-dialog read gates on
    // `widgets.read` (via `getWidgetInstance`), deferring `widgets.delete` to the CONFIRMED write,
    // and this generic loop calls the handler with no `emitSurface` at all (it would throw "no
    // interactive confirmation channel" before ever reaching that write). Its own authorization
    // ordering — read-gate before the dialog, delete-gate only on confirm — is certified directly by
    // `widgets/__tests__/agent-tools.trash-confirmation.test.ts`, mirroring the same exclusion
    // `tool-registrations.post.test.ts` already carries for `content_post_delete`.
    if (toolId === "widgets_trash_instance") {
      t.skip("confirmation-gated — see widgets/__tests__/agent-tools.trash-confirmation.test.ts");
      return;
    }

    const { deps, authorizeCalls } = fakeRouteDeps();
    const fixture = await seedFixture(deps);
    authorizeCalls.length = 0;

    await wired(widgetsWiredId(toolId), deps).handler(executionContext(toolInputs(fixture)[toolId]));

    const matching = authorizeCalls.filter((call) => call.permission === EXPECTED_PERMISSIONS[toolId]);
    assert.ok(matching.length >= 1, `expected at least one authorize() call for '${EXPECTED_PERMISSIONS[toolId]}', got calls: ${JSON.stringify(authorizeCalls)}`);
    assert.equal(matching[0].principalId, PRINCIPAL_ID);
    assert.equal(matching[0].workspaceId, WORKSPACE_ID);
  });

  test(`${toolId}: a denied principal is rejected and NOTHING is written`, async () => {
    const { deps, entryRepo, entryRefsRepo, widgetBindingRepo } = fakeRouteDeps();
    const fixture = await seedFixture(deps);
    const beforeEntries = structuredClone(await entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }));
    const beforeBindings = structuredClone(await widgetBindingRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }));
    const beforeRefs = structuredClone(await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: fixture.hostEntryId }));
    deps.authorize = async () => ({ allowed: false, reason: "insufficient_permission" });

    await assert.rejects(
      () => wired(widgetsWiredId(toolId), deps).handler(executionContext(toolInputs(fixture)[toolId])),
      (error: unknown) => {
        // `toModelFacingWidgetsError` (tool-registrations.ts) reclassifies `WidgetForbiddenError` into
        // a `ToolInputError` prefixed `WIDGETS_FORBIDDEN:` so the real reason reaches the model instead
        // of a redacted `INTERNAL_ERROR` (owner ruling 2026-09-15) — see
        // `tool-registrations.delegated-error-status.test.ts`'s forbidden case for the exact
        // end-to-end message assertion.
        assert.ok(error instanceof ToolInputError, `expected ToolInputError (WidgetForbiddenError wrapped), got ${String(error)}`);
        assert.match((error as Error).message, /^WIDGETS_FORBIDDEN: /);
        return true;
      },
    );

    assert.deepEqual(await entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), beforeEntries, "all existing widget, area and host entries must remain unchanged");
    assert.deepEqual(await widgetBindingRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), beforeBindings);
    assert.deepEqual(await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: fixture.hostEntryId }), beforeRefs);
  });
}

test("the ToolPolicy layer is a pass-through 'allow' for every widgets registration — enforcement is the domain layer's (or this file's own inline gate), by design", async () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of widgetsRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

test("every wired widgets tool declares a widgets.* permission — never an unrelated or read-only-looking permission on a mutating tool", () => {
  for (const toolId of Object.keys(EXPECTED_PERMISSIONS)) {
    assert.match(catalogEntry(toolId).authorization.permission, /^widgets\./);
  }
});

test("a denied widget create on an empty workspace cannot seed widget content types or entries", async () => {
  const { deps, entryRepo, authorizeCalls } = fakeRouteDeps({ allow: false });
  assert.deepEqual(await deps.contentTypeRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
  const beforeEntries = structuredClone(await entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }));
  assert.deepEqual(beforeEntries, []);

  await assert.rejects(
    () => wired("widgets_create_instance", deps).handler(executionContext({ widgetType: "text", title: "Denied", config: { body: "Must not persist" } })),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError);
      assert.equal(error.message, `WIDGETS_FORBIDDEN: principal '${PRINCIPAL_ID}' lacks permission 'widgets.create' (insufficient_permission)`);
      return true;
    },
  );

  assert.deepEqual(authorizeCalls.map(({ principalId, workspaceId, permission }) => ({ principalId, workspaceId, permission })),
    [{ principalId: PRINCIPAL_ID, workspaceId: WORKSPACE_ID, permission: "widgets.create" }]);
  assert.deepEqual(await entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), beforeEntries);
  assert.deepEqual(await deps.contentTypeRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
});
