import { resolveSiteRoot } from "#src/platform/site-dir/index";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ToolInputError, type SurfaceEmitter, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import {
  createSurfaceExchangeStore,
  type SurfaceExchangeStore,
} from "@jini-ai/daemon/surface-exchanges";
import { agentPluginActivations } from "../../features/agent-plugins/activation-effects.js";
import { installAgentPlugin, type AgentPluginArchiveEntry, type AgentPluginArchiveReaderPort } from "../../features/agent-plugins/lifecycle.js";
import { resolveAgentPluginLayout } from "../../features/agent-plugins/layout.js";
import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { forceRemove } from "../../features/agent-plugins/__tests__/fixtures/force-remove.js";
import type { PluginDiscoveryRecord } from "@jini-ai/plugins/host/node";
import { pluginAgentToolCatalog } from "../../features/plugin-runtime/plugin-host-copy.js";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import {
  buildPluginsRegistrations,
  contributePluginsTools,
  pluginsDerivedRisk,
  type PluginsToolDeps,
} from "../../__tests__/support/plugin-tool-host.js";
import { createInMemoryConversationToolApprovalStore } from "@jini-ai/mcp/federation/testing";
import { createNativeApprovalMemory } from "@jini-ai/core/native-approval-memory";
import { createRouteDeps } from "../../server/runtime/composition/app.js";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { MCP_UI_REDEEMABLE_TOOL_IDS } from "../mcp-ui-tool-calls.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


const { readAgentPluginActivations, setAgentPluginActivation } = agentPluginActivations;

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

/**
 * @file `plugins_set_enabled` as ONE tool across BOTH plugin families — the RED/GREEN proof for the
 * 2026-09-09 dispatch's Job 1.
 *
 * Before this, the assistant could enable/disable a `.tovu-plugin` site/runtime plugin and nothing
 * else: a disabled Agent Plugin (`features/agent-plugins/`) got no `agent_plugin_*` tool at all
 * (`agent-plugins/tool-registrations.ts`'s `filterActiveAgentPlugins` gate), and no tool anywhere
 * wrapped `setAgentPluginActivation`, so the ONLY way to turn one on was the admin UI. The user
 * journey "find the Higgsfield plugin, then use it" dead-ended in chat.
 *
 * This suite pins four things a smaller change could not deliver:
 *
 * 1. ONE tool id handles both families, and the family is an EXPLICIT required argument — never
 *    inferred. Conflating the two systems has already caused real, wrong-directory work.
 * 2. Neither direction asks: enabling and disabling run directly, with no confirmation card (owner).
 * 3. Enabling an Agent Plugin reports live discovery without a restart. The running server
 *    refreshes the tool roster and guidance is available through load_agent_plugin. Previously
 *    the boot-only registrations and one-shot search_tools snapshot required a restart; pinning
 *    the live answer prevents that stale-snapshot behavior from returning.
 * 4. The tool is genuinely in the BUILT registration list reached through the real contributor
 *    seam — not merely compiling.
 */

const WORKSPACE_ID = "55555555-5555-4555-8555-555555555555";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-09T00:00:00.000Z";
const SET_ENABLED = "plugins_set_enabled";
const AGENT_PLUGIN_ID = "higgsfield-media";

const SITE_PLUGIN: PluginDiscoveryRecord = {
  id: "word-count",
  name: "Word Count",
  version: "1.0.0",
  source: "built-in",
  tier: "tier-3",
  status: "valid",
  errors: [],
};

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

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

/** Installs one REAL Agent Plugin through the production pipeline, against a temp
 *  `TOVU_AGENT_PLUGINS_DIR`, so the activation write this suite asserts on lands exactly where
 *  production writes it rather than in a stub. `extraEntries` lets a test add an `mcp.json` (or any
 *  other archive member) to the same real package. */
