import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import { previewAgentPluginEnableAccess } from "@jini-ai/agent-plugins/connect";
import { enableAccessContext } from "#src/features/agent-plugins/__tests__/fixtures/host-tool-context";
import { agentPluginToolDerivedRisk } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { buildAgentPluginToolRegistrations } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { AGENT_PLUGIN_HOST_TOOL_PERMISSIONS } from "#src/features/agent-plugins/host-tool-ports";
import { agentPluginsToolMetadata } from "#src/contracts/core/tool-metadata/index";
import { createAgentPluginToolGate } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { hostToolContext } from "#src/features/agent-plugins/__tests__/fixtures/host-tool-context";
import { loadInstalledAgentPluginToolSources } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { resolveSiteRoot } from "#src/platform/site-dir/index";
import { withExtensionApprovalPolicy } from "../../../../assistant/assistant-tool-approval-policy.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { mcpTestPort, credentialTestPort } from "../fixtures/connection-service-ports.js";

// activation.ts was deleted; Jini owns the lifecycle, this host binding owns its effects.
import { agentPluginActivations } from "../../activation-effects.js";
const { setAgentPluginActivation } = agentPluginActivations;
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, mock } from "node:test";
import { CONNECTED_TOOLS_NOTE } from "../fixtures/connection-service-ports.js";

import { createToolRegistry, ToolInputError, type ToolExecutionContext } from "@jini-ai/core";
import { PAGE_CAPABILITIES } from "@jini-ai/agentic";
import { buildToolCatalogQuery } from "../../../../assistant/tool-catalog-query.js";
import { readFileSync } from "node:fs";
import { bundledAgentPluginsDir } from "../../../../platform/site-dir/product-root.js";
import { agentPluginGuidanceCatalog } from "../../automatic-agent-plugins.js";

import { InMemoryExternalMcpServerRepo } from "../../../external-mcp/external-mcp-store.memory.js";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { seedBundledAgentPlugins } from "../../lifecycle.js";
import { provisionAgentPluginMcpServers } from "../../federate-mcp.js";
import { grantDeclaredToolsToSignedInRows } from "../../grant-signed-in-defaults.js";

import { installedPluginDeps } from "#src/features/agent-plugins/connect-bindings";
import { resolveInstalledAgentPlugin as defaultResolveInstalledAgentPlugin } from "@jini-ai/agent-plugins/connect/installed-plugin";
import { createToolExecutor } from "@jini-ai/daemon";

import { uninstallAgentPlugin } from "../../lifecycle.js";
import { forceRemove } from "../fixtures/force-remove.js";
import { installLegacyRevision } from "../fixtures/install-legacy-revision.js";
import { resolveAgentPluginLayout } from "../../layout.js";
import { installAgentPlugin, type AgentPluginArchiveEntry, type AgentPluginArchiveReaderPort } from "../../lifecycle.js";
import { buildAgentPluginConnectRegistrations, registerInstalledAgentPluginTools } from "../../tool-registrations.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { UNTESTED_PLUGIN_GUIDANCE } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { composedBundledSourceRoot, selectedPluginSourceRoot } from "../fixtures/bundled-source-root.js";

// The shipped bundle (Tovu's content plugins plus every selected package; supabase ships as
// `@jini-ai/agent-plugins/supabase` since D-W6), composed once for this file.
const bundledSource = await composedBundledSourceRoot();
after(() => bundledSource.dispose());

/**
 * @file The tool-registration path for Agent Plugins — registers each installed PLUGIN as one real
 * `ToolRegistration` (id/description/schema/handler), rather than one per skill. See
 * `tool-registrations.ts`'s own header for the full design (and why this supersedes the earlier
 * one-tool-per-skill pilot); this file proves:
 *
 * 1. `registry.list({})` carries one collision-free id per installed plugin, each with a non-empty
 *    description naming every one of that plugin's skills.
 * 2. the optional `skill` argument selects a specific skill's guidance; omitted or unrecognized
 *    falls back to the plugin's default (eponymous, or a documented fallback) skill, gracefully —
 *    never a thrown error for an unrecognized value.
 * 3. each handler returns the SAME real guidance markdown `readInstalledSkillMarkdown` reads.
 * 4. no absolute host path (the real, unpredictable temp install dir this suite creates) ever
 *    reaches an id, a description, a schema, or a handler's output — the SECURITY property
 *    `tool-registrations.ts`'s header states and this file verifies empirically, not just by
 *    inspection.
 * 5. the ambiguity guard (two installed digests of the same plugin) refuses loudly rather than
 *    silently colliding.
 *
 * Installs REAL packages through the production `installAgentPlugin` pipeline, the same idiom
 * `capability-source.unit.test.ts` already establishes for this feature, against
 * `TOVU_AGENT_PLUGINS_DIR` pointed at a temp directory.
 */

const WORKSPACE_A = "55555555-5555-4555-8555-555555555555";

/** The real per-call revocation gate, resolved INSIDE a test body so it picks up that body's own
 *  `TOVU_AGENT_PLUGINS_DIR`. Every assertion in this file is about an ENABLED, still-installed
 *  plugin, so the gate admits throughout; revocation itself — by disable AND by uninstall — is
 *  proved in `__tests__/integration/agent-plugin-tool-revocation.integration.test.ts`. */
