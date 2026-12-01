import { resolveSiteRoot } from "#src/platform/site-dir/index";
// openid-client validates token_type; successful provider fixtures include the required wire field.
import { createTempSiteLayoutFixture, testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { createTovuOAuthGuard } from "#src/platform/oauth/endpoint-safety";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createExternalMcpOAuthService } from "../../../external-mcp/external-mcp-oauth.js";
import { hostedMcpSignInLink } from "../../../api-connections/browser-binding.js";
import { createDeviceAuthorizationStore } from "@jini-ai/integrations/api-connections/hosted-mcp";
import { InMemoryExternalMcpServerRepo } from "../../../external-mcp/external-mcp-store.memory.js";
import { saveExternalMcpServer } from "../../../external-mcp/external-mcp-store.js";
import { applyExternalMcpAccess } from "@jini-ai/mcp/federation/hosted";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { type OAuthProviderDescriptor } from "@jini-ai/oauth";

import { createApplyConnectDefaults } from "../../apply-connect-defaults.js";
import type { McpServerConfig } from "@jini-ai/agent-plugins/lifecycle";
import { packAgentPluginDirectory, createBundledSourceArchiveReader } from "../../lifecycle.js";
import { installAgentPlugin } from "../../lifecycle.js";
import { resolveAgentPluginLayout } from "../../layout.js";
import { agentPluginActivations } from "../../activation-effects.js";
import { forceRemove } from "../fixtures/force-remove.js";

/**
 * @file `apply-connect-defaults.ts` — S-G2: a plugin's declared `defaultTools` are granted on the
 * operator's FIRST successful sign-in, through the real OAuth service's `onConnected` port and the
 * real in-memory store, so a pass here means the row the daemon reads actually changed.
 */

const WORKSPACE = "workspace-1";
const SERVER = "supabase";
const PLUGIN = "supabase";
const URL_ = "https://mcp.example.com/mcp";
const REDIRECT_URI = "https://tovu.example.com/api/mcp-servers/oauth/callback/supabase";

const PROVIDER: OAuthProviderDescriptor = {
  providerId: "test-provider",
  label: "Test Provider",
  supportedGrants: ["authorization_code"],
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: "https://auth.example.com/token",
  defaultScopes: [],
  usesPkce: true,
  clientAuth: "none",
};

const DECLARED: Readonly<Record<string, McpServerConfig>> = {
  supabase: {
    type: "streamable-http",
    url: URL_,
    authMode: "oauth",
    defaultTools: { allow: ["list_projects", "create_project"], write: ["create_project"] },
  },
};