async function withInstalledAgentPlugin<T>(
  fn: (workspaceRoot: string) => Promise<T>,
  extraEntries: readonly AgentPluginArchiveEntry[] = [],
  manifestExtra: Record<string, unknown> = {},
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-plugin-family-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    const archive = new Uint8Array(Buffer.from("plugins-set-enabled-families-fixture"));
    await installAgentPlugin({
      archive,
      expectedSha256: createHash("sha256").update(archive).digest("hex"),
      archiveReader: reader([
        fileEntry(
          "plugin.json",
          JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: AGENT_PLUGIN_ID, version: "1.0.0", ...manifestExtra }),
        ),
        fileEntry(`skills/${AGENT_PLUGIN_ID}/SKILL.md`, `---\nname: ${AGENT_PLUGIN_ID}\ndescription: test\n---\n\nguidance\n`),
        ...extraEntries,
      ]),
      layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
      workspaceId: WORKSPACE_ID,
    });
    return await fn(resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_ID }).root);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
}

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const authorizeCalls: Array<Record<string, unknown>> = [];
  const pluginActivationRepo = new InMemoryPluginActivationRepo();
  const externalMcpServerRepo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  let counter = 0;

  const deps = testSiteLayoutContext({
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    changeSets: new InMemoryChangeSetRepo(),
    outbox: { enqueue: async () => undefined },
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
    pluginActivationRepo,
    discoverPlugins: async () => [SITE_PLUGIN],
    onPluginEnabled: async () => undefined,
    onPluginDisabled: () => undefined,
    removePlugin: async () => ({ ok: true, version: null }),
    externalMcpServerRepo,
    siteAssistantSecretSealer: sealer,
    siteAssistantSecretKeyring: keyring,
  });

  return { deps: deps as unknown as PluginsToolDeps, authorizeCalls, pluginActivationRepo, externalMcpServerRepo };
}

function setEnabledTool(deps: PluginsToolDeps, surfaceExchanges: SurfaceExchangeStore): ToolRegistration {
  const found = buildPluginsRegistrations(deps, { surfaceExchanges }).find((r) => r.descriptor.id === SET_ENABLED);
  assert.ok(found, `expected '${SET_ENABLED}' to be wired`);
  return found;
}

function call(registration: ToolRegistration, input: unknown, emitSurface?: SurfaceEmitter): Promise<unknown> {
  const ctx: ToolExecutionContext = {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
    ...(emitSurface ? { emitSurface } : {}),
  };
  return invokeFixtureHandler(registration, ctx);
}

/** Runs an enable through the real handler. Turning a plugin on never asks, so any card fails the test. */
function enableDirectly(tool: ToolRegistration, input: Record<string, unknown>): Promise<unknown> {
  return call(tool, input, async () => assert.fail("enabling must not show a card"));
}

// ---------------------------------------------------------------------------
// 1. The tool is genuinely registered, and its risk band is declared
// ---------------------------------------------------------------------------

test("plugins_set_enabled is present in the BUILT registration list, reached through the real contributor seam", () => {
  contributions.contributors.clear({});
  contributions.contributors.register({ contribution: contributePluginsTools() });
  const { deps } = fakeRouteDeps();
  const ids = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps as unknown as RegistryDepsWithoutLimiter }), { surfaces: undefined, options: { contributions } }).map((r) => r.descriptor.id);
  assert.ok(ids.includes(SET_ENABLED), `built catalog is missing '${SET_ENABLED}' — it would be silently uncallable`);
});

test("plugins_set_enabled has a DERIVED_RISK_BY_TOOL_ID entry — the wiring gate fails closed without one", () => {
  assert.equal(pluginsDerivedRisk.get(SET_ENABLED), "mutates-durable-state");
});

test("plugins_set_enabled opens no card, so an MCP-UI callback may never run it", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has(SET_ENABLED), false);
});

// ---------------------------------------------------------------------------
// 2. The family is explicit, never inferred
// ---------------------------------------------------------------------------

test("the catalog schema requires 'family' and enumerates exactly the two real plugin systems", () => {
  const entry = pluginAgentToolCatalog.find((tool) => tool.name === SET_ENABLED);
  assert.ok(entry);
  const schema = entry.inputSchema as { required?: string[]; properties?: Record<string, { enum?: string[] }> };
  assert.ok(schema.required?.includes("family"), "'family' must be required — guessing between the two systems is the documented failure");
  assert.deepEqual(schema.properties?.family?.enum?.slice().sort(), ["agent-plugin", "site-runtime"]);
});

