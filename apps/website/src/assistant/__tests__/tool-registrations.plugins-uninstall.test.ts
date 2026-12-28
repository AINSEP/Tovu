import { notifyExternalMcpRosterChanged } from "../external-mcp-roster-change.js";
import { createTempSiteLayoutFixture, testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import test, { after } from "node:test";

import type { SurfaceEmitter, ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { MCP_UI_EXPIRES_AT_META_KEY } from "@jini-ai/protocol/mcp-ui";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import {
  createSurfaceExchangeStore,
  SURFACE_EXCHANGE_ID_PARAM,
  type SurfaceExchangeStore,
} from "@jini-ai/daemon/surface-exchanges";
import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { mcpTestPort } from "../../features/agent-plugins/__tests__/fixtures/connection-service-ports.js";
import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";
import { type AgentToolDefinition as PluginsAgentToolDefinition } from "@jini-ai/core";
import { pluginAgentToolCatalog } from "../../features/plugin-runtime/plugin-host-copy.js";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { buildPluginsRegistrations, type PluginsToolDeps } from "../../__tests__/support/plugin-tool-host.js";
import type { TovuPluginHostDeps } from "../../server/runtime/composition/plugin-host.js";
import { composePluginProviderFaces } from "../../server/runtime/composition/agent-plugin-service-ports.js";
// S4 (2026-09-24) fixtures — case (a) below installs a REAL Agent Plugin on disk to prove the
// 'agent-plugin' family branch, the same way `mcp-ui-tool-calls-route.agent-plugins-uninstall.
// integration.test.ts` (now retargeted to this same tool) already did for the deleted standalone tool.
import { forceRemove } from "../../features/agent-plugins/__tests__/fixtures/force-remove.js";
import { installAgentPlugin, type AgentPluginArchiveEntry } from "../../features/agent-plugins/lifecycle.js";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file `plugins_uninstall` — the RED/GREEN proof for `ADS-memory/reports/2026-09-07-
 * assistant-tool-coverage-audit.md`'s Gap #4: the real admin route
 * (`DELETE .../plugins/:pluginId`, `routes/admin/plugins/uninstall.ts`, Milestone 2, 2026-08-20)
 * exists and is wired, but `plugin-runtime/agent-tools.ts`'s own catalog header FALSELY claimed
 * "features/plugin-runtime has no admin ROUTE for [uninstall] at all" — the exact reason the tool
 * was never built. Before this dispatch, `pluginAgentToolCatalog` held only `plugins_list`/
 * `plugins_set_enabled` (2 entries); this suite pins the 3rd.
 *
 * Sibling of `tool-registrations.plugins.test.ts`, which this domain's OTHER two tools already have
 * full coverage in — kept as its own file rather than appended there, since it exercises a materially
 * different mechanism (`uninstallPlugin`, not `executeCommand`).
 */

const siteLayouts = createTempSiteLayoutFixture({});
after(siteLayouts.cleanup);

const WORKSPACE_ID = "ws-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-07T00:00:00.000Z";

const BUILT_IN: PluginDiscoveryRecord = {
  id: "word-count",
  name: "Word Count",
  version: "1.0.0",
  source: "built-in",
  tier: "tier-3",
  status: "valid",
  errors: [],
};

const SITE_PLUGIN: PluginDiscoveryRecord = {
  id: "my-plugin",
  name: "My Plugin",
  version: "1.0.0",
  source: "site",
  tier: "tier-3",
  status: "valid",
  errors: [],
};

function fakeRouteDeps(options: { allow?: boolean; discovery?: PluginDiscoveryRecord[] } = {}) {
  const allow = options.allow ?? true;
  const discovery = options.discovery ?? [BUILT_IN, SITE_PLUGIN];
  const authorizeCalls: Array<Record<string, unknown>> = [];
  const uninstallCalls: string[] = [];
  const pluginActivationRepo = new InMemoryPluginActivationRepo();
  // The plugin host needs an external-MCP port because `plugins_set_enabled` provisions an
  // Agent Plugin's declared remote servers. `plugins_uninstall` never touches it, but this literal is
  // typed as the whole interface on purpose — a real one, not a cast, so this suite keeps failing to
  // compile the day the tool under test needs a dependency nobody wired here.
  const keyring = new InMemoryKeyring();
  const clock = createFakeClock({ startIso: NOW });

  const deps: PluginsToolDeps & TovuPluginHostDeps = testSiteLayoutContext({ ...siteLayouts.deps,
    preferences: { locale: async () => "en" },
    notifyRosterChanged: notifyExternalMcpRosterChanged,
    providerFaces: composePluginProviderFaces({ workspaceRoot: () => siteLayouts.deps.agentPluginLayout.forWorkspace({ workspaceId: WORKSPACE_ID }).root }),
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
    workspaceId: WORKSPACE_ID,
    clock,
    idGen: { newId: () => "id-1" },
    changeSets: new InMemoryChangeSetRepo(),
    // The delivery half is never exercised here (`plugins_uninstall` enqueues nothing) but is
    // supplied for real, same shape `contracts/core/commands/__tests__/repo.memory.unit.test.ts`
    // uses — the literal is typed as the whole port, so it has to satisfy the whole port.
    outbox: { enqueue: async () => undefined, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
    pluginActivationRepo,
    discoverPlugins: async () => discovery,
    onPluginEnabled: async () => undefined,
    onPluginDisabled: () => undefined,
    removePlugin: async (required) => {
      uninstallCalls.push(required.id);
      return { ok: true, version: null };
    },
    mcp: mcpTestPort({ repo: new InMemoryExternalMcpServerRepo(), sealer: new AesGcmSecretSealer({ keyring }), keyring, clock }),
  });

  return { deps, authorizeCalls, uninstallCalls, pluginActivationRepo };
}

function registrations(deps: PluginsToolDeps): Map<string, ToolRegistration> {
  // `plugins_set_enabled` grew a confirmation-surface dependency (2026-09-09), so the builder now
  // takes the assistant's surface machinery too. This file's own tool (`plugins_uninstall`) raises no
  // surface, so a store nobody opens an exchange on is exactly the right fixture here.
  return new Map(buildPluginsRegistrations(deps, { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }).map((r) => [r.descriptor.id, r]));
}

function wired(deps: PluginsToolDeps, id: string): ToolRegistration {
  const found = registrations(deps).get(id);
  assert.ok(found, `expected '${id}' to be wired`);
  return found;
}

function catalogEntry(toolId: string): PluginsAgentToolDefinition {
  const entry = pluginAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

/**
 * Drives `plugins_uninstall` end to end, answering its confirmation dialog the way
 * `mcp-ui-tool-calls-route.ts` does for a real human click. Mirrors
 * `tool-registrations.plugins.test.ts`'s enable tests, one tool over, with a card to answer.
 *
 * Built through `buildPluginsRegistrations` directly (not the assistant-level builder) so this test
 * can `deliver()` into its own exchange store.
 */
async function uninstallWithDecision(
  deps: PluginsToolDeps,
  input: Record<string, unknown>,
  decision: "confirm" | "cancel",
): Promise<unknown> {
  const surfaceExchanges: SurfaceExchangeStore = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registration = buildPluginsRegistrations(deps, { surfaceExchanges }).find((r) => r.descriptor.id === "plugins_uninstall");
  assert.ok(registration, "expected 'plugins_uninstall' to be wired");

  const emitted: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (surface) => void emitted.push(surface);
  const pending = invokeFixtureHandler(registration, {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
    emitSurface,
  } as ToolExecutionContext);

  await new Promise((resolve) => setImmediate(resolve));
  if (emitted.length === 0) return pending; // refused before the dialog — let the caller assert on it

  const resource = (emitted[0] as { payload: { resource: UIResource } }).payload.resource.resource;
  // Like every requireHumanConfirm card: the exchange deadline, so the chat can count it down.
  assert.ok(Number(resource._meta?.[MCP_UI_EXPIRES_AT_META_KEY]) > Date.now(), "the dialog must carry its countdown deadline");
  const html = resource.text ?? "";
  assert.match(html, /Move My Plugin to trash\?/);
  assert.match(html, /all workspaces on this site/);
  assert.match(html, /60 days/);
  assert.match(html, /Move to trash/);
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the dialog must carry its exchange id");
  surfaceExchanges.deliver({ exchangeId: match[1] ?? "", params: { decision }, principalId: PRINCIPAL_ID }, { toolId: "plugins_uninstall" });
  return pending;
}

// ---------------------------------------------------------------------------
// 1. The catalog now has 3 entries, and all 3 are wired
// ---------------------------------------------------------------------------

test("plugins_uninstall is wired alongside plugins_list/plugins_set_enabled — 3 wired tools, catalog has exactly 3 entries", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...registrations(deps).keys()].sort(), ["plugins_list", "plugins_set_enabled", "plugins_uninstall"]);
  assert.equal(pluginAgentToolCatalog.length, 3, "no unwired plugins entry — the whole catalog is wired");
});

test("plugins_uninstall's catalog says the plugin moves to the 60-day Trash", () => {
  assert.match(catalogEntry("plugins_uninstall").description, /Trash/);
  assert.match(catalogEntry("plugins_uninstall").description, /60 days/);
  // Jini 0.7.4x states the reach on the sectioned Side effects line: the site plugin is shared on
  // disk, so trashing it removes it for every workspace.
  assert.match(catalogEntry("plugins_uninstall").description, /\nSide effects: [^\n]*For 'site-runtime', moves the shared on-disk plugin to Admin Trash across all workspaces \(restorable for 60 days/);
});

// ---------------------------------------------------------------------------
// 2. Authorization (ADR-021 §2) — same permission as plugins_set_enabled, no new grant
// ---------------------------------------------------------------------------

test("plugins_uninstall requires admin.plugins.enable — the SAME permission plugins_set_enabled uses, no new grant introduced", () => {
  assert.equal(catalogEntry("plugins_uninstall").authorization.permission, "admin.plugins.enable");
  assert.equal(catalogEntry("plugins_uninstall").authorization.permission, catalogEntry("plugins_set_enabled").authorization.permission);
});

test("plugins_uninstall: calls authorize() with admin.plugins.enable and the run's principal before touching anything", async () => {
  const { deps, authorizeCalls, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: false, updatedAt: NOW });

  await uninstallWithDecision(deps, { family: "site-runtime", pluginId: SITE_PLUGIN.id }, "confirm");

  assert.ok(authorizeCalls.length >= 1);
  assert.equal(authorizeCalls[0]!.principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0]!.permission, "admin.plugins.enable");
  assert.equal(authorizeCalls[0]!.workspaceId, WORKSPACE_ID);
});

