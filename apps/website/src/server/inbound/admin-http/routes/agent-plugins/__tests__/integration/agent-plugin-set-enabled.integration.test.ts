import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { resolveSiteRoot } from "#src/platform/site-dir/index";
import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createNoopTracker } from "@jini-ai/diagnostics/observability";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";

// activation.ts was deleted; Jini owns the lifecycle, this host binding owns its effects.
import { agentPluginActivations } from "../../../../../../../features/agent-plugins/activation-effects.js";
const { readAgentPluginActivations, setAgentPluginActivation } = agentPluginActivations;
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { saveExternalMcpServer } from "../../../../../../../features/external-mcp/external-mcp-store.js";
import { AgentPluginUpdateError } from "@jini-ai/agent-plugins/lifecycle";
import { AgentPluginNotReadyError } from "@jini-ai/agent-plugins/site/soon-lock";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { createSiteRouteDeps } from "#src/server/runtime/composition/deps";
import { registerAuthRoutes, requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated, createCapturingResponse, extractRouteHandler, loginAsBarePrincipal } from "#src/server/__tests__/helpers/http-test-server";

import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { resolveAgentPluginRefs } from "../../../../../../../features/agent-plugins/lifecycle.js";
import {
  installAgentPlugin,
  type AgentPluginArchiveEntry,
  type AgentPluginArchiveReaderPort,
} from "../../../../../../../features/agent-plugins/lifecycle.js";
import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";
import { registerAgentPluginSetEnabledRoute } from "#src/server/runtime/composition/modules/agent-plugins-routes";
import type { AgentPluginsRouteDeps } from "../../deps.js";

/**
 * @file `AGENT_PLUGIN_SET_ENABLED` — `PATCH /api/admin/v1/workspaces/:workspaceId/agent-plugins/:pluginId`
 * (2026-09-09). Same real-install-under-a-temp-`TOVU_AGENT_PLUGINS_DIR` idiom as this folder's
 * `agent-plugins-http.integration.test.ts`, so neither test races another agent's writes to the
 * shared `sites/tovu-com` tree.
 *
 * The load-bearing assertion is the LAST one: a toggle is only worth shipping if the enable/disable
 * decision actually reaches the assistant. That test drives the production
 * `resolveAgentPluginRefs()` gate — the function the real run path calls — across a PATCH, and
 * proves the run's answer flips. A test that only re-read the JSON file would pass just as happily
 * against a toggle that wrote to a file nothing consumes.
 */

const WORKSPACE_A = "workspace-local";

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

function manifestJson(name: string, fields: { version?: string; description?: string; keywords?: readonly string[]; extensions?: unknown } = {}): string {
  return JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, ...fields });
}

async function withAgentPluginsDir<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-agent-plugin-set-enabled-test-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    // A successful install freezes its published package root read-only (`install.ts`'s
    // `freezeTree`), so a plain recursive `rm` fails EACCES — see `forceRemove`'s own header.
    await forceRemove(dir);
  }
}

async function installReal(
  pluginId: string,
  archiveSeed: string,
  fields: Parameters<typeof manifestJson>[1] = { version: "1.0.0", description: `The ${pluginId} package.`, keywords: ["demo"] },
) {
  const entries: AgentPluginArchiveEntry[] = [
    fileEntry("plugin.json", manifestJson(pluginId, fields)),
    fileEntry(`skills/${pluginId}/SKILL.md`, `---\nname: ${pluginId}\n---\n# ${pluginId}\nReal skill body.`),
  ];
  const archive = new Uint8Array(Buffer.from(archiveSeed));
  const digest = createHash("sha256").update(archive).digest("hex");
  return installAgentPlugin({
    archive,
    expectedSha256: digest,
    archiveReader: reader(entries),
    layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
    workspaceId: WORKSPACE_A,
  });
}

/** @returns The test app, plus the SAME `baseDeps` the route was wired with — 2026-09-10's MCP
 *  federation tests below read `baseDeps.externalMcpServerRepo` directly to assert on what the
 *  route actually wrote, the same way this file's other tests re-read `readAgentPluginActivations`
 *  rather than trusting the response body alone. */
function buildTestApp(overrides: Partial<Pick<AgentPluginsRouteDeps, "setAgentPluginEnabled">> = {}): { app: express.Express; baseDeps: ReturnType<typeof createRouteDeps>; incidents: ReturnType<typeof createRouteIncidentReporter> } {
  const incidents = createRouteIncidentReporter();
  // ONE `createRouteDeps()` call for both the auth stack and the route's deps — a second call
  // stands up a separate identity/policy store and the owner login would 403 against it. Same
  // reason `agent-plugins-http.integration.test.ts` threads `baseDeps.authorize` through.
  const baseDeps = createRouteDeps();
  const routeDeps: AgentPluginsRouteDeps = testSiteLayoutContext({
    tracker: createNoopTracker({}),
    // Pin the port so failure injection and the request use the same layout object.
    agentPluginLayout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
    workspaceId: baseDeps.workspaceId,
    authorize: baseDeps.authorize,
    clock: baseDeps.clock,
    externalMcpServerRepo: baseDeps.externalMcpServerRepo,
    siteAssistantSecretSealer: baseDeps.siteAssistantSecretSealer,
    siteAssistantSecretKeyring: baseDeps.siteAssistantSecretKeyring,
    ...overrides,
  });

  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps: baseDeps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(baseDeps));
  registerAgentPluginSetEnabledRoute({ errors: incidents.errors, app, deps: routeDeps });
  return { app, baseDeps, incidents };
}

