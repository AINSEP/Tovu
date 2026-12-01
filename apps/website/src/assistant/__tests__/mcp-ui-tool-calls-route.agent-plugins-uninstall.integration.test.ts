import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { createToolRegistry, type SurfaceEmission } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";

import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { forceRemove } from "../../features/agent-plugins/__tests__/fixtures/force-remove.js";
import { installAgentPlugin, type AgentPluginArchiveEntry } from "../../features/agent-plugins/lifecycle.js";
import type { InstalledAgentPlugin } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";
import { resolveAgentPluginLayout } from "../../features/agent-plugins/layout.js";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { buildPluginsRegistrations, type PluginsToolDeps } from "../../__tests__/support/plugin-tool-host.js";
import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { MCP_UI_TOOL_CALLS_PATH, registerMcpUiToolCallsRoute } from "../mcp-ui-tool-calls-route.js";
import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file Route-level allowlist proof for `plugins_uninstall`'s Agent Plugin branch's confirmation
 * dialog, modeled on `mcp-ui-tool-calls-route.media-trash-asset.integration.test.ts`. Only the real
 * `MCP_UI_TOOL_CALLS_PATH` route consults `isMcpUiToolCallAllowed`, so a tool can register, render a
 * correct dialog and pass every handler-level test while every real Confirm/Cancel click 403s — the
 * way `media_trash_asset` and `external_mcp_save` both shipped once. One named test per decision, so
 * a broken allowlist entry fails by name.
 *
 * RETARGETED (S4, 2026-09-24): this file used to prove the deleted standalone `agent_plugins_uninstall`
 * tool, built through the now-deleted `buildAgentPluginUninstallRegistrations`. Both plugin families'
 * uninstall now redeem through the ONE `plugins_uninstall` tool
 * (`../../__tests__/support/plugin-tool-host.js.ts`), so this proof moves to that tool's registry, with
 * `family: "agent-plugin"` picking the same branch the deleted tool used to be. The asserts below are
 * moved, not rewritten — only the registry-building fixture and the tool id/input changed.
 */

const WORKSPACE_ID = "88888888-8888-4888-8888-888888888888";
const PRINCIPAL = "principal-admin-1";
const PLUGIN_ID = "operator-plugin";
const TOOL_ID = "plugins_uninstall";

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

/** Installs one real operator plugin under a temp `TOVU_AGENT_PLUGINS_DIR` — the directory the
 *  handler resolves at call time. */