// ---------------------------------------------------------------------------
// 2a. Confirmation (2026-09-16) — the human must approve before anything is removed
// ---------------------------------------------------------------------------

test("plugins_uninstall: with no interactive confirmation channel, the call fails closed and nothing is removed", async () => {
  const { deps, uninstallCalls, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: false, updatedAt: NOW });

  await assert.rejects(
    () => invokeFixtureHandler(wired(deps, "plugins_uninstall"), executionContext({ family: "site-runtime", pluginId: SITE_PLUGIN.id })),
    /confirmation|cannot be gated/i,
  );
  assert.deepEqual(uninstallCalls, [], "the filesystem mechanism must never be reached without a way to ask a human first");
});

test("plugins_uninstall: a cancelled confirmation removes nothing and reports cancelled:true, not an error", async () => {
  const { deps, uninstallCalls, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: false, updatedAt: NOW });

  const out = (await uninstallWithDecision(deps, { family: "site-runtime", pluginId: SITE_PLUGIN.id }, "cancel")) as {
    pluginId: string;
    uninstalled: boolean;
    cancelled: boolean;
  };

  assert.equal(out.pluginId, SITE_PLUGIN.id);
  assert.equal(out.uninstalled, false);
  assert.equal(out.cancelled, true);
  assert.deepEqual(uninstallCalls, [], "the filesystem mechanism must never be reached when the human declines");

  const remaining = await pluginActivationRepo.listAll();
  assert.equal(remaining.filter((a) => a.pluginId === SITE_PLUGIN.id).length, 1, "the activation row must still exist — nothing changed");
});