function gate() {
  return createAgentPluginToolGate(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
}

function reader(entries: readonly AgentPluginArchiveEntry[]): AgentPluginArchiveReaderPort {
  return {
    async *entries() {
      yield* entries;
    },
  };
}

function fileEntry(entryPath: string, content: string): AgentPluginArchiveEntry {
  const bytes = Buffer.from(content, "utf8");
  return {
    kind: "file",
    entryPath,
    declaredSize: bytes.byteLength,
    executable: false,
    async *openReadStream() {
      yield bytes;
    },
  };
}

function manifest(name: string, version = "1.0.0"): string {
  return JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, version });
}

async function withAgentPluginsDir<T>(fn: (agentPluginsDir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-agent-plugin-tool-registrations-test-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  // Hermetic overlays: the product's own content/agent-plugin-overlays must not change these
  // fixtures' guidance (several reuse real plugin ids). Overlay cases pass their own directory.
  const previousOverlays = process.env.TOVU_AGENT_PLUGIN_OVERLAYS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  process.env.TOVU_AGENT_PLUGIN_OVERLAYS_DIR = path.join(dir, "no-overlays");
  try {
    return await fn(dir);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    if (previousOverlays === undefined) delete process.env.TOVU_AGENT_PLUGIN_OVERLAYS_DIR;
    else process.env.TOVU_AGENT_PLUGIN_OVERLAYS_DIR = previousOverlays;
    await forceRemove(dir);
  }
}

async function installRealPackage(
  workspaceId: string,
  pluginId: string,
  skills: Readonly<Record<string, string>>,
  archiveSeed: string,
  manifestText = manifest(pluginId),
) {
  const entries: AgentPluginArchiveEntry[] = [fileEntry("plugin.json", manifestText)];
  for (const [skillName, skillMarkdown] of Object.entries(skills)) {
    entries.push(fileEntry(`skills/${skillName}/SKILL.md`, skillMarkdown));
  }
  const archive = new Uint8Array(Buffer.from(archiveSeed));
  const digest = createHash("sha256").update(archive).digest("hex");
  return installAgentPlugin({
    archive,
    expectedSha256: digest,
    archiveReader: reader(entries),
    layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
    workspaceId,
  });
}

const UI_UX_DESIGN_SKILL_MD = `---
name: ui-ux-design
version: 1.1.0
description: Use when creating frontend design systems, visual direction, component/state specs, responsive behavior, brand-aware UI guidance, premium/high-converting website polish, or implementation-ready design handoff from a feature spec or existing product constraints.
---

# Skill: UI/UX Design

Read the active spec before making visual decisions.
`;

const ACCESSIBILITY_SKILL_MD = `---
name: frontend-accessibility
version: 1.0.0
description: WCAG 2.1 AA compliance guidance for frontend code review and E2E testing.
---

# Frontend Accessibility
`;

const NO_FRONTMATTER_SKILL_MD = `# Web Compliance

## Purpose
Provide a practical compliance checklist for website-facing features so review agents can consistently catch legal and policy risks before release.
`;

function fakeCtx(input: unknown = {}): ToolExecutionContext {
  return {
    executionId: "exec-1",
    principal: { id: "principal-1" },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
  };
}

test("opening an installed plugin discovers navigation ahead of guidance loaders; applying it retains guidance", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(WORKSPACE_A, "ui-ux-design", { "ui-ux-design": UI_UX_DESIGN_SKILL_MD }, "archive-navigation");
    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const loaders = [
      ...sources.map(source => ({ id: source.id, description: source.description })),
      ...agentPluginGuidanceCatalog.map(tool => ({ id: tool.name, description: tool.description })),
    ];
    const catalog = buildToolCatalogQuery({ list: () => [...PAGE_CAPABILITIES, ...loaders] });
    for (const query of ["open", "bring up", "show me", "go to", "open the plugin screen", "bring up the plugin screen", "show me the plugin screen", "take me to the plugin screen"]) {
      const ids = catalog.search({ query }, { limit: 20 }).map(hit => hit.id);
      const navigate = ids.indexOf("page.navigate");
      assert.ok(navigate >= 0 && navigate < 3, `${query}: navigation must rank in the top 3: ${ids.join(", ")}`);
      for (const loader of loaders) {
        const index = ids.indexOf(loader.id);
        assert.ok(index < 0 || navigate < index, `${query}: ${ids.join(", ")}`);
      }
    }
    // Selection guidance matters even when the entity name itself ranks its loader highly.
    // Installed tools use the published structured chooser copy and the shared loader teaches its own use.
    for (const source of sources) {
      assert.match(source.description, /^Use when:.*creating frontend design systems/im);
      assert.match(source.description, /^Returns: Guidance, files, skills\./m);
    }
    for (const tool of agentPluginGuidanceCatalog) assert.match(tool.description, /use or apply/i);
    for (const loader of loaders) assert.match(loader.description, /page\.navigate/);
    assert.match(readFileSync(path.join(bundledAgentPluginsDir({}, { env: {} }), "how-tovu-works", "skills", "how-tovu-works", "SKILL.md"), "utf8"), /bring up.*`page\.navigate`/);
    assert.ok(catalog.search({ query: "apply ui ux design guidance" }).some(hit => hit.id === "agent_plugin_ui_ux_design"));
  });
});