async function withInstalledPlugin<T>(fn: (installed: InstalledAgentPlugin) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-mcp-ui-agent-plugins-uninstall-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    const archive = new Uint8Array(Buffer.from("mcp-ui-agent-plugins-uninstall-route"));
    const entries = [
      fileEntry("plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: PLUGIN_ID, version: "1.0.0" })),
      fileEntry(`skills/${PLUGIN_ID}/SKILL.md`, `# ${PLUGIN_ID}\n`),
    ];
    const installed = await installAgentPlugin({
      archive,
      expectedSha256: createHash("sha256").update(archive).digest("hex"),
      archiveReader: {
        async *entries() {
          yield* entries;
        },
      },
      layout: resolveAgentPluginLayout({ siteDir: dir }),
      workspaceId: WORKSPACE_ID,
    });
    return await fn(installed);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
}

/** A full `PluginsToolDeps` — `plugins_uninstall`'s Agent Plugin branch reads only `authorize` and
 *  `workspaceId` (`AgentPluginUninstallToolDeps`, `@jini-ai/agent-plugins/site/uninstall-tool`), but the merged
 *  tool's own type is the wider `PluginsToolDeps`, so this fixture satisfies it for real rather than
 *  casting — every other field below is never invoked by this test's own path. */
function buildToolExecutor(surfaceExchanges: SurfaceExchangeStore) {
  const keyring = new InMemoryKeyring();
  const deps: PluginsToolDeps = testSiteLayoutContext({
    authorize: async () => ({ allowed: true, reason: "matched" }),
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.now() },
    idGen: { newId: () => "id-1" },
    changeSets: new InMemoryChangeSetRepo(),
    outbox: { enqueue: async () => undefined, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
    pluginActivationRepo: new InMemoryPluginActivationRepo(),
    discoverPlugins: async () => [],
    onPluginEnabled: async () => undefined,
    onPluginDisabled: () => undefined,
    removePlugin: async () => {
      throw new Error("removePlugin must not be called by the agent-plugin family's uninstall branch");
    },
    externalMcpServerRepo: new InMemoryExternalMcpServerRepo(),
    siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring }),
    siteAssistantSecretKeyring: keyring,
  });
  const registry = createToolRegistry({});
  for (const registration of buildPluginsRegistrations(deps, { surfaceExchanges })) {
    registry.register(registration);
  }
  return createToolExecutor({ registry });
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — the way the rendered iframe would. */
function exchangeIdFromEmission(emission: SurfaceEmission): string {
  const resource = (emission.payload as { resource?: { resource?: { text?: string } } }).resource;
  assert.ok(resource, "the emitted surface must contain a resource");
  assert.ok(resource.resource, "the emitted resource must contain its body");
  const html = resource.resource.text;
  assert.ok(typeof html === "string", "the emitted resource must contain HTML text");
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

const DECISIONS = [
  { decision: "confirm", expectUninstalled: true },
  { decision: "cancel", expectUninstalled: false },
] as const;

test("installing the same plugin in two isolated roots preserves the outer installation and restores its environment", async () => {
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  let innerPackageRoot = "";
  let outerPackageRoot = "";
  await withInstalledPlugin(async (outer) => {
    outerPackageRoot = outer.packageRoot;
    const outerDirectory = process.env.TOVU_AGENT_PLUGINS_DIR;
    await withInstalledPlugin(async (inner) => {
      innerPackageRoot = inner.packageRoot;
      assert.notEqual(inner.packageRoot, outer.packageRoot);
      assert.notEqual(process.env.TOVU_AGENT_PLUGINS_DIR, outerDirectory);
      assert.equal((await stat(inner.packageRoot)).isDirectory(), true);
      assert.equal((await stat(outer.packageRoot)).isDirectory(), true);
    });
    assert.equal(process.env.TOVU_AGENT_PLUGINS_DIR, outerDirectory);
    await assert.rejects(stat(innerPackageRoot), { code: "ENOENT" });
    assert.equal((await stat(outer.packageRoot)).isDirectory(), true);
  });
  assert.equal(process.env.TOVU_AGENT_PLUGINS_DIR, previous);
  await assert.rejects(stat(outerPackageRoot), { code: "ENOENT" });
});

for (const { decision, expectUninstalled } of DECISIONS) {
  test(`real round trip: a browser '${decision}' click for plugins_uninstall (family: agent-plugin) is admitted by the allowlist (202, not 403) and resolves the parked call`, async (t) => {
    await withInstalledPlugin(async (installed) => {
      const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
      const toolExecutor = buildToolExecutor(surfaceExchanges);

      let resolveEmission!: (emission: SurfaceEmission) => void;
      const firstEmission = new Promise<SurfaceEmission>((resolve) => {
        resolveEmission = resolve;
      });
      const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: TOOL_ID, input: { family: "agent-plugin", pluginId: PLUGIN_ID } }, { emitSurface: async (emission: SurfaceEmission) => {
          resolveEmission(emission);
        } });
      // The handler reads the disk before it raises the dialog; `execute` never rejects for a handler
      // failure, so racing it against the emission cannot leak an unhandled rejection.
      const first = await Promise.race([firstEmission.then((emission) => ({ emission })), pending.then((settled) => ({ settled }))]);
      assert.ok("emission" in first, `the call settled without raising a dialog: ${JSON.stringify(first)}`);

      const app = express();
      app.use(express.json());
      registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
      const baseUrl = await startTestServer(app, t);

      const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
        body: JSON.stringify({ toolName: TOOL_ID, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeIdFromEmission(first.emission), decision } }),
      });
      const body = (await res.json()) as { delivered?: boolean };

      // Load-bearing: without the id in MCP_UI_REDEEMABLE_TOOL_IDS the route refuses with 403
      // TOOL_NOT_ALLOWLISTED before it ever touches the exchange.
      assert.equal(res.status, 202, `expected the allowlist to accept this delivery: ${JSON.stringify(body)}`);
      assert.equal(body.delivered, true);

      const executed = await pending;
      assert.equal(executed.status, "completed", `the parked call must resolve completed: ${JSON.stringify(executed)}`);
      const output = executed.output as { uninstalled: boolean; cancelled: boolean };
      assert.equal(output.uninstalled, expectUninstalled);
      assert.equal(output.cancelled, !expectUninstalled);
      if (expectUninstalled) {
        await assert.rejects(() => stat(installed.packageRoot), "a confirmed uninstall must remove the package");
      } else {
        assert.equal((await stat(installed.packageRoot)).isDirectory(), true, "a cancelled uninstall must leave the package");
      }
    });
  });
}
