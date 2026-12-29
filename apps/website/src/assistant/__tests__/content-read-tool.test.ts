import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
/**
 * @file Contract tests for `assistant/content-read-tool.ts` — the 2026-09-08 `content_read`
 * collapse (Option A / arm D1 of `ADS-memory/reports/2026-09-08-parent-tool-read-eval.md`).
 *
 * Two properties are pinned here, both of which shipped with no test of their own:
 *
 * 1. **The collapse itself.** The real production composition publishes 32
 *    `content_read.<resource>` cards and NONE of the 41 Tier-1 read tools they replace. Every
 *    per-domain suite asserts its own one or two ids; nothing asserted the whole set, so a card
 *    silently dropping out of `CONTENT_READ_CARDS` would have shown up only as one domain's
 *    "expected '<id>' to be wired" — or, for a card whose domain suite does not cover it, as
 *    nothing at all.
 *
 * 2. **`buildAssistantToolRegistrations`'s `includeContentReadCollapse` test seam.** That option
 *    has no production caller by design — both composition roots leave it at its default — so it
 *    reads exactly like dead code, and a reviewer removing it would break
 *    `development/evals/tool-search-parent-tool-read.eval.ts`'s ability to reconstruct the
 *    PRE-collapse catalog. Losing it does not fail the eval loudly: the eval's "baseline" arm would
 *    quietly become the already-collapsed catalog and go on reporting a number, comparing the
 *    shipped thing against itself. A doc comment cannot prevent that; the test below can, because
 *    deleting the option makes this file stop compiling and the assertions below go red.
 */
import { createContributionRegistry, createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import { createRouteDeps } from "../../server/runtime/composition/app.js";
import { installFirstPartyToolContributors } from "../../server/runtime/composition/tool-catalog-manifest.js";
import { RETIRED_READ_TOOL_TO_CARD, currentToolIdFor } from "../content-read-tool.js";
import { KEYWORD_MARKER, toolSearchKeywords } from "../tool-search-keywords.js";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};
installFirstPartyToolContributors({ contributions });

/** The Tier-1 read tools represented by the shipped content_read cards. */
const RETIRED_TIER1_IDS: readonly string[] = [
  "backup_list_restore_points",
  "collections_content_type_list",
  "collections_entry_list",
  "comments_get_comment",
  "comments_list_moderation_queue",
  "content_post_get",
  "content_post_list",
  "custom_credential_list",
  "database_list_pending_migrations",
  "database_list_restore_points",
  "external_mcp_list",
  "forms_list_definitions",
  "identity_policy_list",
  "identity_role_list",
  "identity_user_list",
  "media_list_assets",
  "members_get_by_id",
  "members_list",
  "menus_get_menu",
  "menus_list_menus",
  "newsletter_get_campaign",
  "newsletter_list_campaigns",
  "newsletter_list_lists",
  "plugins_list",
  "redirects_get",
  "redirects_list",
  "seo_get_entry_meta",
  "settings_list_definitions",
  "sites_get_site",
  "sites_list",
  "taxonomy_get_term",
  "taxonomy_list",
  "theme_list",
  "theme_list_page_publications",
  "webhooks_list_subscriptions",
  "widgets_get_instance",
  "widgets_get_region",
  "widgets_list_instances",
  "widgets_list_regions",
  "workspace_get",
  "workspace_list",
];

/** The 32 cards those 41 collapse into, by the eval's mechanical `resourceKeyOf` rule (strip the
 *  `list`/`get`/`by`/`id` verb tokens, singularize, dedupe): 9 of them merge a `_get`/`_list` pair
 *  over one resource, 41 - 9 = 32. */
const EXPECTED_CARD_IDS: readonly string[] = [
  "content_read.backup_restore_point",
  "content_read.collection_content_type",
  "content_read.collection_entry",
  "content_read.comment",
  "content_read.comment_moderation_queue",
  "content_read.content_post",
  "content_read.custom_credential",
  "content_read.database_pending_migration",
  "content_read.database_restore_point",
  "content_read.external_mcp",
  "content_read.form_definition",
  "content_read.identity_policy",
  "content_read.identity_role",
  "content_read.identity_user",
  "content_read.media_asset",
  "content_read.member",
  "content_read.menu",
  "content_read.newsletter_campaign",
  "content_read.newsletter_list",
  "content_read.plugin",
  "content_read.redirect",
  "content_read.seo_entry_meta",
  "content_read.setting_definition",
  "content_read.site",
  "content_read.term",
  "content_read.taxonomy",
  "content_read.theme",
  "content_read.theme_page_publication",
  "content_read.webhook_subscription",
  "content_read.widget_instance",
  "content_read.widget_region",
  "content_read.workspace",
];