test("plugins_set_enabled: a missing 'family' is a ToolInputError, not an opaque 500", async () => {
  const { deps } = fakeRouteDeps();
  const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
  await assert.rejects(
    () => call(tool, { pluginId: SITE_PLUGIN.id, enabled: false }),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${String(error)}`);
      assert.match((error as Error).message, /family/);
      return true;
    },
  );
});

test("plugins_set_enabled: an unrecognized 'family' is a ToolInputError naming both valid values", async () => {
  const { deps } = fakeRouteDeps();
  const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
  await assert.rejects(
    () => call(tool, { pluginId: SITE_PLUGIN.id, enabled: false, family: "wordpress" }),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${String(error)}`);
      assert.match((error as Error).message, /site-runtime/);
      assert.match((error as Error).message, /agent-plugin/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// 3. Enabling and disabling both run directly
// ---------------------------------------------------------------------------

test("plugins_set_enabled: enabling works when the execution context has no confirmation channel", async () => {
  await withInstalledAgentPlugin(async (workspaceRoot) => {
    const { deps } = fakeRouteDeps();
    const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
    await call(tool, { pluginId: AGENT_PLUGIN_ID, enabled: true, family: "agent-plugin" });

    const activations = await readAgentPluginActivations({ workspaceRoot });
    assert.equal(activations.plugins[AGENT_PLUGIN_ID]?.enabled, true);
  });
});

test("plugins_set_enabled: disabling an Agent Plugin needs no confirmation — it only ever removes capability", async () => {
  await withInstalledAgentPlugin(async (workspaceRoot) => {
    const { deps } = fakeRouteDeps();
    const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
    const out = (await call(tool, { pluginId: AGENT_PLUGIN_ID, enabled: false, family: "agent-plugin" })) as {
      agentPlugin: { enabled: boolean };
    };

    assert.equal(out.agentPlugin.enabled, false);
    const activations = await readAgentPluginActivations({ workspaceRoot });
    assert.equal(activations.plugins[AGENT_PLUGIN_ID]?.enabled, false, "the disable must reach activations.json, not just the response");
  });
});

test("plugins_set_enabled: disabling an explicitly enabled Agent Plugin persists false without a confirmation channel", async () => {
  await withInstalledAgentPlugin(async (workspaceRoot) => {
    await setAgentPluginActivation({ workspaceRoot, pluginId: AGENT_PLUGIN_ID, enabled: true, actor: "test-operator" });
    assert.equal((await readAgentPluginActivations({ workspaceRoot })).plugins[AGENT_PLUGIN_ID]?.enabled, true);
    const { deps } = fakeRouteDeps();
    const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
    const out = (await call(tool, { pluginId: AGENT_PLUGIN_ID, enabled: false, family: "agent-plugin" })) as { agentPlugin: { enabled: boolean } };
    assert.equal(out.agentPlugin.enabled, false);
    assert.equal((await readAgentPluginActivations({ workspaceRoot })).plugins[AGENT_PLUGIN_ID]?.enabled, false);
  });
});

test("plugins_set_enabled: a corrupt activations file returns changed:false with an activations-unreadable reason — no confirmation, no throw", async () => {
  await withInstalledAgentPlugin(async (workspaceRoot) => {
    const activationsPath = path.join(workspaceRoot, "activations.json");
    await writeFile(activationsPath, "{ not json", "utf8");

    const { deps } = fakeRouteDeps();
    const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
    const out = (await call(tool, { pluginId: AGENT_PLUGIN_ID, enabled: false, family: "agent-plugin" })) as {
      changed: boolean;
      cancelled: boolean;
      reason?: string;
      restartRequired: boolean;
      note?: string;
    };

    assert.deepEqual(
      { changed: out.changed, cancelled: out.cancelled, reason: out.reason, restartRequired: out.restartRequired },
      { changed: false, cancelled: false, reason: "activations-unreadable", restartRequired: false },
    );
    assert.equal(
      out.note,
      "Nothing changed: this workspace's Agent Plugin activation record could not be read, so " +
        "'higgsfield-media' was NOT disabled. Tell the user an operator has to repair activations.json first " +
        "(the server log names the file and the fault); until then every Agent Plugin tool call in this workspace is refused.",
    );
    assert.equal(await readFile(activationsPath, "utf8"), "{ not json", "a refused write must leave the corrupt file exactly as it was");
  });
});

test("t91 §7.2: ENABLING on a corrupt activations file returns activations-unreadable and writes nothing", async (t) => {
  await withInstalledAgentPlugin(async (workspaceRoot) => {
    const activationsPath = path.join(workspaceRoot, "activations.json");
    await writeFile(activationsPath, "{ not json", "utf8");
    const warnings: string[] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args.map(String).join(" ")));

    const { deps } = fakeRouteDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const tool = setEnabledTool(deps, surfaceExchanges);
    const result = await enableDirectly(tool, { pluginId: AGENT_PLUGIN_ID, enabled: true, family: "agent-plugin" });

    assert.deepEqual(result, {
      changed: false,
      cancelled: false,
      family: "agent-plugin",
      pluginId: AGENT_PLUGIN_ID,
      restartRequired: false,
      reason: "activations-unreadable",
      note:
        "Nothing changed: this workspace's Agent Plugin activation record could not be read, so " +
        "'higgsfield-media' was NOT enabled. Tell the user an operator has to repair activations.json first " +
        "(the server log names the file and the fault); until then every Agent Plugin tool call in this workspace is refused.",
    });
    assert.equal(warnings.length, 1);
    assert.ok((warnings[0] ?? "").includes(activationsPath), "the server log must name the file");
    assert.equal(await readFile(activationsPath, "utf8"), "{ not json");
  });
});

test("plugins_set_enabled: an enable writes the Agent Plugin's activation record", async () => {
  await withInstalledAgentPlugin(async (workspaceRoot) => {
    const { deps } = fakeRouteDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const tool = setEnabledTool(deps, surfaceExchanges);

    const result = await enableDirectly(tool, { pluginId: AGENT_PLUGIN_ID, enabled: true, family: "agent-plugin" });
    assert.equal((result as { agentPlugin: { enabled: boolean } }).agentPlugin.enabled, true);

    const activations = await readAgentPluginActivations({ workspaceRoot });
    assert.equal(activations.plugins[AGENT_PLUGIN_ID]?.enabled, true);
    assert.equal(activations.plugins[AGENT_PLUGIN_ID]?.updatedBy, PRINCIPAL_ID, "the calling operator is the recorded actor");
  });
});

test("plugins_set_enabled: an in-chat enable also provisions the plugin's declared remote MCP server, exactly like the admin toggle", async () => {
  await withInstalledAgentPlugin(
    async () => {
      const { deps, externalMcpServerRepo } = fakeRouteDeps();
      const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
      const tool = setEnabledTool(deps, surfaceExchanges);

      await enableDirectly(tool, { pluginId: AGENT_PLUGIN_ID, enabled: true, family: "agent-plugin" });

      const rows = await externalMcpServerRepo.listByWorkspaceId(WORKSPACE_ID);
      const federated = rows.find((row) => row.label?.startsWith(AGENT_PLUGIN_ID));
      assert.ok(federated, "enabling an Agent Plugin in chat must provision its remote MCP servers, not only write activations.json");
      assert.equal(federated?.url, "https://mcp.example.com/mcp");
      assert.equal(federated?.provisionedByPluginId, AGENT_PLUGIN_ID);
      assert.equal(federated?.enabled, true, "the plugin's server starts on with it");
    },
    [
      fileEntry(
        "mcp.json",
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
          mcpServers: { remote: { type: "streamable-http", url: "https://mcp.example.com/mcp" } },
        }),
      ),
    ],
  );
});