test("plugins_uninstall: a denied principal is rejected and nothing is removed", async () => {
  const { deps, uninstallCalls } = fakeRouteDeps({ allow: false, discovery: [SITE_PLUGIN] });
  const emitted: unknown[] = [];
  await assert.rejects(
    () => invokeFixtureHandler(wired(deps, "plugins_uninstall"), {
      ...executionContext({ family: "site-runtime", pluginId: SITE_PLUGIN.id }),
      emitSurface: async (surface) => void emitted.push(surface),
    }),
    /is not authorized for 'admin\.plugins\.enable'/,
  );
  assert.deepEqual(emitted, [], "authorization must refuse before opening a dialog");
  assert.deepEqual(uninstallCalls, []);
});

// ---------------------------------------------------------------------------
// 3. Business rules — mirrors uninstall.ts's own two preconditions exactly
// ---------------------------------------------------------------------------

test("plugins_uninstall: refuses a built-in plugin — nothing to remove", async () => {
  const { deps, uninstallCalls } = fakeRouteDeps();
  await assert.rejects(() => invokeFixtureHandler(wired(deps, "plugins_uninstall"), executionContext({ family: "site-runtime", pluginId: BUILT_IN.id })), /built-in/);
  assert.deepEqual(uninstallCalls, []);
});

