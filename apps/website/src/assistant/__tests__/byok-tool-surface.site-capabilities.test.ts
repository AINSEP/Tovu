import { createContributionRegistry } from "@jini-ai/core";
import { getEffective, InMemorySettingsRepo } from "@jini-ai/core/settings";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import { createByokToolSurface, type ByokToolSurfaceDeps } from "../byok-tool-surface.js";
import { runWithDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { summarizeToolDescription } from "@jini-ai/cms/site-inspection/site-capabilities";
import { FRONTEND_CONTROL_CAPABILITIES } from "../frontend-control-capabilities.js";
import { createChatSettingsGetRegistration } from "@jini-ai/daemon/chat-settings";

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

// `createByokToolSurface` is called directly (not through `createAssistantByokModule`, which installs
// first-party contributors itself), so this file must install them — see `byok-tool-surface.test.ts`.
contributions.contributors.clear({});
installFirstPartyToolContributors({ contributions });

const PRINCIPAL = { id: "principal-site-capabilities" };
const RUN = { id: "run-site-capabilities" };

/** Same wide-enough-to-build fake `byok-tool-surface.test.ts` uses; `authorize` allows everything. */
function fakeRouteDeps(): ByokToolSurfaceDeps {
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
  return deps as unknown as ByokToolSurfaceDeps;
}

interface ToolsSection {
  status: string;
  reason?: string;
  data?: { total: number; domains: { domain: string; tools: { id: string; summary: string }[] }[] };
}

async function describeCapabilitiesTools(surface: ReturnType<typeof createByokToolSurface>): Promise<ToolsSection> {
  const result = await surface.executeMetaTool({ principal: PRINCIPAL, run: RUN, call: {
    name: "execute_delegated_tool",
    input: { toolId: "site_describe_capabilities", input: { sections: ["tools"] } },
  } });
  if (typeof result.content !== "string") assert.fail("expected a text tool result, got content blocks");
  assert.notEqual(result.isError, true, result.content);
  const parsed = JSON.parse(result.content) as { sections: { tools: ToolsSection } };
  return parsed.sections.tools;
}

test("BYOK: site_describe_capabilities lists every tool this surface's describe_tool resolves, and only those", async () => {
  const surface = createByokToolSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions });
  const tools = await describeCapabilitiesTools(surface);

  assert.equal(tools.status, "ok", `tools section was ${tools.status}/${tools.reason ?? ""} — the surface did not wire its registry reader`);
  const ids = (tools.data?.domains ?? []).flatMap((domain) => domain.tools.map((tool) => tool.id));
  assert.equal(ids.length, tools.data?.total);
  assert.ok(ids.includes("site_describe_capabilities"), "the tool must see itself in the registry it reads");
  // The whole registry, not just ids that resolve: a reader bound to a subset of it passes every
  // other assertion in this test.
  assert.deepEqual([...ids].sort(), surface.registry.list({}).map((descriptor) => descriptor.id).sort());

  for (const id of ids) {
    const described = await surface.executeMetaTool({ principal: PRINCIPAL, run: RUN, call: { name: "describe_tool", input: { id } } });
    assert.notEqual(described.isError, true, `site_describe_capabilities listed '${id}' but describe_tool cannot resolve it`);
  }
});

test("BYOK: a caller-supplied listCatalogTools cannot replace the surface's own registry reader", async () => {
  const deps = { ...fakeRouteDeps(), listCatalogTools: () => [] } as unknown as ByokToolSurfaceDeps;
  const surface = createByokToolSurface(Object.assign(deps, { reporter: testToolReporter() }), { contributions });
  const tools = await describeCapabilitiesTools(surface);

  assert.equal(tools.status, "ok");
  assert.equal(
    tools.data?.total,
    surface.registry.list({}).length,
    "the surface must read its own registry, not a reader smuggled in through routeDeps",
  );
});

test("daemon browser actions retain their manifest purposes in the site's capability overview", async () => {
  const surface = createByokToolSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, installExtensions: false });
  const localToolIds = FRONTEND_CONTROL_CAPABILITIES.map(capability => capability.id);
  const tools = await runWithDaemonCallContext({ context: { localToolIds }, fn: () => describeCapabilitiesTools(surface) });
  assert.equal(tools.status, "ok");
  const rows = tools.data!.domains.flatMap(domain => domain.tools);
  for (const capability of FRONTEND_CONTROL_CAPABILITIES) {
    const matches = rows.filter(row => row.id === capability.id);
    assert.equal(matches.length, 1, `${capability.id} must be listed once`);
    assert.ok(matches[0]!.summary.length > 0, `${capability.id} needs an actionable purpose`);
    assert.equal(matches[0]!.summary, summarizeToolDescription({ description: capability.description }));
    assert.equal(surface.registry.has({ toolId: capability.id }), false, "describing a daemon action must not register it on BYOK");
  }
});