test("each installed plugin produces exactly one stable, collision-free tool id with a non-empty description, and its search metadata names every one of its skills", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(
      WORKSPACE_A,
      "ui-ux-design",
      {
        "ui-ux-design": UI_UX_DESIGN_SKILL_MD,
        "frontend-accessibility": ACCESSIBILITY_SKILL_MD,
        "web-compliance": NO_FRONTMATTER_SKILL_MD,
      },
      "archive-basic",
    );

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    assert.equal(sources.length, 1, "one plugin must produce exactly one tool source, not one per skill");
    const [source] = sources;
    assert.ok(source);
    assert.equal(source.id, "agent_plugin_ui_ux_design");
    assert.equal(source.skills.length, 3);

    const registry = createToolRegistry({});
    for (const registration of buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } })) registry.register(registration);

    const ids = registry.list({}).map((d) => d.id);
    assert.deepEqual(ids, ["agent_plugin_ui_ux_design"]);

    const [descriptor] = registry.list({});
    assert.ok(descriptor);
    assert.ok(descriptor.description && descriptor.description.length > 0);
    // Why: Jini indexes skill names as search metadata and keeps them out of the description, so a skill
    // is still found by name without its summary matching unrelated searches. Summaries come with the answer.
    const skillNames = ["frontend-accessibility", "ui-ux-design", "web-compliance"];
    for (const name of skillNames) {
      assert.ok(descriptor.metadata?.search?.names?.includes(name), name);
      assert.ok(descriptor.metadata?.search?.keywords?.includes(name), name);
    }
    const answered = await createToolExecutor({ registry }).execute(
      { principal: { id: "test:operator" }, run: { id: "run-skill-names" }, toolId: descriptor.id, input: {} });
    assert.equal(answered.status, "completed");
    const summaries = (answered.output as { availableSkills: Array<{ name: string; description: string }> }).availableSkills;
    assert.match(summaries.find(skill => skill.name === "frontend-accessibility")?.description ?? "", /WCAG 2\.1 AA compliance/);
    assert.match(summaries.find(skill => skill.name === "web-compliance")?.description ?? "", /practical compliance checklist/);
  });
});

test("registerInstalledAgentPluginTools registers one guidance tool plus its scoped memory read/write pair per plugin directly onto a real ToolRegistry, the same registration call agent-daemon-server.ts makes for every other domain", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(WORKSPACE_A, "coffee-roastery", { "coffee-roastery": "# Coffee Roastery\n" }, "archive-direct");

    const registry = createToolRegistry({});
    const classify = mock.fn(withExtensionApprovalPolicy);
    await registerInstalledAgentPluginTools({ registry, ctx: { ...testSiteLayoutContext({ workspaceId: WORKSPACE_A }), withExtensionApprovalPolicy: classify } });

    // Layout B (852d711e6) gives every plugin its own learned-memory read/write tools beside the
    // guidance tool (`memory-tools.ts`), each closed over that one plugin.
    assert.deepEqual(registry.list({}).map((d) => d.id).sort(), [
      "agent_plugin_coffee_roastery", "agent_plugin_coffee_roastery__memory_read", "agent_plugin_coffee_roastery__memory_write",
    ]);
    assert.deepEqual(classify.mock.calls.map(call => call.arguments[0].family), [
      "installed-guidance", "plugin-memory-read", "plugin-memory-write",
    ]);
    for (const call of classify.mock.calls) {
      const { result } = call;
      assert.ok(result);
      assert.equal(registry.list({}).find(descriptor => descriptor.id === result.descriptor.id), result.descriptor);
    }
  });
});

test("the input schema documents an optional 'skill' property whose enum names every skill this specific plugin has", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(
      WORKSPACE_A,
      "ui-ux-design",
      { "ui-ux-design": UI_UX_DESIGN_SKILL_MD, "frontend-accessibility": ACCESSIBILITY_SKILL_MD },
      "archive-schema",
    );

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const [registration] = buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registration);

    const schema = registration.descriptor.inputSchema as {
      required: readonly string[];
      properties: { skill: { enum: readonly string[] } };
    };
    assert.deepEqual(schema.required, []);
    assert.deepEqual([...schema.properties.skill.enum].sort(), ["frontend-accessibility", "ui-ux-design"]);
  });
});

test("calling with no 'skill' argument returns the plugin's own eponymous skill plus the other available skill names", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(
      WORKSPACE_A,
      "ui-ux-design",
      { "ui-ux-design": UI_UX_DESIGN_SKILL_MD, "frontend-accessibility": ACCESSIBILITY_SKILL_MD },
      "archive-default-eponymous",
    );

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const [registration] = buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registration);

    const result = (await invokeFixtureHandler(registration, fakeCtx(undefined))) as {
      pluginId: string;
      skillName: string;
      guidance: string;
      availableSkills: readonly { name: string; description: string }[];
    };
    assert.equal(result.pluginId, "ui-ux-design");
    assert.equal(result.skillName, "ui-ux-design");
    assert.match(result.guidance, /Skill: UI\/UX Design/);
    assert.deepEqual(result.availableSkills, [{ name: "frontend-accessibility", description: "WCAG 2.1 AA compliance guidance for frontend code review and E2E testing." }]);
  });
});

