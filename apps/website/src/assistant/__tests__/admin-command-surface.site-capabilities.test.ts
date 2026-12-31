import { createContributionRegistry } from "@jini-ai/core";
import { getEffective, InMemorySettingsRepo } from "@jini-ai/core/settings";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import { createAdminCommandSurface, type AdminCommandSurfaceDeps } from "../admin-command-surface.js";

import { installFirstPartyToolContributors } from "../../server/runtime/composition/tool-catalog-manifest.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

/**
 * @file The BYOK composition root's half of `site_describe_capabilities`' registry wiring. Run through
 * `execute_delegated_tool`, its `tools` section must come back `ok` and list exactly what this
 * surface's own `describe_tool` resolves — the property that makes it an overview of the one catalog
 * rather than a second one. The daemon's half is
 * `server/inbound/assistant/__tests__/agent-daemon-server.site-capabilities-registry-wiring.unit.test.ts`.
 */

// `createAdminCommandSurface` is called directly (not through `createAssistantByokModule`, which installs
// first-party contributors itself), so this file must install them — see `admin-command-surface.test.ts`.
contributions.contributors.clear({});
installFirstPartyToolContributors({ contributions });

const PRINCIPAL = { id: "principal-site-capabilities" };
const RUN = { id: "run-site-capabilities" };

/** Same wide-enough-to-build fake `admin-command-surface.test.ts` uses; `authorize` allows everything. */
function fakeRouteDeps(): AdminCommandSurfaceDeps {
  const deps = {
    workspaceId: "ws-site-capabilities",
    settingsRepo: new InMemorySettingsRepo(),
    settingsUiTabsReady: Promise.resolve(),
    getEffective,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => "2026-09-15T00:00:00.000Z" },
    idGen: { newId: () => "id-1" },
    authorize: async () => ({ allowed: true, reason: "matched" }),
    contentTypeRepo: {
      save: async () => {},
      appendRevision: async () => {},
      findByKey: async () => null,
      listByWorkspace: async () => [],
      transaction: async <T>(fn: () => Promise<T>) => fn(),
    },
    contentTypeIndexProvisioner: {
      provisionIndexesForNewContentType: async () => {},
      applyFieldIndexTransitions: async () => {},
      tearDownAllIndexesForContentType: async () => {},
    },
    outbox: { enqueue: async () => {} },
    // Catalog construction binds the SEO host port; these cases never execute SEO.
    seoDeps: { dispatch: async () => { throw new Error("SEO is outside this fixture"); } },
  };
  return deps as unknown as AdminCommandSurfaceDeps;
}

// The host registry still owns these commands. The BYOK principal in this
// fixture has no local-owner discovery port and no signed-in admin session.
const BYOK_HIDDEN_IDS = new Set(["settings.local_access.get", "settings.local_access.set",
  "identity_api_key_list", "identity_api_key_revoke", "identity_api_key_create_principal", "identity_policy_add_permission"]);

/** Legacy ids another registered tool claims as a search alias (`metadata.search.aliases`). Jini lists
 *  only the consolidated tool in the catalog overview; the alias stays live for describe and calls. */
function foldedAliasIds(surface: ReturnType<typeof createAdminCommandSurface>): Set<string> {
  const descriptors = surface.registry.list({});
  const registered = new Set(descriptors.map(({ id }) => id));
  const aliases = descriptors.flatMap(({ metadata }) => (metadata as { search?: { aliases?: string[] } } | undefined)?.search?.aliases ?? []);
  return new Set(aliases.filter(id => registered.has(id)));
}

function expectedByokToolIds(surface: ReturnType<typeof createAdminCommandSurface>): string[] {
  const registered = surface.registry.list({}).map(({ id }) => id);
  for (const id of BYOK_HIDDEN_IDS) assert.ok(registered.includes(id), id);
  const folded = foldedAliasIds(surface);
  return registered.filter(id => !BYOK_HIDDEN_IDS.has(id) && !folded.has(id)).sort();
}

interface ToolsSection {
  status: string;
  reason?: string;
  data?: { total: number; domains: { domain: string; tools: { id: string }[] }[] };
}

async function describeCapabilitiesTools(surface: ReturnType<typeof createAdminCommandSurface>): Promise<ToolsSection> {
  const result = await surface.executeTool({ principal: PRINCIPAL, run: RUN, call: {
    name: "execute_delegated_tool",
    input: { toolId: "site_describe_capabilities", input: { sections: ["tools"] } },
  } });
  if (typeof result.content !== "string") assert.fail("expected a text tool result, got content blocks");
  assert.notEqual(result.isError, true, result.content);
  const parsed = JSON.parse(result.content) as { sections: { tools: ToolsSection } };
  return parsed.sections.tools;
}

test("BYOK: site_describe_capabilities lists every tool this surface's describe_tool resolves, and only those", async () => {
  const surface = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions });
  const tools = await describeCapabilitiesTools(surface);

  assert.equal(tools.status, "ok", `tools section was ${tools.status}/${tools.reason ?? ""} — the surface did not wire its registry reader`);
  const ids = (tools.data?.domains ?? []).flatMap((domain) => domain.tools.map((tool) => tool.id));
  assert.equal(ids.length, tools.data?.total);
  assert.ok(ids.includes("site_describe_capabilities"), "the tool must see itself in the registry it reads");
  // The whole registry, not just ids that resolve: a reader bound to a subset of it passes every
  // other assertion in this test.
  assert.deepEqual([...ids].sort(), expectedByokToolIds(surface));

  for (const id of ids) {
    const described = await surface.executeTool({ principal: PRINCIPAL, run: RUN, call: { name: "describe_tool", input: { id } } });
    assert.notEqual(described.isError, true, `site_describe_capabilities listed '${id}' but describe_tool cannot resolve it`);
  }
  for (const id of BYOK_HIDDEN_IDS) {
    const described = await surface.executeTool({ principal: PRINCIPAL, run: RUN, call: { name: "describe_tool", input: { id } } });
    assert.equal(described.isError, true, `BYOK must hide '${id}' from this principal`);
  }
  // A folded alias leaves the overview only: callers still using the old id can describe and call it.
  const folded = foldedAliasIds(surface);
  assert.ok(folded.has("comments_approve_comment") && folded.has("taxonomy_assign_terms"), "the consolidated tools still claim their old ids");
  for (const id of folded) {
    const described = await surface.executeTool({ principal: PRINCIPAL, run: RUN, call: { name: "describe_tool", input: { id } } });
    assert.notEqual(described.isError, true, `the folded alias '${id}' must still resolve`);
  }
});

test("BYOK: a caller-supplied listCatalogTools cannot replace the surface's own registry reader", async () => {
  const deps = { ...fakeRouteDeps(), listCatalogTools: () => [] } as unknown as AdminCommandSurfaceDeps;
  const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { contributions });
  const tools = await describeCapabilitiesTools(surface);

  assert.equal(tools.status, "ok");
  assert.equal(
    tools.data?.total,
    expectedByokToolIds(surface).length,
    "the surface must read its own registry, not a reader smuggled in through routeDeps",
  );
});