/** Same shape as {@link installReal}, plus a real `mcp.json` declaring the given servers — for the
 *  2026-09-10 MCP-federation tests below, which need a plugin the route can actually federate. */
async function installRealWithMcp(pluginId: string, archiveSeed: string, mcpServers: Record<string, unknown>) {
  const entries: AgentPluginArchiveEntry[] = [
    fileEntry("plugin.json", manifestJson(pluginId, { version: "1.0.0", description: `The ${pluginId} package.` })),
    fileEntry(
      "mcp.json",
      JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers }),
    ),
  ];
  const archive = new Uint8Array(Buffer.from(archiveSeed));
  const digest = createHash("sha256").update(archive).digest("hex");
  return installAgentPlugin({
    archive,
    expectedSha256: digest,
    archiveReader: reader(entries),
    layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
    workspaceId: WORKSPACE_A,
  });
}

function patch(baseUrl: string, cookie: string, pluginId: string, body: unknown) {
  return fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE_A}/agent-plugins/${encodeURIComponent(pluginId)}`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("AGENT_PLUGIN_SET_ENABLED: enabling writes a real activation record and returns the updated row", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-a", { version: "1.0.0", extensions: { jini: { id: "jini/site-compliance", provides: ["outbound-mail"], displayName: "Example Mail", summary: "Send site mail." } } });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "site-compliance", enabled: false, actor: "test" });

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "site-compliance", { enabled: true });

    assert.equal(response.status, 200);
    const body = (await response.json()) as { agentPlugin: { pluginId: string; id: string; provides: string[]; displayName: string; summary: string; enabled: boolean; version: string | null; skills: Array<{ name: string }> } };
    assert.equal(body.agentPlugin.pluginId, "site-compliance");
    assert.equal(body.agentPlugin.id, "jini/site-compliance", "the enabled plugin retains its Jini publisher identity");
    assert.deepEqual(body.agentPlugin.provides, ["outbound-mail"]);
    assert.equal(body.agentPlugin.displayName, "Example Mail");
    assert.equal(body.agentPlugin.summary, "Send site mail.");
    assert.equal(body.agentPlugin.enabled, true, "the response reports the state just written, not the pre-write state");
    assert.equal(body.agentPlugin.version, "1.0.0", "the row is the same shape AGENT_PLUGINS_LIST returns, so the client can replace in place");
    assert.ok(body.agentPlugin.skills.some((skill) => skill.name === "site-compliance"));

    const persisted = await readAgentPluginActivations({ workspaceRoot: workspaceRoot });
    assert.equal(persisted.plugins["site-compliance"]?.enabled, true, "the decision survives on disk");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: production composition captures one event per activation change through the mailer", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-events");
    await installReal("linked-metrics", "seed-composition-linked", { extensions: { tovu: { id: "test/linked-metrics", providerPlugin: "metrics-provider" } } });
    const events: unknown[] = [];
    const tracker = createTracker({ productAnalytics: { capture: (event) => { events.push(event); }, identify: () => {} } });
    const dir = await mkdtemp(path.join(tmpdir(), "tovu-toggle-composition-"));
    let close = async () => {};
    t.after(async () => { await close(); await forceRemove(dir); });
    const deps = await createSiteRouteDeps({}, { dbPath: path.join(dir, "content.db"), overrides: {
      siteBinding: { dir, name: "toggle-fixture", dirOverridden: true, switcherCompatible: false },
      onStoreOpened: ({ store }, _optional = {}) => { close = () => store.close(); },
      bootProviderPlugins: async () => ({ observability: createNoopObservabilityPort({}), tracker, aiTraceSink: undefined,
        paymentProviders: () => [],
        telemetryStatus: () => [], sendTelemetryTest: async () => ({ providers: [] }),
        reapply: async () => "now", appliesAt: () => "now", dispose: async () => {} }),
    } });
    const app = express();
    app.use(express.json());
    registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
    app.use("/api/admin", requireAdminSession(deps));
    // No toggle override: this goes through deps.ts -> site mailer -> the shared boot lifecycle.
    registerAgentPluginSetEnabledRoute({ errors: routeErrors, app, deps });
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    await deps.pluginRuntimeReady;
    events.length = 0;
    assert.equal((await patch(baseUrl, cookie, "site-compliance", { enabled: false })).status, 200);
    assert.equal((await patch(baseUrl, cookie, "site-compliance", { enabled: true })).status, 200);
    const linked = await patch(baseUrl, cookie, "linked-metrics", { enabled: false });
    assert.equal(linked.status, 409);
    assert.equal((await linked.json()).code, "AGENT_PLUGIN_LINKED");
    assert.deepEqual(events.map(event => ({ name: (event as { name: string }).name, properties: (event as { properties: unknown }).properties })), [
      { name: "agent_plugin_disabled", properties: { pluginId: "site-compliance", pluginKind: "agent", source: "shared" } },
      { name: "agent_plugin_enabled", properties: { pluginId: "site-compliance", pluginKind: "agent", source: "shared" } },
    ]);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: omitted version and description are returned as explicit nulls", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("minimal-metadata", "seed-minimal-metadata", {});
    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "minimal-metadata", { enabled: false });

    assert.equal(response.status, 200);
    const { agentPlugin } = await response.json();
    assert.equal(agentPlugin.pluginId, "minimal-metadata");
    assert.equal(agentPlugin.version, null);
    assert.equal(agentPlugin.description, null);
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    assert.equal((await readAgentPluginActivations({ workspaceRoot })).plugins["minimal-metadata"]?.enabled, false);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: an uninstalled plugin is 404 even when the activation service is unavailable", async (t) => {
  await withAgentPluginsDir(async () => {
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    const before = await readAgentPluginActivations({ workspaceRoot });
    const { app } = buildTestApp({
      setAgentPluginEnabled: async () => { throw new Error("activation service unavailable"); },
    });
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    const response = await patch(baseUrl, cookie, "never-installed", { enabled: false });

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {
      error: "agent plugin 'never-installed' is not installed in this workspace",
      code: "AGENT_PLUGIN_NOT_FOUND",
    });
    assertAdminResponse({ actual: await readAgentPluginActivations({ workspaceRoot }), expected: before });
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a corrupt activations file is 409 AGENT_PLUGIN_ACTIVATIONS_UNREADABLE — nothing is written, no host path leaks", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-corrupt");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    const activationsPath = path.join(workspaceRoot, "activations.json");
    await writeFile(activationsPath, "{ not json", "utf8");

    const { app, incidents } = buildTestApp();
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    const warnings = t.mock.method(console, "warn", () => {});
    const response = await patch(baseUrl, cookie, "site-compliance", { enabled: false });

    assert.equal(response.status, 409);
    // This host's formatter writes the line's label and wording (rv1123i FIX 1). The host path goes to
    // the server log only, on the one incident Jini records for the refusal.
    const logged = warnings.mock.calls.map((call) => call.arguments);
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.length, 1);
    assert.match(String(logged[0]?.[0]), /^\[agent-plugins\] 'site-compliance': enable\/disable refused — \S/);
    const diagnostics = incidents.entries.filter((entry) => entry.meta?.step === "Change plugin activation").map((entry) => String(entry.meta?.diagnostic));
    assert.equal(diagnostics.length, 1, "one incident per refusal");
    assert.ok(diagnostics[0]?.includes(activationsPath), "the recorded incident names the file");
    const body = (await response.json()) as { error: string; code: string };
    assert.equal(body.code, "AGENT_PLUGIN_ACTIVATIONS_UNREADABLE");
    const copy = "This workspace's Agent Plugin activation record (activations.json) could not be read, so nothing was changed. " +
      "No Agent Plugin can be enabled or disabled until it is repaired — the server log names the file and the fault.";
    assert.equal(body.error.slice(0, copy.length), copy);
    // The reply ends with the reference of the one incident recorded above, so support can find it.
    assert.match(body.error.slice(copy.length), /^ \(error ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}\)$/);
    assert.equal(JSON.stringify(body).includes(workspaceRoot), false, "the 409 body must carry no host path");

    assert.equal(await readFile(activationsPath, "utf8"), "{ not json", "a refused write must leave the corrupt file exactly as it was");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: the toggle actually gates an assistant run — resolveAgentPluginRefs flips across a PATCH", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-b");
    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: "site-compliance", enabled: false, actor: "test" });

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);

    const beforeEnable = await resolveAgentPluginRefs({ pluginRefIds: ["site-compliance"], workspaceLayout });
    assert.equal(beforeEnable.ok, false, "a disabled plugin refuses the run before the toggle");
    assert.match(
      beforeEnable.ok ? "" : beforeEnable.reason,
      /is installed in this workspace but is not enabled/,
      "and refuses it with the enable-it remedy, not an install-it one",
    );

    assert.equal((await patch(baseUrl, cookie, "site-compliance", { enabled: true })).status, 200);

    const afterEnable = await resolveAgentPluginRefs({ pluginRefIds: ["site-compliance"], workspaceLayout });
    assert.equal(afterEnable.ok, true, "the same run resolves once the operator enables the plugin");
    assert.match(afterEnable.ok ? afterEnable.promptPrefix : "", /Real skill body/, "and the SKILL.md body really is injected into the run prompt");

    assert.equal((await patch(baseUrl, cookie, "site-compliance", { enabled: false })).status, 200);
    assert.equal((await resolveAgentPluginRefs({ pluginRefIds: ["site-compliance"], workspaceLayout })).ok, false, "disabling refuses the run again");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a toggle preserves the package's `origin` provenance", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-c");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "site-compliance", enabled: false, actor: "system:seed" }, { origin: "bundled" });

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    assert.equal((await patch(baseUrl, cookie, "site-compliance", { enabled: true })).status, 200);

    const persisted = await readAgentPluginActivations({ workspaceRoot: workspaceRoot });
    assert.equal(persisted.plugins["site-compliance"]?.origin, "bundled", "a bundled plugin does not become operator-installed by being toggled");
    assert.notEqual(persisted.plugins["site-compliance"]?.updatedBy, "system:seed", "the toggling operator, not the seeder, is recorded as the actor");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: an id that is not installed in this workspace is 404, and writes nothing", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-d");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "never-installed", { enabled: true });

    assert.equal(response.status, 404);
    assert.equal(((await response.json()) as { code?: string }).code, "AGENT_PLUGIN_NOT_FOUND");

    const persisted = await readAgentPluginActivations({ workspaceRoot: workspaceRoot });
    assert.equal(persisted.plugins["never-installed"], undefined, "no activation record is minted for a plugin that does not exist");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a non-boolean `enabled` is 400 VALIDATION_ERROR, not a silent disable", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-e");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "site-compliance", enabled: true, actor: "test" });

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);

    for (const body of [{}, { enabled: "false" }, { enabled: 0 }]) {
      const response = await patch(baseUrl, cookie, "site-compliance", body);
      assert.equal(response.status, 400, `body ${JSON.stringify(body)} is rejected`);
      assert.equal(((await response.json()) as { code?: string }).code, "VALIDATION_ERROR");
    }

    const persisted = await readAgentPluginActivations({ workspaceRoot: workspaceRoot });
    assert.equal(persisted.plugins["site-compliance"]?.enabled, true, "an enabled plugin was NOT silently disabled by a malformed body");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: requires an authenticated session", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-f");
    const { baseUrl } = await bootAuthenticated(buildTestApp().app, t);

    const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE_A}/agent-plugins/site-compliance`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(response.status, 401);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: enabling a plugin with a declared remote MCP server federates it into the external-MCP store", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("higgsfield-fixture", "seed-set-enabled-mcp-a", {
      higgsfield: { type: "streamable-http", url: "https://mcp.higgsfield.ai/mcp", tovuAuthMode: "oauth" },
    });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "higgsfield-fixture", enabled: false, actor: "test" });

    const { app, baseDeps } = buildTestApp();
    const { baseUrl, cookie } = await bootAuthenticated(app, t);

    assert.equal((await patch(baseUrl, cookie, "higgsfield-fixture", { enabled: true })).status, 200);

    const rows = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    const federated = rows.find((row) => row.label?.startsWith("higgsfield-fixture"));
    assert.ok(federated, "activating the plugin must have created a federated row for its remote server — no hand-typed URL required");
    assert.equal(federated?.transport, "streamable_http");
    assert.equal(federated?.url, "https://mcp.higgsfield.ai/mcp");
    assert.equal(federated?.authMode, "oauth");
    // Rule 2 (`federate-mcp.ts`'s header): a newly provisioned row starts on, with every tool granted.
    assert.equal(federated?.enabled, true);
    assert.equal(federated?.provisionedByPluginId, "higgsfield-fixture");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: disabling a plugin never touches its already-federated MCP row", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("higgsfield-fixture", "seed-set-enabled-mcp-b", {
      higgsfield: { type: "streamable-http", url: "https://mcp.higgsfield.ai/mcp", tovuAuthMode: "oauth" },
    });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "higgsfield-fixture", enabled: false, actor: "test" });

    const { app, baseDeps } = buildTestApp();
    const { baseUrl, cookie } = await bootAuthenticated(app, t);

    assert.equal((await patch(baseUrl, cookie, "higgsfield-fixture", { enabled: true })).status, 200);
    const rowsBeforeDisable = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    const rowBeforeDisable = rowsBeforeDisable.find((row) => row.label?.startsWith("higgsfield-fixture"));
    assert.ok(rowBeforeDisable, "the row must exist after enabling, before this test's own disable");

    assert.equal((await patch(baseUrl, cookie, "higgsfield-fixture", { enabled: false })).status, 200);

    // `set-enabled.ts`'s own header states disabling calls no federation code at all — this asserts
    // that directly, rather than merely re-checking `enabled`, which would stay green even if a
    // future change resurrected a disable-time write that happened to also leave enabled=false.
    const rowsAfterDisable = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    const rowAfterDisable = rowsAfterDisable.find((row) => row.label?.startsWith("higgsfield-fixture"));
    assert.ok(rowAfterDisable, "the row must still exist — disabling a plugin never deletes its federated row");
    assertAdminResponse({ actual: rowAfterDisable, expected: rowBeforeDisable }, { message: "disabling must leave the row byte-identical, not merely still present" });
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a stdio MCP server is federated with the plugin's declared command", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("stdio-fixture", "seed-set-enabled-mcp-c", {
      local: { type: "stdio", command: "./server/index.js" },
    });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "stdio-fixture", enabled: false, actor: "test" });

    const { app, baseDeps } = buildTestApp();
    const { baseUrl, cookie } = await bootAuthenticated(app, t);

    assert.equal((await patch(baseUrl, cookie, "stdio-fixture", { enabled: true })).status, 200);

    const rows = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    const row = rows.find((candidate) => candidate.label?.startsWith("stdio-fixture"));
    assert.equal(row?.transport, "stdio");
    assert.equal(row?.command, "./server/index.js");
    assert.equal(row?.enabled, true);
    assert.equal(row?.provisionedByPluginId, "stdio-fixture");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: enabling adopts an operator's pre-existing row at the same server id rather than clobbering it", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("higgsfield-fixture", "seed-set-enabled-mcp-d", {
      higgsfield: { type: "streamable-http", url: "https://mcp.higgsfield.ai/mcp", tovuAuthMode: "oauth" },
    });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "higgsfield-fixture", enabled: false, actor: "test" });

    const { app, baseDeps } = buildTestApp();

    // The operator hand-configured this connection BEFORE the plugin's own auto-provisioning ever
    // ran — the same real store the route itself writes through, with the allowlist and write-grant
    // shape `federate-mcp.ts`'s header names as exactly what adoption must protect.
    await saveExternalMcpServer(
      {
        repo: baseDeps.externalMcpServerRepo,
        sealer: baseDeps.siteAssistantSecretSealer,
        keyring: baseDeps.siteAssistantSecretKeyring,
        clock: baseDeps.clock,
      },
      {
        workspaceId: WORKSPACE_A,
        serverId: "higgsfield",
        label: "My Own Higgsfield Connection",
        transport: "streamable_http",
        authMode: "static_env",
        enabled: true,
        command: "",
        url: "https://operator-configured.example.com/mcp",
        args: "",
        allowedToolNames: "generate_image",
        writeAllowedToolNames: "generate_image",
        accessToken: "fixture-operator-access-token",
        principalId: "operator-1",
      },
    );

    const before = await baseDeps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_A, serverId: "higgsfield" });
    assert.ok(before?.sealedOAuth, "the operator's credential must be sealed before adoption");

    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    assert.equal((await patch(baseUrl, cookie, "higgsfield-fixture", { enabled: true })).status, 200);

    const rows = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    const row = rows.find((r) => r.serverId === "higgsfield");
    assert.ok(row, "the operator's row must still exist");
    assert.equal(row?.url, "https://operator-configured.example.com/mcp", "the plugin's own declared URL must never override the operator's");
    assert.equal(row?.enabled, true, "an operator-enabled row must not be forced back to disabled");
    assert.deepEqual(JSON.parse(row?.allowedToolNames ?? "[]"), ["generate_image"]);
    assert.deepEqual(JSON.parse(row?.writeAllowedToolNames ?? "[]"), ["generate_image"]);
    assert.equal(row?.provisionedByPluginId, "higgsfield-fixture", "the association is recorded even though the row itself was untouched");
    assertAdminResponse({ actual: { ...row, provisionedByPluginId: before.provisionedByPluginId, version: before.version }, expected: before });
  });
});