// An id the caller named that discovery does not list, and a plugin still switched on, are refusals the
// caller can fix, so each must reach the model as a tool input error rather than an internal fault.
test("plugins_uninstall: an unknown and a still-enabled plugin are tool input errors with a stable code", async () => {
  const { deps, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: true, updatedAt: NOW });
  const uninstall = (pluginId: string) => invokeFixtureHandler(wired(deps, "plugins_uninstall"), executionContext({ family: "site-runtime", pluginId }));

  await assert.rejects(uninstall(SITE_PLUGIN.id), { name: "ToolInputError", message: /^PLUGIN_ENABLED: .*enabled/ });
  await assert.rejects(uninstall("does-not-exist"), { name: "ToolInputError", message: /^PLUGINS_NOT_FOUND: .*was not found/ });
});

test("plugins_uninstall: refuses a plugin still enabled in a workspace", async () => {
  const { deps, uninstallCalls, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: true, updatedAt: NOW });

  await assert.rejects(() => invokeFixtureHandler(wired(deps, "plugins_uninstall"), executionContext({ family: "site-runtime", pluginId: SITE_PLUGIN.id })), /enabled/);
  assert.deepEqual(uninstallCalls, [], "the filesystem mechanism must never be reached while still enabled somewhere");
});

test("plugins_uninstall: refuses an unknown plugin id", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(() => invokeFixtureHandler(wired(deps, "plugins_uninstall"), executionContext({ family: "site-runtime", pluginId: "does-not-exist" })), /was not found/);
});

// ---------------------------------------------------------------------------
// 4. Happy path — files moved to Trash, activation rows retained until purge
// ---------------------------------------------------------------------------

test("plugins_uninstall: moves the on-disk artifact to Trash and retains activation rows", async () => {
  const { deps, uninstallCalls, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: false, updatedAt: NOW });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: "other-ws", version: "1.0.0", enabled: false, updatedAt: NOW });

  const out = (await uninstallWithDecision(deps, { family: "site-runtime", pluginId: SITE_PLUGIN.id }, "confirm")) as {
    pluginId: string;
    trashed: true;
  };

  assert.deepEqual(uninstallCalls, [SITE_PLUGIN.id]);
  assert.equal(out.pluginId, SITE_PLUGIN.id);
  assert.equal(out.trashed, true);

  const remaining = await pluginActivationRepo.listAll();
  assert.equal(remaining.filter((a) => a.pluginId === SITE_PLUGIN.id).length, 2, "activation rows remain until permanent purge");
});

test("plugins_uninstall: a plugin never activated anywhere moves to Trash cleanly", async () => {
  const { deps, uninstallCalls } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  const out = (await uninstallWithDecision(deps, { family: "site-runtime", pluginId: SITE_PLUGIN.id }, "confirm")) as { trashed: true };
  assert.deepEqual(uninstallCalls, [SITE_PLUGIN.id]);
  assert.equal(out.trashed, true);
});