function idsOf(options?: { readonly includeContentReadCollapse?: boolean }): Set<string> {
  return new Set(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: createRouteDeps() }), { surfaces: undefined, options: { contributions, ...options } }).map((r) => r.descriptor.id));
}

test("the real composition publishes exactly the 32 content_read cards", () => {
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: createRouteDeps() }), { surfaces: undefined, options: { contributions } });
  const cards = registrations.filter(tool => tool.descriptor.id.startsWith("content_read."));
  assert.deepEqual(cards.map(tool => tool.descriptor.id).sort(), [...EXPECTED_CARD_IDS].sort());
  assert.ok(!registrations.some(tool => tool.descriptor.id === "content_read"));
  for (const { descriptor } of cards) {
    assert.ok(descriptor.description?.startsWith(`${descriptor.id}: `));
    assert.ok(descriptor.description?.includes("content_read is a namespace, not a tool"));
  }
});

test("content_read.menu publishes optional canonical id and documents its legacy selector", () => {
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: createRouteDeps() }), { surfaces: undefined, options: { contributions } });
  const menu = registrations.find((registration) => registration.descriptor.id === "content_read.menu");
  assert.ok(menu);
  const schema = menu.descriptor.inputSchema as { required?: string[]; properties: Record<string, { description?: string }> };
  assert.ok(Object.hasOwn(schema.properties, "id"));
  assert.ok(!Object.hasOwn(schema.properties, "menuId"));
  assert.ok(!schema.required?.includes("id"));
  assert.match(schema.properties.id?.description ?? "", /Omit to list instead of fetching a single item\.$/);
  assert.ok(menu.descriptor.description?.split(KEYWORD_MARKER)[0]?.includes("legacy 'menuId' (accepted for 90 days from release)"));
});

test("the execution gate accepts canonical and legacy menu selectors and rejects conflicts before reading", async () => {
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: createRouteDeps() }), { surfaces: undefined, options: { contributions } });
  const menu = registrations.find((registration) => registration.descriptor.id === "content_read.menu");
  assert.ok(menu);
  const inputs: unknown[] = [];
  const registry = createToolRegistry({});
  registry.register({ ...menu, handler: async (ctx) => { inputs.push(ctx.input); return { menu: { id: "m-1" } }; } });
  const executor = createToolExecutor({ registry });
  const execute = (input: unknown) => executor.execute({
    principal: { id: "owner" }, run: { id: "menu-input-regression" }, toolId: "content_read.menu", input,
  });
  for (const input of [{ id: "m-1" }, { menuId: "m-1" }, { id: "m-1", menuId: "m-1" }, { menuId: "m-1", id: "m-1" }]) {
    const result = await execute(input);
    assert.equal(result.status, "completed");
  }
  assert.deepEqual(inputs, [{ id: "m-1" }, { id: "m-1" }, { id: "m-1" }, { id: "m-1" }]);
  for (const input of [{ id: "m-1", menuId: "m-2" }, { menuId: "m-2", id: "m-1" }]) {
    const result = await execute(input);
    assert.equal(result.status, "failed");
    assert.equal(result.errorKind, "validation");
    const [first, second] = Object.keys(input);
    assert.equal(result.error, `Conflicting inputs '${first}' and '${second}' both name 'id'. Send only 'id'.`);
  }
  assert.equal(inputs.length, 4);
});

test("canonical selector guidance covers get-only and list-lookup cards without changing canonical-id cards", () => {
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: createRouteDeps() }), { surfaces: undefined, options: { contributions } });
  for (const [resource, idProperty] of [["comment", "commentId"], ["theme", "themeId"]]) {
    const registration = registrations.find((entry) => entry.descriptor.id === `content_read.${resource}`);
    assert.ok(registration);
    const schema = registration.descriptor.inputSchema as { required: string[]; properties: Record<string, { description?: string }> };
    assert.ok(schema.properties.id);
    assert.ok(!schema.properties[idProperty]);
    assert.ok(registration.descriptor.description?.split(KEYWORD_MARKER)[0]?.includes(`legacy '${idProperty}'`));
    assert.ok(!registration.descriptor.description?.includes("use this name, not 'id'"));
  }
  const redirect = registrations.find((entry) => entry.descriptor.id === "content_read.redirect");
  assert.ok(redirect);
  assert.ok(!redirect.descriptor.description?.includes("legacy 'id'"));
});