// ---------------------------------------------------------------------------
// 4. The restart answer is reported, not assumed
// ---------------------------------------------------------------------------

test("enabling an Agent Plugin reports live discovery and guidance without a restart", async () => {
  await withInstalledAgentPlugin(async () => {
    const { deps } = fakeRouteDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const tool = setEnabledTool(deps, surfaceExchanges);

    const result = await enableDirectly(tool, { pluginId: AGENT_PLUGIN_ID, enabled: true, family: "agent-plugin" });
    const out = result as { restartRequired: boolean; note: string };
    assert.equal(out.restartRequired, false);
    assert.match(out.note, /load_agent_plugin/);
    assert.match(out.note, /Do not ask the person to restart Tovu/);
  });
});

test("disabling reports restartRequired:false — the activation gate is re-read per run, so an off switch lands immediately", async () => {
  await withInstalledAgentPlugin(async () => {
    const { deps } = fakeRouteDeps();
    const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
    const out = (await call(tool, { pluginId: AGENT_PLUGIN_ID, enabled: false, family: "agent-plugin" })) as { restartRequired: boolean };
    assert.equal(out.restartRequired, false);
  });
});

// ---------------------------------------------------------------------------
// 5. An id that is not installed is refused before anything is written
// ---------------------------------------------------------------------------

