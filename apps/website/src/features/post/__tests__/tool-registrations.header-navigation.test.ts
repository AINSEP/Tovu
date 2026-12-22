import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { capabilityCard as themes } from "#src/features/theme/capability-card";
import { InMemoryPostRepo } from "../repo.memory.js";
import { postAgentToolCatalog } from "#src/features/post/post-catalog-host";
import { buildPostRegistrations } from "../tool-registrations.js";
import { PAGE_HEADER_NAVIGATION } from "../post-tool-view-deps.js";
import { type PostToolDeps } from "../tool-registrations.js";

/**
 * @file Demo 2026-11-02: after creating pages the chat's final summary named header links ("Menu",
 * "Visit", …) that the live header did not show. The theme header renders the site MENU (the
 * `menu-header-nav` marker in the starter's nav partial), not the page list, and nothing the model
 * saw said so. A created page's result now says where header links come from, and the guidance names
 * the menu tools that change them.
 */

function registrations(): Map<string, ToolRegistration> {
  let counter = 0;
  const deps = {
    workspaceId: "ws-header-nav", clock: { nowMs: () => Date.parse("2026-11-02T00:00:00.000Z") },
    idGen: { newId: () => `id-${++counter}` }, changeSets: new InMemoryChangeSetRepo(),
    outbox: new InMemoryOutbox(), bus: new InMemoryEventBus(), postRepo: new InMemoryPostRepo({}),
    authorize: async () => ({ allowed: true, reason: "matched" }),
  } as unknown as PostToolDeps;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  return new Map(buildPostRegistrations(deps, { surfaceExchanges }).map((r) => [r.descriptor.id, r]));
}

async function create(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const registration = registrations().get("content_post_create");
  assert.ok(registration);
  const ctx: ToolExecutionContext = { executionId: "exec-1", principal: { id: "owner" }, run: { id: "run-1" }, input, signal: new AbortController().signal };
  return await registration.handler(ctx) as Record<string, unknown>;
}

test("a created page's result says the header shows the site menu, not the page, and names the menu tools", async () => {
  const result = await create({ kind: "page", title: "Visit", status: "published" });
  assert.equal(result.headerNavigation, PAGE_HEADER_NAVIGATION);
  assert.match(PAGE_HEADER_NAVIGATION, /header shows the site menu/);
  assert.match(String(result.headerNavigation), /Read the rendered menu’s record with content_read\.menu/, "the create result names the current menu card");
  assert.doesNotMatch(String(result.headerNavigation), /menus_list_menus/, "the create result never cites a retired tool");
  assert.match(PAGE_HEADER_NAVIGATION, /menus_update_menu_tree/);
});

test("a created post carries no header note: posts are listed by the theme, not linked from the header", async () => {
  const result = await create({ title: "Hello" });
  assert.equal("headerNavigation" in result, false);
});

test("the create description and the Themes guide topic say navigation changes through the menu tools", () => {
  const description = postAgentToolCatalog.find((tool) => tool.name === "content_post_create")?.description ?? "";
  // Jini 0.7.4x sectioned wording: creating an entry leaves the menu alone, and the same line names
  // the current menu card and the menu writer.
  assert.match(description, /\nSide effects: [^\n]*The site menu changes only if you update it separately\./);
  assert.match(description, /menus_update_menu_tree/, "the descriptor names the menu writer");
  assert.match(description, /Read it with content_read\.menu and add the link with menus_update_menu_tree\./, "the descriptor names the current menu card");
  assert.match(themes.explanation, /header and footer render the site menus/);
  assert.match(themes.explanation, /menus_update_menu_tree/);
});

test("W9 single-entry reads direct browsing to the assembled content card", () => {
  const reader = postAgentToolCatalog.find(tool => tool.name === "content_post_get");
  assert.ok(reader, "the underlying single-entry reader remains declared");
  assert.match(reader.description, /\nArguments: Get the id from content_read\.content_post or content_post_search\./, "browsing uses the listing card");
  assert.doesNotMatch(reader.description, /this same tool WITHOUT an id/, "a required-id tool never advertises an ID-less call");
});