test("daemon browser descriptions stay request-local and preserve site-owned catalog entries", async () => {
  const surface = createByokToolSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, installExtensions: false });
  const baseline = await describeCapabilitiesTools(surface);
  const baseRows = baseline.data!.domains.flatMap(domain => domain.tools);
  const contexts = [["page.navigate", "pages_read_html"], ["admin.capture_screenshot"]];
  const sections = await Promise.all(contexts.map(localToolIds => runWithDaemonCallContext({
    context: { localToolIds }, fn: () => describeCapabilitiesTools(surface),
  })));
  sections.forEach((section, index) => {
    const rows = section.data!.domains.flatMap(domain => domain.tools);
    for (const capability of FRONTEND_CONTROL_CAPABILITIES) {
      const row = rows.find(tool => tool.id === capability.id);
      if (contexts[index]!.includes(capability.id)) {
        assert.equal(row?.summary, summarizeToolDescription({ description: capability.description }));
      } else assert.equal(row, undefined, `${capability.id} was not advertised in this request`);
    }
    assert.deepEqual(rows.filter(row => row.id === "pages_read_html"), baseRows.filter(row => row.id === "pages_read_html"));
    assert.equal(section.data!.total, baseRows.length + 1);
  });
  assert.deepEqual(await describeCapabilitiesTools(surface), baseline, "a later BYOK call must retain its own catalog");
});

test("daemon launch settings have their owner's purpose exactly once without a BYOK executor", async () => {
  const surface = createByokToolSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, installExtensions: false });
  const descriptor = createChatSettingsGetRegistration({ readSnapshot: () => assert.fail("describing settings must not read a launch snapshot") }).descriptor;
  const tools = await runWithDaemonCallContext({ context: { localToolIds: [descriptor.id, descriptor.id, "page.navigate", "page.navigate"] },
    fn: () => describeCapabilitiesTools(surface) });
  assert.equal(tools.status, "ok");
  const rows = tools.data!.domains.flatMap(domain => domain.tools);
  assert.equal(rows.filter(row => row.id === descriptor.id).length, 1);
  assert.equal(rows.find(row => row.id === descriptor.id)!.summary, summarizeToolDescription({ description: descriptor.description! }));
  assert.equal(rows.filter(row => row.id === "page.navigate").length, 1);
  assert.equal(surface.registry.has({ toolId: descriptor.id }), false, "the daemon retains the snapshot executor and its run/principal gate");
  const direct = await surface.executeMetaTool({ principal: PRINCIPAL, run: RUN, call: { name: "execute_delegated_tool", input: { toolId: descriptor.id, input: {} } } });
  assert.equal(direct.isError, true, "projected guidance must not grant direct BYOK execution");
});

test("daemon launch settings descriptions do not leak into another request or replace a site row", async () => {
  const surface = createByokToolSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, installExtensions: false });
  const baseline = await describeCapabilitiesTools(surface);
  const [settings, browser] = await Promise.all([["chat_settings_get", "pages_read_html"], ["page.navigate"]].map(localToolIds =>
    runWithDaemonCallContext({ context: { localToolIds }, fn: () => describeCapabilitiesTools(surface) })));
  const rows = (section: ToolsSection) => section.data!.domains.flatMap(domain => domain.tools);
  assert.ok(rows(settings!).find(row => row.id === "chat_settings_get")!.summary.length > 0);
  assert.equal(rows(browser!).some(row => row.id === "chat_settings_get"), false);
  assert.deepEqual(rows(settings!).filter(row => row.id === "pages_read_html"), rows(baseline).filter(row => row.id === "pages_read_html"));
  assert.equal(settings!.data!.total, baseline.data!.total + 1);
  assert.deepEqual(await describeCapabilitiesTools(surface), baseline);
});

test("an unknown daemon-local capability is described once without granting BYOK execution", async () => {
  const surface = createByokToolSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, installExtensions: false });
  const tools = await runWithDaemonCallContext({ context: { localToolIds: ["fixture_future_action", "fixture_future_action"] },
    fn: () => describeCapabilitiesTools(surface) });
  assert.equal(tools.status, "ok");
  assert.deepEqual(tools.data!.domains.flatMap(domain => domain.tools).filter(tool => tool.id === "fixture_future_action"),
    [{ id: "fixture_future_action", summary: "" }]);
  assert.equal(surface.registry.has({ toolId: "fixture_future_action" }), false);
  const direct = await surface.executeMetaTool({ principal: PRINCIPAL, run: RUN,
    call: { name: "execute_delegated_tool", input: { toolId: "fixture_future_action" } } });
  assert.equal(direct.isError, true);
  assert.match(String(direct.content), /unknown tool/);
  const later = await describeCapabilitiesTools(surface);
  assert.deepEqual(later.data!.domains.flatMap(domain => domain.tools).filter(tool => tool.id === "fixture_future_action"), []);
});