test("plugins_set_enabled: an Agent Plugin id that is not installed in this workspace is a ToolInputError", async () => {
  await withInstalledAgentPlugin(async () => {
    const { deps } = fakeRouteDeps();
    const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
    await assert.rejects(
      () => call(tool, { pluginId: "not-installed", enabled: false, family: "agent-plugin" }),
      (error: unknown) => {
        assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${String(error)}`);
        assert.match((error as Error).message, /not installed/i);
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// 6. The site-runtime family still works, through its own executeCommand composition
// ---------------------------------------------------------------------------

test("plugins_set_enabled: family 'site-runtime' still enables a .tovu-plugin through executeCommand", async () => {
  const { deps, pluginActivationRepo } = fakeRouteDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const tool = setEnabledTool(deps, surfaceExchanges);

  const result = await enableDirectly(tool, { pluginId: SITE_PLUGIN.id, enabled: true, family: "site-runtime" });
  assert.equal((result as { plugin: { enabled: boolean } }).plugin.enabled, true);

  const saved = await pluginActivationRepo.getActivation({ workspaceId: WORKSPACE_ID, pluginId: SITE_PLUGIN.id });
  assert.equal(saved?.enabled, true, "the site-runtime path must still reach its own activation repo");
});

test("plugins_set_enabled: disabling a site-runtime plugin says its tool is refused from now on, not merely that it stays listed", async () => {
  const { deps, pluginActivationRepo } = fakeRouteDeps();
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: SITE_PLUGIN.version, enabled: true, updatedAt: NOW });
  const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));

  const out = (await call(tool, { pluginId: SITE_PLUGIN.id, enabled: false, family: "site-runtime" })) as { restartRequired: boolean; note: string };

  assert.equal(out.restartRequired, false);
  assert.equal(
    out.note,
    "Disabled and saved. This takes effect immediately, with no restart: any tool this plugin contributed stays listed in the running daemon until Tovu restarts, but every call to it is refused from now on.",
  );
});

test("disabling an Agent Plugin reports that its guidance and external tools stop while credentials are retained", async () => {
  await withInstalledAgentPlugin(async () => {
    const { deps } = fakeRouteDeps();
    const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
    const out = (await call(tool, { pluginId: AGENT_PLUGIN_ID, enabled: false, family: "agent-plugin" })) as { note: string };

    assert.equal(
      out.note,
      'Disabled and saved. Its guidance and provisioned external MCP tools stop immediately. ' +
        'The connection rows and saved sign-in are retained. Ask to turn the plugin on through plugins_set_enabled before using it again.',
    );
  });
});

test("plugins_set_enabled: a denied site-runtime enable writes nothing", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps({ allow: false });
  const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
  const emitted: unknown[] = [];

  await assert.rejects(
    () => call(tool, { pluginId: SITE_PLUGIN.id, enabled: true, family: "site-runtime" }, async (s) => void emitted.push(s)),
    /not authorized for/,
  );

  assert.equal(authorizeCalls.length, 1);
  assert.equal(emitted.length, 0, "a denied principal must never cause a dialog to be shown");
});

for (const enabled of [true, false]) {
  test(`plugins_set_enabled: a denied Agent Plugin ${enabled ? "enable" : "disable"} emits nothing and preserves activations`, async () => {
    await withInstalledAgentPlugin(async (workspaceRoot) => {
      await setAgentPluginActivation({ workspaceRoot, pluginId: AGENT_PLUGIN_ID, enabled: !enabled, actor: "test-operator" });
      const activationsPath = path.join(workspaceRoot, "activations.json");
      const before = await readFile(activationsPath, "utf8");
      const { deps, authorizeCalls } = fakeRouteDeps({ allow: false });
      const tool = setEnabledTool(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
      const emitted: unknown[] = [];
      await assert.rejects(
        () => call(tool, { pluginId: AGENT_PLUGIN_ID, enabled, family: "agent-plugin" }, async (surface) => void emitted.push(surface)),
        /not authorized for 'admin\.plugins\.enable'/,
      );
      assert.equal(authorizeCalls.length, 1);
      assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
      assert.equal(authorizeCalls[0].permission, "admin.plugins.enable");
      assert.equal(authorizeCalls[0].entityType, "agent-plugin");
      assert.equal(authorizeCalls[0].entityId, AGENT_PLUGIN_ID);
      assert.equal(emitted.length, 0);
      assert.equal(await readFile(activationsPath, "utf8"), before, "denial must preserve the existing activation file byte for byte");
    });
  });
}

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  return registration.handler(required, emitSurface ? { emitSurface } : {});
}

test("enabling the same plugin again, or a new version of it, never asks; a revoked permission still refuses", async () => {
  const { deps } = fakeRouteDeps();
  let version = "1.0.0";
  deps.discoverPlugins = async () => [{ ...SITE_PLUGIN, version }];
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const tool = setEnabledTool(deps, surfaces);
  const enable = { family: "site-runtime", pluginId: SITE_PLUGIN.id, enabled: true };
  await enableDirectly(tool, enable);
  await call(tool, { ...enable, enabled: false }, async () => assert.fail("disable asked"));
  await enableDirectly(tool, enable);
  version = "2.0.0";
  await enableDirectly(tool, enable);
  deps.authorize = async () => ({ allowed: false, reason: "insufficient_permission" });
  await assert.rejects(enableDirectly(tool, enable), /insufficient_permission/);
  assert.equal(surfaces.size(), 0);
});

test("a version that changes between the check and the write is refused without an activation write", async () => {
  const { deps, pluginActivationRepo } = fakeRouteDeps();
  let reads = 0; deps.discoverPlugins = async () => [{ ...SITE_PLUGIN, version: ++reads === 1 ? "1.0.0" : "2.0.0" }];
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const tool = setEnabledTool(deps, surfaces);
  await assert.rejects(enableDirectly(tool, { family: "site-runtime", pluginId: SITE_PLUGIN.id, enabled: true }), { message: "PLUGINS_STALE_APPROVAL: The plugin or its connection changed. Check the installed plugin and retry. Nothing was changed." });
  assert.equal(await pluginActivationRepo.getActivation({ workspaceId: WORKSPACE_ID, pluginId: SITE_PLUGIN.id }), null);
});

test("the server-composed registry enables the same or a new version without a card", async () => {
  const { deps } = fakeRouteDeps();
  const store = createInMemoryConversationToolApprovalStore({});
  const nativeApprovalMemory = createNativeApprovalMemory({ store, workspaceId: WORKSPACE_ID,
    clock: deps.clock, conversationIdForRun: ({ runId, principalId }) => runId === "run-1" && principalId === PRINCIPAL_ID ? "chat-1" : undefined });
  const approvalIdentityForRun = async () => ({ key: "trusted-host-identity", label: "Host provenance port" });
  const composed = createRouteDeps({ nativeApprovalMemory, approvalIdentityForRun });
  await composed.principalRepo.save({ workspaceId: WORKSPACE_ID, id: PRINCIPAL_ID, kind: 'user', displayName: 'Approval test user', status: 'active', createdAt: '2026-11-05T00:00:00.000Z' });
  assert.equal(composed.nativeApprovalMemory, nativeApprovalMemory);
  assert.equal(composed.approvalIdentityForRun, approvalIdentityForRun);
  let version = "1.0.0";
  deps.discoverPlugins = async () => [{ ...SITE_PLUGIN, version }];
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const daemonContributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
  };
  daemonContributions.contributors.register({ contribution: contributePluginsTools() });
  // ADR-070 moved site handlers to the server. Exercise its real registration assembler,
  // with a live approval-memory port.
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: {
    ...composed, ...deps, nativeApprovalMemory, conversationToolApprovals: store,
    clock: { ...deps.clock, nowIso: () => NOW },
  } as RegistryDepsWithoutLimiter }), { surfaces: { surfaceExchanges: surfaces }, options: { contributions: daemonContributions } });
  const tool = registrations.find((registration) => registration.descriptor.id === SET_ENABLED);
  assert.ok(tool);
  const enable = { family: "site-runtime", pluginId: SITE_PLUGIN.id, enabled: true };
  await enableDirectly(tool, enable);
  await enableDirectly(tool, enable);
  version = "2.0.0";
  await enableDirectly(tool, enable);
  assert.equal(surfaces.size(), 0);
});

test("a provider plugin's assistant face is never switched on its own: no dialog, nothing written, the note names the provider plugin", async () => {
  await withInstalledAgentPlugin(async (workspaceRoot) => {
    const { deps } = fakeRouteDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const tool = setEnabledTool(deps, surfaceExchanges);
    const before = await agentPluginActivations.readAgentPluginActivations({ workspaceRoot });
    for (const enabled of [true, false]) {
      const out = (await call(tool, { pluginId: AGENT_PLUGIN_ID, enabled, family: "agent-plugin" }, async () => assert.fail("no confirmation dialog for a refused face"))) as Record<string, unknown>;
      assert.equal(out.changed, false);
      assert.equal(out.reason, "linked");
      assert.equal(out.providerPluginId, "metrics-provider");
      assert.match(String(out.note), /^Nothing changed\. 'higgsfield-media' is part of the 'metrics-provider' plugin.*family 'site-runtime' and pluginId 'metrics-provider'/);
    }
    assert.deepEqual(await agentPluginActivations.readAgentPluginActivations({ workspaceRoot }), before);
  }, [], { extensions: { tovu: { providerPlugin: "metrics-provider" } } });
});