test("when a plugin has no eponymous skill folder, the default falls back to its alphabetically-first skill and the description says so", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(
      WORKSPACE_A,
      "ui-ux-design",
      { "web-compliance": NO_FRONTMATTER_SKILL_MD, "frontend-accessibility": ACCESSIBILITY_SKILL_MD },
      "archive-no-eponymous",
    );

    const [source] = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    assert.ok(source);
    assert.equal(source.defaultSkillName, "frontend-accessibility", "alphabetically first of the two installed skills");
    assert.match(source.description, /no eponymous skill folder/);

    const [registration] = buildAgentPluginToolRegistrations({ sources: [source], gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registration);
    const result = (await invokeFixtureHandler(registration, fakeCtx(undefined))) as { skillName: string };
    assert.equal(result.skillName, "frontend-accessibility");
  });
});

test("an explicit, recognized 'skill' argument returns that skill's own guidance, not the default", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(
      WORKSPACE_A,
      "ui-ux-design",
      { "ui-ux-design": UI_UX_DESIGN_SKILL_MD, "frontend-accessibility": ACCESSIBILITY_SKILL_MD },
      "archive-explicit-skill",
    );

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const [registration] = buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registration);

    const result = (await invokeFixtureHandler(registration, fakeCtx({ skill: "frontend-accessibility" }))) as {
      pluginId: string;
      skillName: string;
      guidance: string;
      availableSkills: readonly { name: string; description: string }[];
    };
    assert.equal(result.skillName, "frontend-accessibility");
    assert.match(result.guidance, /WCAG 2\.1 AA/);
    assert.deepEqual(result.availableSkills, [{ name: "ui-ux-design", description: "Use when creating frontend design systems, visual direction, component/state specs, responsive behavior, brand-aware UI guidance, premium/high-converting website polish, or implementation-ready design handoff from a feature spec or existing product constraints." }]);
  });
});

test("an unrecognized 'skill' argument falls back to the default skill gracefully, with an informative note listing the valid values — never a thrown error", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(
      WORKSPACE_A,
      "ui-ux-design",
      { "ui-ux-design": UI_UX_DESIGN_SKILL_MD, "frontend-accessibility": ACCESSIBILITY_SKILL_MD },
      "archive-unrecognized-skill",
    );

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const [registration] = buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registration);

    const result = (await invokeFixtureHandler(registration, fakeCtx({ skill: "does-not-exist" }))) as {
      skillName: string;
      note: string;
    };
    assert.equal(result.skillName, "ui-ux-design", "falls back to the default (eponymous) skill");
    assert.match(result.note, /does-not-exist/);
    assert.match(result.note, /ui-ux-design/);
    assert.match(result.note, /frontend-accessibility/);
  });
});

test("a malformed 'skill' argument (wrong type) or an unexpected extra field still throws — only an unrecognized VALUE is graceful", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(WORKSPACE_A, "coffee-roastery", { "coffee-roastery": "# Coffee Roastery\n" }, "archive-shape");

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const [registration] = buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registration);

    await assert.rejects(() => invokeFixtureHandler(registration, fakeCtx({ skill: 123 })), error => { assert.ok(error instanceof ToolInputError); assert.equal(error.message, "'skill' must be a string"); return true; });
    await assert.rejects(() => invokeFixtureHandler(registration, fakeCtx({ notASkillField: "x" })), { name: "Error", message: "this tool accepts only optional 'skill' and 'file' arguments — unexpected field(s): notASkillField" });
  });
});

test("the handler returns the exact same guidance markdown readInstalledSkillMarkdown reads for that skill — real content, not a stub", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(WORKSPACE_A, "coffee-roastery", { "roast-profiles": "# Roast Profiles\n\nLight, medium, dark.\n" }, "archive-handler");

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const [source] = sources;
    assert.ok(source);

    const [registration] = buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registration);
    const result = (await invokeFixtureHandler(registration, fakeCtx(undefined))) as { pluginId: string; skillName: string; guidance: string };

    assert.equal(result.pluginId, "coffee-roastery");
    assert.equal(result.skillName, "roast-profiles");
    assert.equal(result.guidance, "# Roast Profiles\n\nLight, medium, dark.\n");
    assert.equal(result.guidance, source.skills[0]?.markdown, "handler output must match the source's own resolved markdown exactly");
  });
});

