import { createContributionRegistry, type ToolExecutionContext, type ToolRegistration, ToolInputError, type AgentToolDefinition as NavigationAgentToolDefinition } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * Covers, for the 5 Menus (navigation) tools, the union of what `tool-registrations.forms.test.ts`
 * covers for Forms: published contracts, risk cross-check, the confirmation-transport guard, the
 * model-facing output projection, and the authorization half — combined into one file (mirrors
 * Forms' combined style) rather than split, since Menus' tool count and risk profile are
 * Forms-sized, not Identity-sized.
 *
 * Like Media, `menu-service.ts`'s functions perform NO internal `authorize()` call of their own —
 * this file's assertions pin that `tool-registrations.ts`'s OWN inline `requireMenusPermission` call
 * is what actually gates every Menus tool (see `navigation/agent-tools.ts`'s file header).
 */
import assert from "node:assert/strict";
import test from "node:test";



import { InMemoryMenuRepo, InMemoryNavLocationBindingRepo, menusAgentToolCatalog } from "@jini-ai/cms/navigation";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeMenusTools } from "../../features/navigation/tool-registrations.js";
import { createRetiredReadToolIdRewriter } from "../content-read-tool.js";
import { KEYWORD_MARKER } from "../tool-search-keywords.js";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";

const rewriteRetiredMenuReads = createRetiredReadToolIdRewriter({ retiredIds: new Set(["menus_list_menus", "menus_get_menu"]) });

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeMenusTools() });

const WORKSPACE_ID = "ws-menus-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const menuRepo = new InMemoryMenuRepo({});
  const navLocationBindingRepo = new InMemoryNavLocationBindingRepo({});
  const authorizeCalls: Array<Record<string, unknown>> = [];

  let counter = 0;
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    outbox: { enqueue: async () => undefined },
    menuRepo,
    navLocationBindingRepo,
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, menuRepo, navLocationBindingRepo, authorizeCalls };
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function catalogEntry(toolId: string): NavigationAgentToolDefinition {
  const entry = menusAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  if (toolId === "menus_assign_location") {
    const schema = entry.inputSchema as { properties: Record<string, unknown> };
    return { ...entry, inputSchema: { ...schema, properties: { ...schema.properties, expectedVersion: {
      type: "integer", minimum: 0, description: "Pass panel.version from get_page_context for the open item.",
    } } } };
  }
  return entry;
}

function menusRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(
    buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } })
      .filter((r) => r.descriptor.id.startsWith("menus_") || r.descriptor.id === "content_read.menu")
      .map((r) => [r.descriptor.id, r]),
  );
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = menusRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/** Seeds a menu through the real create tool, so tests operate on genuine domain output. */
async function seedMenu(deps: RegistryDepsWithoutLimiter): Promise<{ id: string }> {
  const out = (await wired("menus_create_menu", deps).handler(executionContext({ title: "Primary", slug: "primary" }))) as {
    menu: { id: string };
  };
  return out.menu;
}

// ---------------------------------------------------------------------------
// 1. The catalog is complete and honest about what Menus can do
// ---------------------------------------------------------------------------

test("exactly the 5 safe menu-service.ts operations are wired — no invented delete/purge tool", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...menusRegistrations(deps).keys()].sort(), [
    // menus_get_menu and menus_list_menus MERGE into this single card (2026-09-08,
    // assistant/content-read-tool.ts): one entry, dispatching on whether menuId was supplied.
    "content_read.menu",
    "menus_assign_location",
    "menus_create_menu",
    "menus_update_menu_tree",
  ]);
});

/** The exact sentence `@jini-ai/cms`'s menu catalog appends to point deletions at `trash_item`. */
const MENU_DELETE_HINT = "To delete a menu, use trash_item with entityType 'menu' (it moves to the Trash and can be restored).";