// ---------------------------------------------------------------------------
// 5. t91 F2.2 — the post-confirmation write re-discovers and refuses on a change
// ---------------------------------------------------------------------------

test("plugins_uninstall: a plugin whose version changed while the dialog was open is NOT removed, and the result says so", async () => {
  const { deps, uninstallCalls, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: false, updatedAt: NOW });
  let discoveryCalls = 0;
  const changing: PluginsToolDeps = testSiteLayoutContext({ ...siteLayouts.deps, ...deps, discoverPlugins: async () => (discoveryCalls++ === 0 ? [SITE_PLUGIN] : [{ ...SITE_PLUGIN, version: "2.0.0" }]) });

  const out = await uninstallWithDecision(changing, { family: "site-runtime", pluginId: SITE_PLUGIN.id }, "confirm");

  assert.deepEqual(out, {
    pluginId: "my-plugin",
    uninstalled: false,
    cancelled: false,
    reason: "changed-since-confirmation",
    note:
      "'my-plugin' changed after the user was asked: the confirmation showed My Plugin version 1.0.0, and that is no longer what is " +
      "installed. Nothing was removed. Call plugins_uninstall again so the user can review and confirm what is installed now.",
  });
  assert.deepEqual(uninstallCalls, []);
  const remaining = await pluginActivationRepo.listAll();
  assert.equal(remaining.filter((a) => a.pluginId === "my-plugin").length, 1);
});

test("plugins_uninstall: a plugin that disappeared from discovery while the dialog was open is refused on the fresh read, and nothing is removed", async () => {
  const { deps, uninstallCalls, pluginActivationRepo } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await pluginActivationRepo.save({ pluginId: SITE_PLUGIN.id, workspaceId: WORKSPACE_ID, version: "1.0.0", enabled: false, updatedAt: NOW });
  let discoveryCalls = 0;
  const changing: PluginsToolDeps = testSiteLayoutContext({ ...siteLayouts.deps, ...deps, discoverPlugins: async () => (discoveryCalls++ === 0 ? [SITE_PLUGIN] : []) });

  await assert.rejects(
    () => uninstallWithDecision(changing, { family: "site-runtime", pluginId: SITE_PLUGIN.id }, "confirm"),
    /plugin 'my-plugin' was not found in the current discovery snapshot/,
  );
  assert.deepEqual(uninstallCalls, []);
});

// ---------------------------------------------------------------------------
// 6. S4 (2026-09-24) — plugins_uninstall is now ONE tool for BOTH plugin families, the deleted
//    standalone agent_plugins_uninstall's Agent Plugin branch folded in behind a required 'family'
//    argument (same merge plugins_set_enabled already got, 2026-09-09).
// ---------------------------------------------------------------------------

const AGENT_PLUGIN_ID = "operator-plugin";

/** Installs a real Agent Plugin using the same fixed temporary layout as the tool deps,
 * then removes its files even when the assertion fails. */
async function withInstalledAgentPlugin<T>(fn: (packageRoot: string) => Promise<T>): Promise<T> {
  const dir = siteLayouts.deps.agentPluginLayout.root;
  try {
    const manifest = Buffer.from(
      JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: AGENT_PLUGIN_ID, version: "1.0.0" }),
      "utf8",
    );
    const skill = Buffer.from(`# ${AGENT_PLUGIN_ID}\n`, "utf8");
    function fileEntry(entryPath: string, bytes: Buffer): AgentPluginArchiveEntry {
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
    const archive = new Uint8Array(Buffer.from("plugins-uninstall-agent-plugin-family-fixture"));
    const installed = await installAgentPlugin({
      archive,
      expectedSha256: createHash("sha256").update(archive).digest("hex"),
      archiveReader: {
        async *entries() {
          yield fileEntry("plugin.json", manifest);
          yield fileEntry(`skills/${AGENT_PLUGIN_ID}/SKILL.md`, skill);
        },
      },
      layout: siteLayouts.deps.agentPluginLayout,
      workspaceId: WORKSPACE_ID,
    });
    return await fn(installed.packageRoot);
  } finally {
    await forceRemove(dir);
  }
}