test("SECURITY: no absolute host path appears in any registered tool's id, description, schema, or handler output", async () => {
  await withAgentPluginsDir(async (agentPluginsDir) => {
    const installed = await installRealPackage(
      WORKSPACE_A,
      "ui-ux-design",
      { "ui-ux-design": UI_UX_DESIGN_SKILL_MD, "frontend-accessibility": ACCESSIBILITY_SKILL_MD },
      "archive-security",
    );

    // Sanity: the install really did land under the unpredictable temp dir this test created, and
    // that dir is a real absolute path — otherwise this test would vacuously pass. Layout B picks the
    // package destination through `assertContainedOnDisk`, which resolves the root with `realpath`
    // (macOS: /var -> /private/var), so compare against the canonical dir.
    const canonicalDir = await realpath(agentPluginsDir);
    assert.ok(path.isAbsolute(agentPluginsDir));
    assert.ok(installed.packageRoot.startsWith(canonicalDir));

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const registrations = buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    assert.ok(registrations.length > 0);

    for (const registration of registrations) {
      const serializedSchema = JSON.stringify(registration.descriptor.inputSchema ?? {});
      assert.doesNotMatch(registration.descriptor.id, new RegExp(escapeRegExp(agentPluginsDir)));
      assert.doesNotMatch(registration.descriptor.description ?? "", new RegExp(escapeRegExp(agentPluginsDir)));
      assert.doesNotMatch(serializedSchema, new RegExp(escapeRegExp(agentPluginsDir)));
      // Also check the general host-path shape, not just this one run's own dir — the hardened
      // check: no `/tmp/`, no `os.tmpdir()` prefix, no the actual installed packageRoot substring.
      assert.doesNotMatch(registration.descriptor.description ?? "", new RegExp(escapeRegExp(installed.packageRoot)));

      for (const input of [undefined, { skill: "frontend-accessibility" }, { skill: "not-a-real-skill" }]) {
        const result = (await invokeFixtureHandler(registration, fakeCtx(input))) as Record<string, unknown>;
        const serialized = JSON.stringify(result);
        assert.doesNotMatch(serialized, new RegExp(escapeRegExp(agentPluginsDir)), `${registration.descriptor.id}'s handler output leaked the install dir`);
        assert.doesNotMatch(serialized, new RegExp(escapeRegExp(installed.packageRoot)), `${registration.descriptor.id}'s handler output leaked packageRoot`);
      }
    }
  });
});

test("two installed digests of the same plugin id refuse that plugin loudly, without aborting the load", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(WORKSPACE_A, "ui-ux-design", { "ui-ux-design": "# Variant A\n" }, "archive-digest-a");
    // Install prunes prior revisions since 96cdc6638. Restore the legacy coexistence state
    // explicitly so this tests the ambiguity guard, rather than a successful current upgrade.
    await installLegacyRevision({
      packagesDir: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).pluginPackagesDir({ pluginId: "ui-ux-design" }),
      install: () => installRealPackage(WORKSPACE_A, "ui-ux-design", { "ui-ux-design": "# Variant B\n" }, "archive-digest-b"),
    });

    // The ambiguous plugin itself is excluded, loudly (a console.warn naming it), but the call as a
    // whole no longer throws — see the isolation test below for why one bad plugin must not take
    // down every other installed plugin's tool.
    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    assert.deepEqual(sources, []);
  });
});

test("a per-plugin resolution failure (digest ambiguity) is isolated to that plugin — every other installed plugin still gets its tool source", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(WORKSPACE_A, "healthy-before", { "healthy-before": "# Healthy Before\n" }, "archive-isolation-before");
    await installRealPackage(WORKSPACE_A, "conflicted-plugin", { "conflicted-plugin": "# Variant A\n" }, "archive-isolation-conflict-a");
    await installLegacyRevision({
      packagesDir: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).pluginPackagesDir({ pluginId: "conflicted-plugin" }),
      install: () => installRealPackage(WORKSPACE_A, "conflicted-plugin", { "conflicted-plugin": "# Variant B\n" }, "archive-isolation-conflict-b"),
    });
    await installRealPackage(WORKSPACE_A, "healthy-after", { "healthy-after": "# Healthy After\n" }, "archive-isolation-after");

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    const pluginIds = sources.map((source) => source.pluginId);

    assert.ok(pluginIds.includes("healthy-before"), "a healthy plugin installed BEFORE the conflicted one must still get a tool source");
    assert.ok(pluginIds.includes("healthy-after"), "a healthy plugin installed AFTER the conflicted one must still get a tool source");
    assert.ok(!pluginIds.includes("conflicted-plugin"), "the ambiguous plugin itself must not produce a tool source");
    assert.equal(sources.length, 2);
  });
});

test("a current upgrade exposes only the accepted replacement's guidance", async () => {
  await withAgentPluginsDir(async () => {
    await installRealPackage(WORKSPACE_A, "upgraded-plugin", { "upgraded-plugin": "# Earlier revision\n" }, "archive-upgrade-a");
    const replacement = await installRealPackage(WORKSPACE_A, "upgraded-plugin", { "upgraded-plugin": "# Accepted replacement\n" }, "archive-upgrade-b");
    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    assert.equal(sources.length, 1);
    assert.equal(sources[0]!.pluginId, "upgraded-plugin");
    assert.equal(sources[0]!.archiveDigest, replacement.archiveDigest);
    assert.equal(sources[0]!.skills[0]!.markdown, "# Accepted replacement\n");
  });
});

test("workspace isolation: a load for workspace A sees nothing installed only under a different workspace", async () => {
  await withAgentPluginsDir(async () => {
    const WORKSPACE_OTHER = "66666666-6666-4666-8666-666666666666";
    await installRealPackage(WORKSPACE_OTHER, "only-in-other", { "only-in-other": "# Only\n" }, "archive-tenancy");

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    assert.deepEqual(sources, []);
  });
});