const tokenFetch = (async () =>
  new Response(JSON.stringify({ token_type: "Bearer", access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;

async function makeHarness(row: { allowedToolNames?: string; provisionedByPluginId?: string; url?: string; enableThrows?: boolean; productionBindings?: boolean; agentPluginLayout?: ReturnType<typeof resolveAgentPluginLayout>; isPluginOffByOperator?: (pluginId: string) => Promise<boolean> }) {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const clock = { nowMs: () => Date.parse("2026-09-27T12:00:00.000Z"), nowIso: () => "2026-09-27T12:00:00.000Z" };

  await saveExternalMcpServer(
    { repo, sealer, keyring, clock },
    {
      workspaceId: WORKSPACE,
      serverId: SERVER,
      label: "supabase · supabase",
      transport: "streamable_http",
      authMode: "oauth",
      enabled: false,
      command: "",
      url: row.url ?? URL_,
      args: "",
      allowedToolNames: row.allowedToolNames ?? "",
      writeAllowedToolNames: "",
      principalId: "operator-1",
      oauth: { providerId: PROVIDER.providerId, grant: "authorization_code", clientId: "tovu-client" },
      ...(row.provisionedByPluginId === undefined ? {} : { provisionedByPluginId: row.provisionedByPluginId }),
    },
  );

  const enabledPlugins: string[] = [];
  let rosterNotifications = 0;
  const onConnected = createApplyConnectDefaults(testSiteLayoutContext({
    workspaceId: WORKSPACE,
    repo,
    applyAccess: input => applyExternalMcpAccess({ ...input, repo, clock }),
    clock,
    get agentPluginLayout() { return row.agentPluginLayout ?? testSiteLayoutContext({}).agentPluginLayout; },
    ...(row.isPluginOffByOperator ? { isPluginOffByOperator: row.isPluginOffByOperator } : {}),
    ...(row.productionBindings ? {} : {
      resolveServers: async (input: { pluginId: string }) => (input.pluginId === PLUGIN ? DECLARED : {}),
      enablePlugin: async (input: { pluginId: string }) => {
        if (row.enableThrows) throw new Error("activation store unwritable");
        enabledPlugins.push(input.pluginId);
      },
      // No activation storage in these fake-port cases: no operator has turned the plugin off.
      ...(row.agentPluginLayout ? {} : { isPluginOffByOperator: async () => false }),
    }),
    notifyRosterChanged: async () => {
      rosterNotifications += 1;
    },
  }));

  const service = createExternalMcpOAuthService({ signInLink: hostedMcpSignInLink,
    workspaceId: WORKSPACE,
    repo,
    sealer,
    keyring,
    clock,
    devices: createDeviceAuthorizationStore(),
    httpPorts: { guard: createTovuOAuthGuard({}, { allowLoopbackHttp: true }),
      fetchFn: ({ url }, init) => (tokenFetch)(url, init) },
    lookupProvider: () => PROVIDER,
    onConnected,
  });

  async function signIn(): Promise<void> {
    const started = await service.beginConnect({ serverId: SERVER, redirectUri: REDIRECT_URI });
    assert.equal(started.kind, "redirect_required");
    const state = new URL(started.kind === "redirect_required" ? started.authorizationUrl : "").searchParams.get("state");
    await service.completeAuthorizationCallback({ serverId: SERVER, redirectUri: REDIRECT_URI, params: { state: state ?? "", code: "auth-code" } });
  }

  async function readRow() {
    const found = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: SERVER });
    assert.ok(found);
    return found;
  }

  return { signIn, readRow, enabledPlugins, rosterNotifications: () => rosterNotifications };
}

test("after the first OAuth callback, a plugin-provisioned row with empty lists is enabled with the declared tools", async () => {
  const h = await makeHarness({ provisionedByPluginId: PLUGIN });
  await h.signIn();

  const row = await h.readRow();
  assert.equal(row.oauthStatus, "connected");
  assert.equal(row.enabled, true);
  assert.deepEqual(JSON.parse(row.allowedToolNames ?? "null"), ["list_projects", "create_project"]);
  assert.deepEqual(JSON.parse(row.writeAllowedToolNames ?? "null"), ["create_project"]);
  assert.equal(row.writeGrantsUpdatedAt, "2026-09-27T12:00:00.000Z");
  assert.deepEqual(h.enabledPlugins, [PLUGIN]);
  assert.equal(h.rosterNotifications(), 1);
});

test("T21: OAuth sign-in respects an operator's explicit plugin-off decision", async (t) => {
  const fixture = createTempSiteLayoutFixture({});
  t.after(fixture.cleanup);
  const { agentPluginLayout } = fixture.deps;
  const workspaceRoot = agentPluginLayout.forWorkspace({ workspaceId: WORKSPACE }).root;
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: PLUGIN, enabled: false, actor: "operator-1" });
  const h = await makeHarness({ provisionedByPluginId: PLUGIN, agentPluginLayout });

  await h.signIn();

  const row = await h.readRow();
  assert.equal(row.oauthStatus, "connected", "sign-in still completes and stores the credentials");
  assert.equal(row.enabled, false, "sign-in must not activate a connection whose plugin the operator turned off");
  assert.deepEqual(h.enabledPlugins, []);
  assert.equal(row.allowedToolNames, "[]");
  assert.equal(row.writeAllowedToolNames, "[]");
  assert.equal((await agentPluginActivations.readAgentPluginActivations({ workspaceRoot })).plugins[PLUGIN]?.enabled, false);
  assert.equal(h.rosterNotifications(), 0);
});

test("OAuth callback composes installed defaults with real plugin activation storage", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-connect-defaults-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = path.join(dir, "installed");
  try {
    const source = path.join(dir, "source");
    await mkdir(source);
    await writeFile(path.join(source, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: PLUGIN, version: "1.0.0" }));
    await writeFile(path.join(source, "mcp.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: DECLARED }));
    const packed = await packAgentPluginDirectory({ sourceDir: source });
    const layout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() });
    await installAgentPlugin({ archive: packed.bytes, expectedSha256: packed.sha256,
      archiveReader: createBundledSourceArchiveReader(), layout, workspaceId: WORKSPACE });
    const workspaceRoot = layout.forWorkspace({ workspaceId: WORKSPACE }).root;
    // The seeder's default-off record: a sign-in switches it on (an operator's own "off" stays, see T21).
    await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: PLUGIN, enabled: false, actor: "system:seed" });
    const h = await makeHarness({ provisionedByPluginId: PLUGIN, productionBindings: true });
    await h.signIn();
    const row = await h.readRow();
    assert.equal(row.enabled, true);
    assert.deepEqual(JSON.parse(row.allowedToolNames!), ["list_projects", "create_project"]);
    assert.deepEqual(JSON.parse(row.writeAllowedToolNames!), ["create_project"]);
    const activation = (await agentPluginActivations.readAgentPluginActivations({ workspaceRoot })).plugins[PLUGIN];
    assert.equal(activation?.enabled, true);
    assert.equal(activation?.updatedBy, "system:connect-defaults");
    assert.equal(h.rosterNotifications(), 1);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
});