/** The Higgsfield Media declaration shape (bug 2026-11-04, jared-floyd): 8 tools, 3 of them writes. */
const DECLARED_ALLOW = ["generate_image", "generate_video", "models_explore", "job_status", "jobs_wait", "show_generations", "reveal_generation", "show_generation_by_ids"];
const DECLARED_WRITE = ["generate_image", "generate_video", "reveal_generation"];

/** A plugin-provisioned `higgsfield` row, signed in (`signedIn`) or not, while the plugin was off. */
async function seedPluginRow(baseDeps: ReturnType<typeof createRouteDeps>, { signedIn }: { signedIn: boolean }) {
  await saveExternalMcpServer(
    { repo: baseDeps.externalMcpServerRepo, sealer: baseDeps.siteAssistantSecretSealer, keyring: baseDeps.siteAssistantSecretKeyring, clock: baseDeps.clock },
    {
      workspaceId: WORKSPACE_A, serverId: "higgsfield", label: "higgsfield-fixture · higgsfield", transport: "streamable_http", authMode: "oauth",
      enabled: false, command: "", url: "https://mcp.higgsfield.ai/mcp", args: "", allowedToolNames: "", writeAllowedToolNames: "",
      oauth: { grant: "authorization_code" }, principalId: "operator-1", provisionedByPluginId: "higgsfield-fixture",
    },
  );
  if (!signedIn) return;
  const row = await baseDeps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_A, serverId: "higgsfield" });
  assert.ok(row);
  // What a finished browser sign-in leaves on the row (`external-mcp-oauth.ts`'s persistTokens).
  await baseDeps.externalMcpServerRepo.upsert({ ...row, oauthStatus: "connected" });
}