test("plugins_uninstall with family:'agent-plugin' opens a dialog whose confirm toolName is plugins_uninstall, and confirming removes the package dir", async () => {
  await withInstalledAgentPlugin(async (packageRoot) => {
    const { deps } = fakeRouteDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const registration = buildPluginsRegistrations(deps, { surfaceExchanges }).find((r) => r.descriptor.id === "plugins_uninstall");
    assert.ok(registration, "expected 'plugins_uninstall' to be wired");

    const emitted: unknown[] = [];
    let resolveEmitted: () => void = () => undefined;
    const firstEmitted = new Promise<void>((resolve) => {
      resolveEmitted = resolve;
    });
    const emitSurface: SurfaceEmitter = async (surface) => {
      emitted.push(surface);
      resolveEmitted();
    };
    const pending = invokeFixtureHandler(registration, {
      executionId: "exec-1",
      principal: { id: PRINCIPAL_ID },
      run: { id: "run-1" },
      input: { family: "agent-plugin", pluginId: AGENT_PLUGIN_ID },
      signal: new AbortController().signal,
      emitSurface,
    } as ToolExecutionContext);

    // Real disk I/O (`previewAgentPluginUninstall`) precedes the dialog here, unlike the site-runtime
    // branch's in-memory preview — so this races the emission against the call settling, rather than
    // assuming one microtask tick is enough.
    const first = await Promise.race([firstEmitted.then(() => "emitted" as const), pending.then(() => "settled" as const)]);
    assert.equal(first, "emitted", `expected the agent-plugin uninstall dialog to open before the call settled: ${JSON.stringify(emitted)}`);
    assert.equal(emitted.length, 1, "expected the agent-plugin uninstall dialog to open");
    const resource = (emitted[0] as { payload: { resource: UIResource } }).payload.resource.resource;
    // Like every requireHumanConfirm card: the exchange deadline, so the chat can count it down.
    assert.ok(Number(resource._meta?.[MCP_UI_EXPIRES_AT_META_KEY]) > Date.now(), "the dialog must carry its countdown deadline");
    const html = resource.text ?? "";
    assert.match(html, new RegExp(`Uninstall ${AGENT_PLUGIN_ID}\\?`));

    const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
    assert.ok(match, "the dialog must carry its exchange id");
    // Load-bearing: `deliver` only resolves this call when its `toolId` matches the id the exchange was
    // opened with (`@jini-ai/daemon/surface-exchanges`'s `toolMismatch` guard) — so a successful delivery here
    // through "plugins_uninstall" IS the proof the dialog's confirm redeems through that one id, not
    // the deleted family-specific `agent_plugins_uninstall`.
    surfaceExchanges.deliver({ exchangeId: match[1] ?? "", params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: "plugins_uninstall" });

    const out = (await pending) as { uninstalled: boolean; cancelled: boolean; pluginId: string };
    assert.equal(out.uninstalled, true);
    assert.equal(out.cancelled, false);
    assert.equal(out.pluginId, AGENT_PLUGIN_ID);
    await assert.rejects(() => stat(packageRoot), "a confirmed uninstall must remove the package");
  });
});

test("plugins_uninstall: a call with no 'family' is rejected before any dialog, for either family's id", async () => {
  const { deps } = fakeRouteDeps({ discovery: [SITE_PLUGIN] });
  await assert.rejects(
    () => invokeFixtureHandler(wired(deps, "plugins_uninstall"), executionContext({ pluginId: SITE_PLUGIN.id })),
    /'family' is required and must be exactly one of: 'site-runtime'/,
  );
});

test("the registry this file builds has no agent_plugins_uninstall id — the standalone tool was deleted; both families redeem through plugins_uninstall now", () => {
  const { deps } = fakeRouteDeps();
  assert.equal(registrations(deps).has("agent_plugins_uninstall"), false);
  assert.equal(pluginAgentToolCatalog.some((tool) => tool.name === "agent_plugins_uninstall"), false);
});

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  return registration.handler(required, emitSurface ? { emitSurface } : {});
}