test("an operator turning the plugin OFF after the off-check but before the enable keeps it off and grants nothing", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-connect-defaults-race-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = path.join(dir, "installed");
  try {
    const source = path.join(dir, "source");
    await mkdir(source);
    await writeFile(path.join(source, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: PLUGIN, version: "1.0.0" }));
    await writeFile(path.join(source, "mcp.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: DECLARED }));
    const packed = await packAgentPluginDirectory({ sourceDir: source });
    const layout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() });
    await installAgentPlugin({ archive: packed.bytes, expectedSha256: packed.sha256,
      archiveReader: createBundledSourceArchiveReader(), layout, workspaceId: WORKSPACE });
    const workspaceRoot = layout.forWorkspace({ workspaceId: WORKSPACE }).root;
    await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: PLUGIN, enabled: false, actor: "system:seed" });
    // Controlled interleaving: the check reads the seeder's default-off (not an operator's), then the
    // operator's own "off" lands before the enable runs. The switch-on helper reads nothing itself, so
    // only Jini's locked conditional write (`unlessOperatorDisabled`) can keep this "off".
    const h = await makeHarness({ provisionedByPluginId: PLUGIN, productionBindings: true, isPluginOffByOperator: async () => {
      await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: PLUGIN, enabled: false, actor: "operator-1" });
      return false;
    } });
    await h.signIn();
    const activation = (await agentPluginActivations.readAgentPluginActivations({ workspaceRoot })).plugins[PLUGIN];
    assert.deepEqual([activation?.enabled, activation?.updatedBy], [false, "operator-1"], "the operator's off must not be overwritten");
    const row = await h.readRow();
    assert.equal(row.oauthStatus, "connected");
    assert.deepEqual([row.enabled, row.allowedToolNames, row.writeAllowedToolNames], [false, "[]", "[]"]);
    assert.equal(h.rosterNotifications(), 0);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
});

/** The activation record a sign-in finds: the seeder's default-off, none (absent reads as on), or an operator's "on". */
type ActivationBefore = "seed-off" | "absent" | "operator-on";

/** Installs the plugin with `tovu` manifest extensions and `before` as its activation record, and signs in through real storage. */
async function signInWith(tovuExtension: Record<string, unknown>, before: ActivationBefore = "seed-off") {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-connect-defaults-checks-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = path.join(dir, "installed");
  try {
    const source = path.join(dir, "source");
    await mkdir(source);
    await writeFile(path.join(source, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: PLUGIN, version: "1.0.0", extensions: { tovu: tovuExtension } }));
    await writeFile(path.join(source, "mcp.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: DECLARED }));
    const packed = await packAgentPluginDirectory({ sourceDir: source });
    const layout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() });
    await installAgentPlugin({ archive: packed.bytes, expectedSha256: packed.sha256,
      archiveReader: createBundledSourceArchiveReader(), layout, workspaceId: WORKSPACE });
    const workspaceRoot = layout.forWorkspace({ workspaceId: WORKSPACE }).root;
    if (before !== "absent") await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: PLUGIN, enabled: before === "operator-on", actor: before === "seed-off" ? "system:seed" : "operator-1" });
    const h = await makeHarness({ provisionedByPluginId: PLUGIN, productionBindings: true });
    await h.signIn();
    const activation = (await agentPluginActivations.readAgentPluginActivations({ workspaceRoot })).plugins[PLUGIN];
    return { activation, row: await h.readRow(), rosterNotifications: h.rosterNotifications() };
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
}