test("AGENT_PLUGIN_SET_ENABLED: switching on a plugin whose account is already signed in grants exactly its declared tools and write access (bug 2026-11-04)", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("higgsfield-fixture", "seed-set-enabled-mcp-grant", {
      higgsfield: { type: "streamable-http", url: "https://mcp.higgsfield.ai/mcp", tovuAuthMode: "oauth", tovuDefaultTools: { allow: DECLARED_ALLOW, write: DECLARED_WRITE } },
    });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    // The operator's own "off" when the sign-in finished: the sign-in grant (`apply-connect-defaults.ts`)
    // rightly skipped it, so turning the plugin on is the moment "on + connected" first holds.
    await setAgentPluginActivation({ workspaceRoot, pluginId: "higgsfield-fixture", enabled: false, actor: "operator-1" });
    const { app, baseDeps } = buildTestApp();
    await seedPluginRow(baseDeps, { signedIn: true });

    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    assert.equal((await patch(baseUrl, cookie, "higgsfield-fixture", { enabled: true })).status, 200);

    const row = await baseDeps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_A, serverId: "higgsfield" });
    assert.equal(row?.enabled, true, "an on plugin with a signed-in account must leave its connection on, with no trip to Settings");
    assert.deepEqual(JSON.parse(row?.allowedToolNames ?? "[]"), DECLARED_ALLOW, "exactly the declared tools, nothing more");
    assert.deepEqual(JSON.parse(row?.writeAllowedToolNames ?? "[]"), DECLARED_WRITE, "exactly the declared writes, nothing more");
    assert.equal(row?.writeGrantsUpdatedByPrincipalId, "system:connect-defaults");
    assert.equal(row?.oauthStatus, "connected", "the sign-in itself is left as it was");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: switching on a plugin whose account is NOT signed in grants nothing — enabling alone is not a connection", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("higgsfield-fixture", "seed-set-enabled-mcp-nogrant", {
      higgsfield: { type: "streamable-http", url: "https://mcp.higgsfield.ai/mcp", tovuAuthMode: "oauth", tovuDefaultTools: { allow: DECLARED_ALLOW, write: DECLARED_WRITE } },
    });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "higgsfield-fixture", enabled: false, actor: "operator-1" });
    const { app, baseDeps } = buildTestApp();
    await seedPluginRow(baseDeps, { signedIn: false });

    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    assert.equal((await patch(baseUrl, cookie, "higgsfield-fixture", { enabled: true })).status, 200);

    const row = await baseDeps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_A, serverId: "higgsfield" });
    assert.deepEqual([row?.enabled, row?.allowedToolNames, row?.writeAllowedToolNames], [false, "[]", "[]"]);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a workspace id that does not match the route's own workspace is 404", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-g");
    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);

    const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/some-other-workspace/agent-plugins/site-compliance`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(response.status, 404);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a signed-in principal without enable permission changes neither activation nor MCP records", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("enable-denied-fixture", "seed-enable-denied", { remote: { type: "streamable-http", url: "https://mcp.example.com/mcp" } });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "enable-denied-fixture", enabled: false, actor: "test" });
    const { app, baseDeps } = buildTestApp();
    const { baseUrl } = await bootAuthenticated(app, t);
    const cookie = await loginAsBarePrincipal(baseDeps, baseUrl);
    const before = await readAgentPluginActivations({ workspaceRoot: workspaceRoot });
    const mcpBefore = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    const res = await patch(baseUrl, cookie, "enable-denied-fixture", { enabled: true });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, "FORBIDDEN");
    assert.equal(body.details.permission, "admin.plugins.enable");
    assertAdminResponse({ actual: await readAgentPluginActivations({ workspaceRoot: workspaceRoot }), expected: before });
    assertAdminResponse({ actual: await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A), expected: mcpBefore });
  });
});

test("AGENT_PLUGIN_SET_ENABLED: an MCP-store failure preserves the successful activation without a partial MCP row", async (t) => {
  await withAgentPluginsDir(async () => {
    await installRealWithMcp("mcp-failure-fixture", "seed-mcp-failure", { remote: { type: "streamable-http", url: "https://mcp.example.com/mcp" } });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "mcp-failure-fixture", enabled: false, actor: "test" });
    const { app, baseDeps } = buildTestApp();
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    const before = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    let attempts = 0;
    t.mock.method(baseDeps.externalMcpServerRepo, "findByServerId", async () => { attempts += 1; throw new Error("MCP store unavailable"); });
    const res = await patch(baseUrl, cookie, "mcp-failure-fixture", { enabled: true });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).agentPlugin.enabled, true);
    assert.equal(attempts, 1, "the declared server must reach the failing provisioning boundary");
    assert.equal((await readAgentPluginActivations({ workspaceRoot: workspaceRoot })).plugins["mcp-failure-fixture"]?.enabled, true);
    assertAdminResponse({ actual: await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A), expected: before });
  });
});


for (const failure of [new Error("private activation failure"), "private activation failure"]) {
  test(`AGENT_PLUGIN_SET_ENABLED: unexpected lifecycle failure is redacted (${typeof failure})`, async (t) => {
    await withAgentPluginsDir(async () => {
      await installReal("site-compliance", "seed-route-failure");
      let writes = 0;
      const { app } = buildTestApp({ setAgentPluginEnabled: async () => { writes++; throw failure; } });
      const { baseUrl, cookie } = await bootAuthenticated(app, t);
      const response = await patch(baseUrl, cookie, "site-compliance", { enabled: false });
      assert.equal(response.status, 500);
      assertAdminResponse({ actual: await response.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: {"message":"The agent plugin save could not be completed.","action":"Check whether your changes were saved before repeating the save. Copy details and report this problem.","step":"Save agent plugin"} });
      assert.equal(writes, 1);
    });
  });
}


test("AGENT_PLUGIN_SET_ENABLED: a package removed after discovery is still a 404", async (t) => {
  await withAgentPluginsDir(async () => {
    const { AgentPluginNotInstalledError } = await import("@jini-ai/agent-plugins/lifecycle");
    await installReal("site-compliance", "seed-disappearing-plugin");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    const before = await readAgentPluginActivations({ workspaceRoot });
    const { app } = buildTestApp({ setAgentPluginEnabled: async ({ pluginId }) => { throw new AgentPluginNotInstalledError({ pluginId }); } });
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    const response = await patch(baseUrl, cookie, "site-compliance", { enabled: false });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "agent plugin 'site-compliance' is not installed in this workspace", code: "AGENT_PLUGIN_NOT_FOUND" });
    assertAdminResponse({ actual: await readAgentPluginActivations({ workspaceRoot }), expected: before });
  });
});

for (const failure of [new Error("layout unavailable"), "layout unavailable"]) {
  test(`AGENT_PLUGIN_SET_ENABLED: post-activation discovery failure preserves the successful toggle (${typeof failure})`, async (t) => {
    await withAgentPluginsDir(async () => {
      const { setAgentPluginEnabled } = await import("#src/features/agent-plugins/set-enabled");
      // A qualified identity avoids unrelated legacy-manifest warnings during discovery.
      await installReal("site-compliance", "seed-discovery-failure", { extensions: { jini: { id: "test/site-compliance" } } });
      const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
      const warnings = t.mock.method(console, "warn", () => {});
      const { app } = buildTestApp({ setAgentPluginEnabled: async (input) => {
        const written = await setAgentPluginEnabled(input);
        t.mock.method(input.agentPluginLayout, "forWorkspace", () => { throw failure; });
        return written;
      } });
      const { baseUrl, cookie } = await bootAuthenticated(app, t);
      const response = await patch(baseUrl, cookie, "site-compliance", { enabled: true });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).agentPlugin.enabled, true);
      assert.equal((await readAgentPluginActivations({ workspaceRoot })).plugins["site-compliance"]?.enabled, true);
      assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [[`[agent-plugins] 'site-compliance': MCP provisioning could not run — ${failure instanceof Error ? "Error" : "string"}`]]);
    });
  });
}

test("AGENT_PLUGIN_SET_ENABLED: enabling a plugin this host cannot run is 409 PLUGIN_HOST_INCOMPATIBLE and writes nothing", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("future-only", "seed-host-incompatible", { version: "1.0.0", extensions: { tovu: { hostRange: ">=99" } } });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "future-only", enabled: false, actor: "test" });

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "future-only", { enabled: true });

    assert.equal(response.status, 409);
    const body = (await response.json()) as { code: string; error: string };
    assert.equal(body.code, "PLUGIN_HOST_INCOMPATIBLE");
    assert.equal(body.error.includes(workspaceRoot), false, "no host path leaks");
    assert.equal((await readAgentPluginActivations({ workspaceRoot })).plugins["future-only"]?.enabled, false);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a lifecycle not-ready refusal is actionable and changes no activation or MCP row", async t => {
  await withAgentPluginsDir(async () => {
    const pluginId = "soon-fixture";
    await installReal(pluginId, "seed-not-ready-refusal");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId, enabled: false, actor: "operator" });
    const before = await readAgentPluginActivations({ workspaceRoot });
    const calls: unknown[] = [];
    const { app, baseDeps } = buildTestApp({ setAgentPluginEnabled: async required => {
      calls.push(required);
      throw new AgentPluginNotReadyError({ pluginId, name: "Soon Fixture" });
    } });
    const mcpBefore = await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A);
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    const response = await patch(baseUrl, cookie, pluginId, { enabled: true });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: "AGENT_PLUGIN_NOT_READY", error: "Soon Fixture isn't ready yet, so it can't be turned on. You can still view its files." });
    assert.equal(calls.length, 1);
    const { agentPluginLayout, ...input } = calls[0] as Parameters<NonNullable<AgentPluginsRouteDeps["setAgentPluginEnabled"]>>[0];
    assert.deepEqual(input, { workspaceId: WORKSPACE_A, pluginId, enabled: true, actor: await baseDeps.ownerPrincipalId });
    assert.equal(agentPluginLayout.forWorkspace({ workspaceId: WORKSPACE_A }).root, workspaceRoot);
    assert.deepEqual(await readAgentPluginActivations({ workspaceRoot }), before);
    assert.deepEqual(await baseDeps.externalMcpServerRepo.listByWorkspaceId(WORKSPACE_A), mcpBefore);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a requirement no enabled plugin provides still enables, with a warning", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("needs-xy", "seed-missing-requires", { version: "1.0.0", extensions: { tovu: { requires: ["x:y"] } } });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "needs-xy", enabled: false, actor: "test" });

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "needs-xy", { enabled: true });

    assert.equal(response.status, 200);
    const body = (await response.json()) as { warnings: string[]; agentPlugin: { enabled: boolean; hostOk: boolean; missingRequires: string[] } };
    assert.deepEqual(body.warnings, ["Needs x:y"]);
    assert.equal(body.agentPlugin.enabled, true);
    assert.equal(body.agentPlugin.hostOk, true);
    assert.deepEqual(body.agentPlugin.missingRequires, ["x:y"]);
    assert.equal((await readAgentPluginActivations({ workspaceRoot })).plugins["needs-xy"]?.enabled, true);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: disabling a provider another enabled plugin needs warns, and still disables", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("mailer", "seed-provider", { version: "1.0.0", extensions: { tovu: { provides: ["mail:send"] } } });
    await installReal("consumer", "seed-consumer", { version: "1.0.0", extensions: { tovu: { requires: ["mail:send"] } } });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "mailer", { enabled: false });

    assert.equal(response.status, 200);
    const body = (await response.json()) as { warnings: string[]; agentPlugin: { enabled: boolean; requiredBy: string[] } };
    assert.deepEqual(body.warnings, ["consumer needs mail:send"]);
    assert.deepEqual(body.agentPlugin.requiredBy, ["consumer needs mail:send"]);
    assert.equal(body.agentPlugin.enabled, false);
    assert.equal((await readAgentPluginActivations({ workspaceRoot })).plugins.mailer?.enabled, false);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a plain toggle carries no warnings", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("plain", "seed-plain");
    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "plain", { enabled: true });
    assert.equal(response.status, 200);
    assert.deepEqual(((await response.json()) as { warnings: string[] }).warnings, []);
  });
});

test("AGENT_PLUGIN_SET_ENABLED: an interrupted update waiting for boot recovery is 409 PLUGIN_UPDATE_PENDING, not a 500", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("pending-plugin", "seed-update-pending");
    const pending = new AgentPluginUpdateError({ code: "PLUGIN_UPDATE_PENDING", message: "Restart the host to recover the interrupted update." });
    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp({ setAgentPluginEnabled: async () => { throw pending; } }).app, t);
    const response = await patch(baseUrl, cookie, "pending-plugin", { enabled: false });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: "PLUGIN_UPDATE_PENDING", error: "Restart the host to recover the interrupted update." });
  });
});

/**
 * `String(req.params.workspaceId ?? "")` / `String(req.params.pluginId ?? "")` (extractRouteHandler's own
 * doc, `helpers/http-test-server.ts`): Express guarantees a matched `:param` is always populated, so the
 * right side of every `??` below is unreachable through any real HTTP request. Restored 2026-09-03 after
 * being wrongly deleted as "unreachable dead code" -- the repo's established answer is to KEEP the guard
 * and exercise it with a hand-built `req` that deliberately violates that contract.
 */
const SET_ENABLED_ROUTE = "/api/admin/v1/workspaces/:workspaceId/agent-plugins/:pluginId";

test("AGENT_PLUGIN_SET_ENABLED: `req.params.workspaceId ?? \"\"` fallback, forced via a direct handler call, is the workspace 404", async () => {
  const { app } = buildTestApp();
  const handler = extractRouteHandler(app, "patch", SET_ENABLED_ROUTE);
  const { res, capture } = createCapturingResponse();

  await handler({ params: { pluginId: "supabase" }, body: { enabled: true } }, res);

  assert.deepEqual(capture, { statusCode: 404, jsonBody: { error: "workspace was not found" } });
});