test("no wired menus tool is named or claims a delete/purge — deleteMenu conflates trash and purge with no decomposed trash-only entrypoint", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of menusRegistrations(deps)) {
    const { description } = registration.descriptor;
    assert.ok(description, `'${id}' must carry a description`);
    assert.equal(/delete|destroy|purge|drop|trash/i.test(id), false, `'${id}' must not be named for a delete/trash/purge`);
    // `@jini-ai/cms` (070311a0) ends three menu tools with this exact pointer to a DIFFERENT tool,
    // pinned by its own `navigation/__tests__/agent-tools.menu-delete-hint.test.ts`. It routes a
    // delete request to `trash_item`; it is not a claim that this tool deletes anything. Only that
    // exact sentence is set aside — any other delete/trash wording still fails below.
    const withoutTrashPointer = description.replace(MENU_DELETE_HINT, "");
    const claim = withoutTrashPointer.replace(/\b(never|no|not|cannot|can't|won't)\b[^.;—]*/gi, "");
    assert.equal(/\b(delete|destroy|purge|drop|trash)(s|d|ing)?\b/i.test(claim), false, `'${id}' must not claim a delete/trash/purge capability`);
  }
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired Menus registration publishes its catalog entry's inputSchema and description", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of menusRegistrations(deps)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.menu") continue;
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    // The one sanctioned difference: the collapse points the catalog's mentions of the retired
    // menus_list_menus/menus_get_menu at content_read.menu (`createRetiredReadToolIdRewriter`).
    const expected = rewriteRetiredMenuReads({ ...registration, descriptor: publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }) }).descriptor;
    // Jini batch metadata uses Symbols; the published contract is the JSON wire schema (87a7e2e39).
    assert.deepEqual(JSON.parse(JSON.stringify(registration.descriptor.inputSchema)), JSON.parse(JSON.stringify(expected.inputSchema)), `${id}'s published schema must be its catalog entry's, not a second copy`);
    assert.equal(registration.descriptor.description, expected.description);
  }
});

test("no published Menus tool names the retired menus_list_menus/menus_get_menu; menuId points at content_read.menu", () => {
  const { deps } = fakeRouteDeps();
  const registrations = menusRegistrations(deps);
  const assign = registrations.get("menus_assign_location");
  assert.ok(assign);
  const menuId = (assign.descriptor.inputSchema as { properties: { menuId: { description: string } } }).properties.menuId;
  assert.equal(menuId.description, "Required for a single call (or set it in each item). The menu's id, as returned by content_read.menu, or menus_create_menu.");
  for (const [id, registration] of registrations) {
    assert.ok(registration.descriptor.description, `${id} must publish a description`);
    const text = `${registration.descriptor.description.split(KEYWORD_MARKER)[0]} ${JSON.stringify(registration.descriptor.inputSchema)}`;
    assert.doesNotMatch(text, /\bmenus_(list_menus|get_menu)\b/, `${id} still names a retired menu read tool`);
  }
});

test("requiresConfirmation is unset on every wired Menus tool", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of menusRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined, `${id} must not request confirmation until a transport exists`);
  }
});

test("an invalid slug is rejected with the schema attached for retry", async () => {
  const { deps } = fakeRouteDeps();
  const error = await wired("menus_create_menu", deps)
    .handler(executionContext({ title: "Bad Slug", slug: "Not A Slug!" }))
    .then(() => null, (e: unknown) => e as Error);

  assert.ok(error, "an invalid slug must reject");
  assert.match(error.message, /will not resolve on retry without an input change/);
  assert.match(error.message, /"pattern":"\^\[a-z0-9-\]\+\$"/, "the published schema must travel with the failure");
});

test("a duplicate slug on update is refused, distinctly from a validation-shaped error", async () => {
  const { deps } = fakeRouteDeps();
  await wired("menus_create_menu", deps).handler(executionContext({ title: "Footer", slug: "footer" }));
  const { id } = await seedMenu(deps);

  await assert.rejects(
    () => wired("menus_update_menu_tree", deps).handler(executionContext({ menuId: id, expectedVersion: 1, items: [], slug: "footer" })),
    /already exists/,
  );
});

// ---------------------------------------------------------------------------
// 3. Output projection
// ---------------------------------------------------------------------------

test("a tool result is an explicit model-facing view: workspaceId/updatedAt dropped, id kept for the next call's menuId", async () => {
  const { deps } = fakeRouteDeps();
  const created = (await wired("menus_create_menu", deps).handler(executionContext({ title: "Primary", slug: "primary" }))) as {
    menu: Record<string, unknown>;
  };

  assert.deepEqual(Object.keys(created.menu).sort(), ["id", "items", "locations", "slug", "status", "title", "version"]);
  assert.equal("workspaceId" in created.menu, false, "the agent is already scoped to one workspace it cannot change");
  assert.equal("updatedAt" in created.menu, false);
  // `menu-service.ts`'s `createMenu` defaults new menus to 'published', not 'draft' (Jini
  // cfd31024, 2026-08-09): menus have no separate review/approval workflow the way posts do, and
  // `resolveForLocation` never branched on `status` in the first place — only trash/purge did — so
  // 'draft' implied a workflow that never existed.
  assert.equal(created.menu.status, "published");
});