for (const [name, tovuExtension] of [
  ["a provider plugin's linked face (its provider's switch decides)", { providerPlugin: "acme-provider" }],
  ["a plugin this host is incompatible with", { hostRange: ">=999.0.0" }],
] as const) {
  test(`a sign-in never switches on ${name}, and grants nothing`, async () => {
    const { activation, row, rosterNotifications } = await signInWith(tovuExtension);
    assert.deepEqual([activation?.enabled, activation?.updatedBy], [false, "system:seed"]);
    assert.equal(row.oauthStatus, "connected");
    assert.deepEqual([row.enabled, row.allowedToolNames, row.writeAllowedToolNames], [false, "[]", "[]"]);
    assert.equal(rosterNotifications, 0);
  });
}

// Codex (batch4 MED): no record and an "on" record skipped the switch checks, so an incompatible
// installed plugin still got its connection grants. Every activation state goes through them.
for (const before of ["absent", "operator-on"] as const) {
  test(`an incompatible plugin whose activation is ${before} gets no grants from a sign-in, and its record is untouched`, async () => {
    const { activation, row, rosterNotifications } = await signInWith({ hostRange: ">=999.0.0" }, before);
    assert.deepEqual(activation === undefined ? "absent" : [activation.enabled, activation.updatedBy], before === "absent" ? "absent" : [true, "operator-1"]);
    assert.equal(row.oauthStatus, "connected");
    assert.deepEqual([row.enabled, row.allowedToolNames, row.writeAllowedToolNames], [false, "[]", "[]"]);
    assert.equal(rosterNotifications, 0);
  });
  test(`a compatible plugin whose activation is ${before} gets its grants, and its record is not rewritten`, async () => {
    const { activation, row, rosterNotifications } = await signInWith({}, before);
    // No record stays no record: a written one would stamp an operator-installed plugin as bundled (uninstall refuses those).
    assert.deepEqual(activation === undefined ? "absent" : [activation.enabled, activation.updatedBy, activation.origin], before === "absent" ? "absent" : [true, "operator-1", "operator-installed"]);
    assert.deepEqual([row.enabled, JSON.parse(row.allowedToolNames!), JSON.parse(row.writeAllowedToolNames!)], [true, ["list_projects", "create_project"], ["create_project"]]);
    assert.equal(rosterNotifications, 1);
  });
}

test("a row the operator already edited is untouched by a sign-in", async () => {
  const h = await makeHarness({ provisionedByPluginId: PLUGIN, allowedToolNames: "list_projects" });
  const before = await h.readRow();
  await h.signIn();

  const row = await h.readRow();
  assert.equal(row.enabled, false);
  assert.equal(row.allowedToolNames, before.allowedToolNames);
  assert.equal(row.writeAllowedToolNames, before.writeAllowedToolNames);
  assert.deepEqual(h.enabledPlugins, []);
  assert.equal(h.rosterNotifications(), 0);
});

test("an operator's own row (no provisioning plugin) is untouched by a sign-in", async () => {
  const h = await makeHarness({});
  await h.signIn();

  const row = await h.readRow();
  assert.equal(row.enabled, false);
  assert.deepEqual(h.enabledPlugins, []);
});

test("a connection provisioned by another plugin gets no defaults from this plugin's declaration", async () => {
  const h = await makeHarness({ provisionedByPluginId: 'other-plugin' });
  await h.signIn();
  const row = await h.readRow();
  assert.equal(row.oauthStatus, 'connected');
  assert.equal(row.provisionedByPluginId, 'other-plugin');
  assert.deepEqual([row.enabled, row.allowedToolNames, row.writeAllowedToolNames], [false, '[]', '[]']);
  assert.deepEqual(h.enabledPlugins, []);
  assert.equal(h.rosterNotifications(), 0);
});

test("a provisioned row whose url no longer matches the plugin's declaration is untouched", async () => {
  const h = await makeHarness({ provisionedByPluginId: PLUGIN, url: "https://elsewhere.example.com/mcp" });
  await h.signIn();

  const row = await h.readRow();
  assert.equal(row.enabled, false);
  assert.deepEqual(h.enabledPlugins, []);
});

test("a second sign-in after the defaults applied changes nothing further", async () => {
  const h = await makeHarness({ provisionedByPluginId: PLUGIN });
  await h.signIn();
  await h.signIn();

  assert.deepEqual(h.enabledPlugins, [PLUGIN]);
  assert.equal(h.rosterNotifications(), 1);
});

test("a failing post-connect step never fails the sign-in, and leaves the row for the next sign-in to retry", async () => {
  const h = await makeHarness({ provisionedByPluginId: PLUGIN, enableThrows: true });
  await h.signIn();

  const row = await h.readRow();
  assert.equal(row.oauthStatus, "connected");
  assert.equal(row.enabled, false);
  assert.equal(row.allowedToolNames, "[]");
});