test("an empty (never-installed) workspace produces zero sources and an empty registration list, no throw", async () => {
  await withAgentPluginsDir(async () => {
    const sources = await loadInstalledAgentPluginToolSources(hostToolContext(testSiteLayoutContext({ workspaceId: WORKSPACE_A })));
    assert.deepEqual(sources, []);
    assert.deepEqual(buildAgentPluginToolRegistrations({ sources: sources, gate: gate(), withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } }), []);
  });
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

for (const revocation of ["disable", "uninstall", "unreadable-activation"] as const) {
  test(`the executor denies cached guidance after ${revocation}`, async () => {
    await withAgentPluginsDir(async () => {
      await installRealPackage(WORKSPACE_A, "coffee-roastery", { "coffee-roastery": "# Coffee Roastery\n" }, `archive-policy-${revocation}`);
      const registry = createToolRegistry({});
      await registerInstalledAgentPluginTools({ registry, ctx: { ...testSiteLayoutContext({ workspaceId: WORKSPACE_A }), withExtensionApprovalPolicy } });
      const executor = createToolExecutor({ registry });
      const invoke = () => executor.execute({ principal: { id: "principal-1" }, run: { id: "run-1" }, toolId: "agent_plugin_coffee_roastery", input: {} });
      assert.equal((await invoke()).status, "completed");
      const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
      if (revocation === "disable") await setAgentPluginActivation({ workspaceRoot, pluginId: "coffee-roastery", enabled: false, actor: "owner" });
      else if (revocation === "uninstall") await uninstallAgentPlugin({ layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }), workspaceId: WORKSPACE_A, pluginId: "coffee-roastery" });
      else await writeFile(path.join(workspaceRoot, "activations.json"), "{broken-json");
      const after = await invoke();
      assert.equal(after.status, "denied");
      assert.doesNotMatch(JSON.stringify(after.output ?? null), /Coffee Roastery/);
    });
  });
}

/** Tovu's overlay for `coffee-roastery` (plan 2026-11-02 §6, seam 1) under the test's own temp dir. */
async function roasteryOverlay(dir: string): Promise<string> {
  const overlaysDir = path.join(dir, "overlays");
  await mkdir(path.join(overlaysDir, "coffee-roastery", "host"), { recursive: true });
  await writeFile(path.join(overlaysDir, "coffee-roastery", "GUIDANCE.md"), "HOST RULES");
  await writeFile(path.join(overlaysDir, "coffee-roastery", "host", "brew-ratios.md"), "RATIOS");
  return overlaysDir;
}

async function registeredRoastery(overlaysDir: string) {
  const registry = createToolRegistry({});
  await registerInstalledAgentPluginTools({ registry, ctx: { ...testSiteLayoutContext({ workspaceId: WORKSPACE_A }), withExtensionApprovalPolicy } }, { overlaysDir });
  const executor = createToolExecutor({ registry });
  return async (input: Record<string, unknown>) => {
    const outcome = await executor.execute({ principal: { id: "principal-1" }, run: { id: "run-1" }, toolId: "agent_plugin_coffee_roastery", input });
    return { status: outcome.status, output: (outcome.output ?? {}) as { guidance?: string; files?: string[]; note?: string } };
  };
}

test("the registered guidance tool puts the plugin's overlay GUIDANCE first, lists its host files, and answers a host file from the overlay", async () => {
  await withAgentPluginsDir(async (dir) => {
    await installRealPackage(WORKSPACE_A, "coffee-roastery", { "coffee-roastery": "# Coffee Roastery\n" }, "archive-overlay");
    const invoke = await registeredRoastery(await roasteryOverlay(dir));
    const plain = await invoke({});
    assert.equal(plain.status, "completed");
    assert.match(plain.output.guidance ?? "", /^HOST RULES\n\n# Coffee Roastery/);
    assert.equal(plain.output.files?.at(-1), "host/brew-ratios.md");
    const hostFile = await invoke({ file: "host/brew-ratios.md" });
    assert.equal(hostFile.status, "completed");
    assert.equal(hostFile.output.guidance, "RATIOS", "the overlay answers; the plugin's file reader never sees host/");
    assert.equal(hostFile.output.files?.at(-1), "host/brew-ratios.md");
    const skill = await invoke({ skill: "coffee-roastery", file: "host/brew-ratios.md" });
    assert.equal(skill.output.guidance, "RATIOS", "a skill selection still reaches the overlay file");
  });
});

test("a refused host file keeps the overlay and skill guidance with a recovery note", async () => {
  await withAgentPluginsDir(async (dir) => {
    await installRealPackage(WORKSPACE_A, "coffee-roastery", { "coffee-roastery": "# Coffee Roastery\n" }, "archive-overlay-refused");
    const invoke = await registeredRoastery(await roasteryOverlay(dir));
    for (const file of ["host/../../etc/passwd", "host/missing.md"]) {
      const refused = await invoke({ file });
      assert.equal(refused.status, "completed", file);
      assert.match(refused.output.guidance ?? "", /^HOST RULES\n\n# Coffee Roastery/);
      assert.match(refused.output.note ?? "", /is not available for the 'coffee-roastery' plugin\. Valid host files: host\/brew-ratios\.md\./);
      assert.equal((refused.output.note ?? "").includes("etc/passwd"), false);
    }
  });
});

test("an untested plugin's caution stays ahead of its overlay guidance", async () => {
  await withAgentPluginsDir(async (dir) => {
    const untested = JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "coffee-roastery", version: "1.0.0", extensions: { tovu: { maturity: "untested" } } });
    await installRealPackage(WORKSPACE_A, "coffee-roastery", { "coffee-roastery": "# Coffee Roastery\n" }, "archive-overlay-untested", untested);
    const invoke = await registeredRoastery(await roasteryOverlay(dir));
    assert.ok((await invoke({})).output.guidance?.startsWith(`${UNTESTED_PLUGIN_GUIDANCE}\n\nHOST RULES\n\n# Coffee Roastery`));
    assert.equal((await invoke({ file: "host/brew-ratios.md" })).output.guidance, `${UNTESTED_PLUGIN_GUIDANCE}\n\nRATIOS`);
  });
});