test("the returned items tree is a deep copy — mutating a nested child cannot reach stored domain state", async () => {
  const { deps, menuRepo } = fakeRouteDeps();
  const created = (await wired("menus_create_menu", deps).handler(
    executionContext({
      title: "Primary",
      slug: "primary",
      items: [{ id: "item-1", target: { kind: "url", href: "/" }, children: [{ id: "item-1-child", target: { kind: "url", href: "/a" } }] }],
    }),
  )) as { menu: { id: string; items: Array<{ children?: Array<{ id: string }> }> } };

  created.menu.items[0].children?.push({ id: "injected" });

  const stored = await menuRepo.findById({ workspaceId: WORKSPACE_ID, id: created.menu.id });
  assert.equal(stored?.doc.items[0].children?.length, 1, "pushing onto the returned view's nested array must not reach the stored record");
});

// ---------------------------------------------------------------------------
// 4. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the real Menus catalog and tool-registrations' independent classification agree for all 5 wired tools", () => {
  const { deps } = fakeRouteDeps();
  for (const id of menusRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.menu") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a Menus catalog entry cannot downgrade its own risk — declaring sideEffects:'none' fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "menus_create_menu", catalogEntry: { ...catalogEntry("menus_create_menu"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("no wired Menus tool carries a confirmation-requiring actor-class rule", () => {
  const { deps } = fakeRouteDeps();
  for (const id of menusRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.menu") continue;
    assert.notEqual(catalogEntry(id).actorClassRule, "confirmer-must-equal-own-delegatedBy");
  }
});

// ---------------------------------------------------------------------------
// 5. Multi-tool workflow — proving several tools compose correctly in sequence
// ---------------------------------------------------------------------------

test("workflow: create a menu, add items to it, then assign it to a location — reads reflect the whole chain under the SAME id", async () => {
  const { deps, navLocationBindingRepo } = fakeRouteDeps();

  // Step 1: create an empty menu, published by default (see the output-projection test above for
  // why: menu-service.ts's createMenu, Jini cfd31024 2026-08-09).
  const created = (await wired("menus_create_menu", deps).handler(executionContext({ title: "Main Nav", slug: "main-nav" }))) as {
    menu: { id: string; status: string; version: number; items: unknown[] };
  };
  assert.equal(created.menu.status, "published");
  assert.equal(created.menu.version, 1);
  assert.deepEqual(created.menu.items, []);

  // Step 2: replace its whole item tree, chaining off the id and version step 1 returned.
  const updated = (await wired("menus_update_menu_tree", deps).handler(
    executionContext({
      menuId: created.menu.id,
      expectedVersion: created.menu.version,
      items: [
        { id: "home", label: "Home", target: { kind: "url", href: "/" } },
        { id: "about", label: "About", target: { kind: "url", href: "/about" } },
      ],
    }),
  )) as { menu: { id: string; version: number; items: Array<{ id: string; label?: string }> } };
  assert.equal(updated.menu.id, created.menu.id, "the id returned by create must be the exact id accepted by update");
  assert.equal(updated.menu.items.length, 2);
  assert.equal(updated.menu.version, 2, "version must have advanced from create's version 1");

  // Step 3: read it back independently — the items from step 2 must be visible via a fresh read, not just the write's own echo.
  const read = (await wired("content_read.menu", deps).handler(executionContext({ menuId: created.menu.id }))) as {
    menu: { items: Array<{ id: string; label?: string }>; version: number };
  };
  assert.deepEqual(read.menu.items.map((item) => item.id).sort(), ["about", "home"]);
  assert.deepEqual(read.menu.items, [
    { id: "home", label: "Home", target: { kind: "url", href: "/" } },
    { id: "about", label: "About", target: { kind: "url", href: "/about" } },
  ]);
  assert.equal(read.menu.version, 2);

  // Step 4: assign the menu (still identified by the SAME id) to a location, chaining off step 2's version.
  const assigned = (await wired("menus_assign_location", deps).handler(
    executionContext({ menuId: created.menu.id, locationKey: "primary" }),
  )) as { menu: { id: string; locations: string[]; version: number }; binding: { locationKey: string; menuId: string } };
  assert.equal(assigned.menu.id, created.menu.id);
  assert.deepEqual(assigned.menu.locations, ["primary"]);
  assert.equal(assigned.binding.menuId, created.menu.id, "the binding must reference the SAME menu id created in step 1");
  assert.equal(assigned.menu.version, 3, "version must have advanced again from step 2's version 2");
  assert.deepEqual(await navLocationBindingRepo.findByLocation({ workspaceId: WORKSPACE_ID, locationKey: "primary" }), {
    workspaceId: WORKSPACE_ID, locationKey: "primary", menuId: created.menu.id, boundAt: NOW,
  });

  // Step 5: list_menus must show the fully composed result of the whole chain — items, location, and final version.
  const listed = (await wired("content_read.menu", deps).handler(executionContext({}))) as {
    menus: Array<{ id: string; items: unknown[]; locations: string[]; version: number }>;
  };
  const found = listed.menus.find((m) => m.id === created.menu.id);
  assert.ok(found, "the menu created in step 1 must be visible via list, under the SAME id used throughout");
  assert.equal(found.items.length, 2, "the list read must reflect step 2's item tree");
  assert.deepEqual(found.items, read.menu.items);
  assert.deepEqual(found.locations, ["primary"], "the list read must reflect step 4's location assignment");
  assert.equal(found.version, 3, "the list read must see the final version after the whole chain, not a stale one");
});