test("the widget region card says its id is the region key, not the listed area id", () => {
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: createRouteDeps() }), { surfaces: undefined, options: { contributions } });
  const region = registrations.find((entry) => entry.descriptor.id === "content_read.widget_region");
  assert.ok(region, "the content read tool exposes a region lookup");
  assert.ok(region.descriptor.description?.split(KEYWORD_MARKER)[0]?.includes("Pass the listed regionKey, not areaEntryId"), "the region lookup description tells the caller which key to pass");
});

test("not one of the 41 retired Tier-1 read ids survives into the collapsed catalog", () => {
  const ids = idsOf();
  const survivors = RETIRED_TIER1_IDS.filter((id) => ids.has(id));
  assert.deepEqual(survivors, [], "a retired id still resolving means some card failed to replace its member");
});

test("the collapse is a net -9: 41 member tools become 32 cards, and nothing else changes count", () => {
  const collapsed = idsOf();
  const raw = idsOf({ includeContentReadCollapse: false });
  assert.equal(raw.size - collapsed.size, RETIRED_TIER1_IDS.length - EXPECTED_CARD_IDS.length);
  assert.equal(raw.size - collapsed.size, 9);
});

test("includeContentReadCollapse:false reconstructs the true PRE-collapse catalog — the eval's baseline depends on it", () => {
  const raw = idsOf({ includeContentReadCollapse: false });

  // Every retired member is back...
  const missing = RETIRED_TIER1_IDS.filter((id) => !raw.has(id));
  assert.deepEqual(missing, [], "the pre-collapse arm must contain every one of the 41 original read tools");

  // ...and no card is present, which is the half that actually matters: if this option were removed
  // (or silently ignored), the eval's "baseline" would be the collapsed catalog and would compare
  // the shipped design against itself while still printing a plausible number.
  const leakedCards = [...raw].filter((id) => id.startsWith("content_read."));
  assert.deepEqual(leakedCards, [], "the pre-collapse arm must contain NO content_read card");
});

test("RETIRED_READ_TOOL_TO_CARD is the single authority, and covers every retired id exactly once", () => {
  assert.deepEqual([...RETIRED_READ_TOOL_TO_CARD.keys()].sort(), [...RETIRED_TIER1_IDS].sort());
  assert.deepEqual([...new Set(RETIRED_READ_TOOL_TO_CARD.values())].sort(), [...EXPECTED_CARD_IDS].sort());
  assert.equal(currentToolIdFor({ toolId: "sites_list" }), "content_read.site", "site eval ground truth maps to the published card");
  assert.equal(currentToolIdFor({ toolId: "members_get_by_id" }), "content_read.member");
  assert.equal(currentToolIdFor({ toolId: "members_list" }), "content_read.member", "both members of a merged pair resolve to the one card");
  assert.equal(currentToolIdFor({ toolId: "content_read.content_region" }), "content_read.widget_region");
  assert.equal(currentToolIdFor({ toolId: "content_read.form" }), "content_read.form_definition");
  assert.equal(currentToolIdFor({ toolId: "content_post_search" }), "content_post_search", "a tool the collapse never touched passes through unchanged");
});

test("every retired member's SEARCH VOCABULARY survives into its card's indexed description", () => {
  // The property the measured retrieval parity actually rests on, and the one most likely to be
  // destroyed by a well-meant cleanup. `TOOL_SEARCH_KEYWORDS`/`DOC2QUERY` are keyed by the MEMBER id
  // (`workspace_get`, not `content_read.workspace`) BY DESIGN: `cardDescription` folds each member's
  // own vocabulary into the card's indexed text through that key. Those keys look like stranded
  // references to a retired id — they are the opposite, and re-keying them onto the card ids would
  // silently drop every one of these words from the FTS index with no error anywhere.
  const byId = new Map(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: createRouteDeps() }), { surfaces: undefined, options: { contributions } }).map((r) => [r.descriptor.id, r]));

  const checked: string[] = [];
  for (const [memberId, cardId] of RETIRED_READ_TOOL_TO_CARD) {
    const keywords = toolSearchKeywords({})[memberId];
    if (!keywords) continue;
    const description = byId.get(cardId)?.descriptor.description ?? "";
    for (const term of keywords.split(/\s+/).filter(Boolean)) {
      assert.ok(
        description.includes(term),
        `'${memberId}' contributes the search term '${term}', but '${cardId}' does not carry it — its vocabulary was dropped from the index`,
      );
    }
    checked.push(memberId);
  }
  assert.ok(checked.length >= 30, `expected nearly every retired id to contribute keywords, got ${checked.length}`);
});