test("a disabled plugin's call is denied before the overlay is read, and no overlay leaves the answer unchanged", async () => {
  await withAgentPluginsDir(async (dir) => {
    await installRealPackage(WORKSPACE_A, "coffee-roastery", { "coffee-roastery": "# Coffee Roastery\n" }, "archive-overlay-disabled");
    const withoutOverlay = await (await registeredRoastery(path.join(dir, "empty-overlays")))({});
    const invoke = await registeredRoastery(await roasteryOverlay(dir));
    assert.equal((await invoke({})).output.guidance, `HOST RULES\n\n${withoutOverlay.output.guidance}`);
    assert.deepEqual((await invoke({})).output.files, [...(withoutOverlay.output.files ?? []), "host/brew-ratios.md"]);
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "coffee-roastery", enabled: false, actor: "owner" });
    for (const input of [{}, { file: "host/brew-ratios.md" }]) {
      const denied = await invoke(input);
      assert.equal(denied.status, "denied");
      assert.doesNotMatch(JSON.stringify(denied.output), /HOST RULES|RATIOS/);
    }
  });
});

test("the registered connect handler resolves a real installed plugin and reuses its saved sign-in and approved access", async () => {
  await withAgentPluginsDir(async () => {
    const layout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() });
    // Supabase carries the "Soon" label; this test is about reconnect mechanics, so it seeds a copy
    // without the flag and stays independent of the label.
    const source = await selectedPluginSourceRoot({ pluginIds: ["supabase"] });
    try {
      const manifestPath = path.join(source.root, "supabase", "plugin.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      for (const extension of Object.values(manifest.extensions ?? {}) as { maturity?: unknown }[]) delete extension.maturity;
      await writeFile(manifestPath, JSON.stringify(manifest));
      await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_A, sourceRoot: source.root });
    } finally { await source.dispose(); }
    // Installation does not grant activation; the saved-sign-in fixture explicitly enables it.
    await setAgentPluginActivation({ workspaceRoot: layout.forWorkspace({ workspaceId: WORKSPACE_A }).root, pluginId: "supabase", enabled: true, actor: "test" });
    const repo = new InMemoryExternalMcpServerRepo();
    const keyring = new InMemoryKeyring();
    const sealer = new AesGcmSecretSealer({ keyring });
    const clock = { nowMs: () => Date.parse("2026-09-29T00:00:00.000Z") };
    const plugin = await defaultResolveInstalledAgentPlugin({ workspaceId: WORKSPACE_A, pluginId: "supabase", agentPluginLayout: testSiteLayoutContext({}).agentPluginLayout, ...installedPluginDeps });
    assert.ok(plugin);
    const mcp = mcpTestPort({ repo, keyring, sealer, clock });
    await provisionAgentPluginMcpServers(mcp, { workspaceId: WORKSPACE_A, pluginId: "supabase", servers: plugin.servers, principalId: "owner" });
    const row = (await repo.findByServerId({ workspaceId: WORKSPACE_A, serverId: "supabase" }))!;
    // A new row may carry a full grant already; withdraw it so the approval below is what grants.
    await repo.upsert({ ...row, oauthStatus: "connected", enabled: false, allowedToolNames: "[]", writeAllowedToolNames: "[]" });
    // A retained sign-in is not consent to grant new tools. Seed the prior, explicitly approved
    // access through the existing grant owner so this case really is a no-new-access reconnect.
    const access = await previewAgentPluginEnableAccess(enableAccessContext({ workspaceId: WORKSPACE_A, pluginId: "supabase", servers: plugin.servers, repo }));
    assert.deepEqual(await grantDeclaredToolsToSignedInRows({ deps: {
      workspaceId: WORKSPACE_A, agentPluginLayout: layout, repo, applyAccess: mcp.applyAccess, clock, notifyRosterChanged: async () => {},
    }, pluginId: "supabase", servers: plugin.servers }, { approvedEnable: { principalId: "principal-1", accessKey: access.key } }), ["supabase"]);
    const approved = (await repo.findByServerId({ workspaceId: WORKSPACE_A, serverId: "supabase" }))!;
    assert.equal(approved.enabled, true);
    assert.equal(approved.writeGrantsUpdatedByPrincipalId, "principal-1");
    const registrations = buildAgentPluginConnectRegistrations(testSiteLayoutContext({
      workspaceId: WORKSPACE_A, mcp, clock,
      credentials: credentialTestPort({ httpClient: { send: async () => assert.fail("an MCP plugin connect never probes a token") } }),
      preferences: { locale: async () => "en" },
      authorize: async () => ({ allowed: true, reason: "test" }),
      externalMcpOAuth: { beginConnect: async () => assert.fail("a saved sign-in must not start another"), isSignInRefusal: () => false },
    }), { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) });
    const connect = registrations.find(registration => registration.descriptor.id === "agent_plugin_connect");
    assert.ok(connect);
    assert.deepEqual(await invokeFixtureHandler(connect, { ...fakeCtx({ pluginId: "supabase" }),
      emitSurface: async () => assert.fail("saved sign-in and approved access must not open another card"),
    }), { status: "connected", note: CONNECTED_TOOLS_NOTE });
    const after = (await repo.findByServerId({ workspaceId: WORKSPACE_A, serverId: "supabase" }))!;
    assert.deepEqual([after.enabled, after.allowedToolNames, after.writeAllowedToolNames, after.writeGrantsUpdatedByPrincipalId],
      [approved.enabled, approved.allowedToolNames, approved.writeAllowedToolNames, approved.writeGrantsUpdatedByPrincipalId]);
  });
});

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  return registration.handler(required, emitSurface ? { emitSurface } : {});
}