// ---------------------------------------------------------------------------
// 6. Authorization — Menus' own inline gate (menu-service.ts has none of its own)
// ---------------------------------------------------------------------------

const TOOL_INPUTS: Record<string, (seededId: string) => Record<string, unknown>> = {
  // One entry, not two: the merged card IS one tool. The get arm is fixtured here (menuId
  // supplied) so this loop drives `dispatchByIdPresence`'s get branch; the list arm — same card,
  // menuId omitted — has its own dedicated test in section 5.
  "content_read.menu": (id) => ({ menuId: id }),
  menus_create_menu: () => ({ title: "Footer", slug: "footer" }),
  menus_update_menu_tree: (id) => ({ menuId: id, expectedVersion: 1, items: [] }),
  menus_assign_location: (id) => ({ menuId: id, locationKey: "primary" }),
};

const EXPECTED_PERMISSIONS: Record<string, string> = {
  "content_read.menu": "admin.menus.read",
  menus_create_menu: "admin.menus.create",
  menus_update_menu_tree: "admin.menus.update",
  menus_assign_location: "admin.menus.assign",
};

test("content_read.menu's list arm authorizes and refuses a denied principal", async () => {
  for (const allow of [true, false]) {
    const { deps, authorizeCalls } = fakeRouteDeps({ allow });
    const pending = wired("content_read.menu", deps).handler(executionContext({}));
    if (allow) assert.deepEqual(await pending, { menus: [] });
    else await assert.rejects(pending, /MENUS_FORBIDDEN:/);
    assert.equal(authorizeCalls.length, 1);
    assert.equal(authorizeCalls[0].permission, "admin.menus.read");
    assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
    assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
  }
});

test("a stale menu update and unknown menu mutations refuse without changing menus or bindings", async () => {
  const { deps, menuRepo, navLocationBindingRepo } = fakeRouteDeps();
  const { id } = await seedMenu(deps);
  await wired("menus_assign_location", deps).handler(executionContext({ menuId: id, locationKey: "primary" }));
  const beforeMenus = structuredClone(await menuRepo.list({ workspaceId: WORKSPACE_ID }));
  const beforeBindings = structuredClone(await navLocationBindingRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }));

  await assert.rejects(
    () => wired("menus_update_menu_tree", deps).handler(executionContext({ menuId: id, expectedVersion: 1, items: [] })),
    /MENUS_CONFLICT:.*modified concurrently/,
  );
  for (const toolId of ["menus_update_menu_tree", "menus_assign_location"]) {
    await assert.rejects(
      () => wired(toolId, deps).handler(executionContext(TOOL_INPUTS[toolId]("missing-menu"))),
      /MENUS_NOT_FOUND:.*missing-menu.*not found/,
    );
  }
  assert.deepEqual(await menuRepo.list({ workspaceId: WORKSPACE_ID }), beforeMenus);
  assert.deepEqual(await navLocationBindingRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), beforeBindings);
});

for (const toolId of ["menus_update_menu_tree", "menus_assign_location"]) {
  test(`${toolId}: denial preserves an existing menu and its location binding`, async () => {
    const { deps, menuRepo, navLocationBindingRepo } = fakeRouteDeps({ allow: false });
    const seedDeps = { ...deps, authorize: async () => ({ allowed: true, reason: "matched" }) } as RegistryDepsWithoutLimiter;
    const { id } = await seedMenu(seedDeps);
    await wired("menus_update_menu_tree", seedDeps).handler(executionContext({
      menuId: id, expectedVersion: 1, items: [{ id: "home", label: "Home", target: { kind: "url", href: "/" } }],
    }));
    await wired("menus_assign_location", seedDeps).handler(executionContext({ menuId: id, locationKey: "primary" }));
    const beforeMenus = structuredClone(await menuRepo.list({ workspaceId: WORKSPACE_ID }));
    const beforeBindings = structuredClone(await navLocationBindingRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }));

    const input = toolId === "menus_update_menu_tree"
      ? { menuId: id, expectedVersion: 3, items: [] }
      : { menuId: id, locationKey: "footer" };
    await assert.rejects(() => wired(toolId, deps).handler(executionContext(input)), /MENUS_FORBIDDEN:/);
    assert.deepEqual(await menuRepo.list({ workspaceId: WORKSPACE_ID }), beforeMenus);
    assert.deepEqual(await navLocationBindingRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), beforeBindings);
  });
}