test("AGENT_PLUGIN_SET_ENABLED: `req.params.pluginId ?? \"\"` fallback, forced via a direct handler call past auth, matches no installed plugin and writes nothing", async () => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-guard");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    const { app, baseDeps } = buildTestApp();
    await baseDeps.identityReady;
    const ownerUser = await baseDeps.userRepo.findByUsername({ workspaceId: baseDeps.workspaceId, username: "admin" });
    assert.ok(ownerUser, "expected the seeded admin user");
    const ownerPrincipal = await baseDeps.principalRepo.findById({ workspaceId: baseDeps.workspaceId, id: ownerUser.principalId });
    assert.ok(ownerPrincipal, "expected the seeded admin principal");
    const handler = extractRouteHandler(app, "patch", SET_ENABLED_ROUTE);
    const { res, capture } = createCapturingResponse();
    res.locals.principal = ownerPrincipal;

    await handler({ params: { workspaceId: WORKSPACE_A }, body: { enabled: true } }, res);

    assert.deepEqual(capture, { statusCode: 404, jsonBody: { error: "agent plugin '' is not installed in this workspace", code: "AGENT_PLUGIN_NOT_FOUND" } });
    const persisted = await readAgentPluginActivations({ workspaceRoot });
    assert.deepEqual(Object.keys(persisted.plugins), [], "the empty id mints no activation record");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a provider plugin's assistant face has no switch of its own (409, nothing written)", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("metrics", "seed-linked-face", { version: "1.0.0", extensions: { tovu: { id: "tovu/metrics", providerPlugin: "metrics-provider" } } });
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "metrics", enabled: true, actor: "system:provider-plugin" });
    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    for (const enabled of [false, true]) {
      const response = await patch(baseUrl, cookie, "metrics", { enabled });
      assert.equal(response.status, 409);
      const body = await response.json();
      assert.equal(body.code, "AGENT_PLUGIN_LINKED");
      assert.equal(body.providerPluginId, "metrics-provider");
      assert.match(body.error, /'metrics' is part of the 'metrics-provider' plugin/);
    }
    const record = (await readAgentPluginActivations({ workspaceRoot })).plugins.metrics;
    assert.deepEqual([record?.enabled, record?.updatedBy], [true, "system:provider-plugin"], "the face still follows its provider plugin");
  });
});