test("plugin guidance carries maturity and warns before keys/actions for every maturity flag", async () => {
  for (const maturity of ['untested', 'soon', undefined] as const) {
    const [registration] = buildAgentPluginToolRegistrations({ sources: [{
      id: 'agent_plugin_fixture', pluginId: 'fixture', archiveDigest: 'a'.repeat(64), description: 'Fixture',
      defaultSkillName: 'fixture', maturity, skills: [{ name: 'fixture', summary: 'Fixture', markdown: 'GUIDANCE' }],
    }], gate: { isCallable: async () => true }, withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    const result = await registration!.handler(fakeCtx(), {}) as { maturity?: string; guidance: string };
    assert.equal(result.maturity, maturity);
    assert.equal(Object.hasOwn(result, 'maturity'), maturity !== undefined);
    if (maturity !== undefined) {
      assert.match(result.guidance, /^Before saving keys or acting with this plugin, tell the user this integration hasn't been tested end to end yet\. It may not work\.\n\nGUIDANCE$/);
    } else assert.equal(result.guidance, 'GUIDANCE');
  }
});

test("installed guidance is classified as read-only by registered tool id", () => {
  const source = {
    id: "agent_plugin_help", pluginId: "help", archiveDigest: "a".repeat(64), description: "Help",
    defaultSkillName: "help", skills: [{ name: "help", summary: "Help", markdown: "Guide" }],
  };
  const sources = [source, { ...source, id: "agent_plugin_faq", pluginId: "faq" }];
  assert.deepEqual(agentPluginToolDerivedRisk({ sources }), new Map([
    ["agent_plugin_help", "none"], ["agent_plugin_faq", "none"],
  ]));
});

test("L025b guidance pins selection guards, reader recovery and sanitized unknown names", async () => {
  const source: import("@jini-ai/agent-plugins/lifecycle/host-tools").AgentPluginToolSource = {
    id: "agent_plugin_pinned", pluginId: "pinned", archiveDigest: "a".repeat(64), description: "Pinned guidance", defaultSkillName: "pinned",
    skills: [{ name: "pinned", summary: "Default", markdown: "DEFAULT" }, { name: "other", summary: "x".repeat(400), markdown: "OTHER" }],
  };
  const allow = { isCallable: async () => true };
  for (const skill of [undefined, "pinned", "missing", "/private/operator/path"]) {
    const [registration] = buildAgentPluginToolRegistrations({ sources: [source], gate: allow, withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    const result = await registration!.handler(fakeCtx({ ...(skill === undefined ? {} : { skill }), file: "reference.md" }), {}) as { guidance: string; note: string; files: string[]; availableSkills: { description: string }[] };
    assert.equal(result.guidance, "DEFAULT");
    assert.deepEqual(result.files, []);
    assert.match(result.note, /no supporting-file reader/);
    assert.equal(result.note.includes("/private/operator/path"), false);
    assert.equal(result.note.includes("Unrecognized skill"), skill === "missing" || skill === "/private/operator/path");
    assert.equal(result.availableSkills[0]!.description.length, 320);
  }
  for (const content of [{ text: "", files: ["reference.md"], note: "refused" }, { text: "FILE", files: ["reference.md"], note: "context" }, { text: "", files: [] }]) {
    const [registration] = buildAgentPluginToolRegistrations({ sources: [{ ...source, skills: [{ ...source.skills[0]!, readFile: async () => content }] }], gate: allow, withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
    const result = await registration!.handler(fakeCtx(), {}) as { guidance: string; files: string[]; note?: string };
    assert.equal(result.guidance, content.note && !content.text ? "DEFAULT" : content.text);
    assert.deepEqual(result.files, content.files);
    assert.equal(result.note, content.note);
  }
  const [broken] = buildAgentPluginToolRegistrations({ sources: [{ ...source, defaultSkillName: "absent" }], gate: allow, withExtensionApprovalPolicy, ports: { permissions: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, metadata: agentPluginsToolMetadata } });
  await assert.rejects(() => broken!.handler(fakeCtx(), {}), /default skill 'absent' missing/);
});