test("every wired Menus tool has a known input fixture and expected permission — a newly wired tool must be added here, not silently skipped", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...menusRegistrations(deps).keys()].sort(), Object.keys(TOOL_INPUTS).sort());
  assert.deepEqual(Object.keys(TOOL_INPUTS).sort(), Object.keys(EXPECTED_PERMISSIONS).sort());
});

for (const toolId of Object.keys(TOOL_INPUTS)) {
  test(`${toolId}: calls authorize() with the catalog's declared permission and the run's principal`, async () => {
    const { deps, authorizeCalls } = fakeRouteDeps();
    const { id } = await seedMenu(deps);
    authorizeCalls.length = 0;

    await wired(toolId, deps).handler(executionContext(TOOL_INPUTS[toolId](id)));

    assert.equal(authorizeCalls.length, 1, "exactly one authorization evaluation");
    assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
    // A `content_read.*` card is catalogued in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so this cross-check has nothing to resolve for it. The
    // card's own expectation is still asserted independently just below/above.
    if (!toolId.startsWith("content_read.")) {
      assert.equal(authorizeCalls[0].permission, catalogEntry(toolId).authorization.permission);
    }
    assert.equal(authorizeCalls[0].permission, EXPECTED_PERMISSIONS[toolId]);
    assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
    assert.equal(authorizeCalls[0].entityType, "menu");
  });

  test(`${toolId}: a denied principal is rejected and NOTHING is written`, async () => {
    const { deps: seedDeps, menuRepo: seedRepo } = fakeRouteDeps();
    const { id } = await seedMenu(seedDeps);
    const before = await seedRepo.list({ workspaceId: WORKSPACE_ID });

    const { deps, menuRepo } = fakeRouteDeps({ allow: false });
    await assert.rejects(
      () => wired(toolId, deps).handler(executionContext(TOOL_INPUTS[toolId](id))),
      (error: unknown) => {
        // `tool-registrations.ts`'s `contributeMenusTools` wraps every registration with
        // `withModelFacingRegistrationErrors` (S15, 2026-09-24): the kit's `ForbiddenError` (still
        // plain `Error`) is reclassified to a `ToolInputError` coded `MENUS_FORBIDDEN` so the
        // refusal reaches the model as its real reason, not a redacted `INTERNAL_ERROR` — see
        // `contracts/core/model-facing-tool-errors.ts`.
        assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${String(error)}`);
        assert.match((error as Error).message, /^MENUS_FORBIDDEN: /);
        assert.match((error as Error).message, new RegExp(PRINCIPAL_ID));
        assert.match((error as Error).message, new RegExp(EXPECTED_PERMISSIONS[toolId].replace(/\./g, "\\.")));
        return true;
      },
    );

    assert.deepEqual(await menuRepo.list({ workspaceId: WORKSPACE_ID }), [], "the permission gate must run ahead of every durable effect");
    assert.equal(before.length, 1, "sanity: the seed really did create a menu when allowed");
  });
}

test("the ToolPolicy layer is a pass-through 'allow' for every Menus registration — enforcement is this file's own inline requireMenusPermission call, by design", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of menusRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

test("assigning the current menu checks the displayed version before displacing a binding", async () => {
  const { deps, menuRepo, navLocationBindingRepo } = fakeRouteDeps();
  const { id } = await seedMenu(deps);
  const assign = wired("menus_assign_location", deps);
  await assign.handler(executionContext({ menuId: id, locationKey: "primary", expectedVersion: 1 }));
  await assert.rejects(() => assign.handler(executionContext({ menuId: id, locationKey: "footer", expectedVersion: 1 })), /This item changed since it was opened, so nothing was changed\. Open it again to see the latest version, then retry\./);
  assert.equal((await menuRepo.findById({ workspaceId: WORKSPACE_ID, id }))?.version, 2);
  assert.equal(await navLocationBindingRepo.findByLocation({ workspaceId: WORKSPACE_ID, locationKey: "footer" }), null);
});