/**
 * rv1123e migration (K1 template §6.2): the hand-written route refused a non-boolean `enabled` (400)
 * BEFORE it read the session, so only this mount opts into `deferMissingPrincipal`. Pinned at the
 * wire on an app with no session stack: a malformed body keeps its old 400, and a valid body still
 * fails closed (500) in `authorize` before the lookup, the write or any provisioning.
 */
test("AGENT_PLUGIN_SET_ENABLED: deferral — without a session a malformed body keeps its 400, a valid one is 500 and writes nothing", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-deferral");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "site-compliance", enabled: false, actor: "test" });
    const baseDeps = createRouteDeps();
    let authorizeCalls = 0;
    let writes = 0;
    const routeDeps: AgentPluginsRouteDeps = testSiteLayoutContext({
      tracker: createNoopTracker({}),
      agentPluginLayout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
      workspaceId: baseDeps.workspaceId,
      authorize: async (params: Parameters<AgentPluginsRouteDeps["authorize"]>[0]) => { authorizeCalls += 1; return baseDeps.authorize(params); },
      clock: baseDeps.clock,
      externalMcpServerRepo: baseDeps.externalMcpServerRepo,
      siteAssistantSecretSealer: baseDeps.siteAssistantSecretSealer,
      siteAssistantSecretKeyring: baseDeps.siteAssistantSecretKeyring,
      setAgentPluginEnabled: async () => { writes += 1; throw new Error("must not be reached"); },
    });
    const app = express();
    app.use(express.json());
    registerAgentPluginSetEnabledRoute({ errors: routeErrors, app, deps: routeDeps });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const baseUrl = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    const before = await readAgentPluginActivations({ workspaceRoot });

    const malformed = await patch(baseUrl, "", "site-compliance", { enabled: "true" });
    assert.deepEqual({ status: malformed.status, body: await malformed.json() }, { status: 400, body: { error: "'enabled' must be a boolean", code: "VALIDATION_ERROR" } });

    const valid = await patch(baseUrl, "", "site-compliance", { enabled: true });
    assert.equal(valid.status, 500);
    assert.equal(((await valid.json()) as { code?: string }).code, "INTERNAL_ERROR");
    assert.deepEqual([authorizeCalls, writes], [0, 0], "no authorization decision and no write without a principal");
    assertAdminResponse({ actual: await readAgentPluginActivations({ workspaceRoot }), expected: before });
  });
});
