import { mcpTestPort, credentialTestPort } from "../../../../apps/website/src/features/agent-plugins/__tests__/fixtures/connection-service-ports.ts";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import "../../../../apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.ts";
import { planAgentPluginMcpFederation } from "@jini-ai/agent-plugins/connect";
import { mcpServerTrustClassifier } from "../../../../apps/website/src/features/agent-plugins/lifecycle.ts";
import { tovuFederationMessages } from "../../../../apps/website/src/features/agent-plugins/federate-mcp.ts";
import { buildAgentPluginAccessTokenFormWithPorts } from "@jini-ai/agent-plugins/connect";
import { agentPluginCardHost } from "../../../../apps/website/src/features/agent-plugins/card-host-bindings.ts";
import { tovuAccessTokenFormMessages } from "../../../../apps/website/src/features/agent-plugins/connect-card-ui.ts";
import { federatedCallConfirmationForAction } from "@jini-ai/mcp/federation";

import { mcpServerTrustClassifier as classifyAgentPluginMcpServerTrust } from "../../../../apps/website/src/features/agent-plugins/lifecycle.ts";
import { provisionAgentPluginMcpServers } from "../../../../apps/website/src/features/agent-plugins/federate-mcp.ts";
import { parseAgentPluginMcpConfig } from "@jini-ai/agent-plugins/lifecycle";
import { parsePluginCredentialCards } from "@jini-ai/agent-plugins/connect";

import { buildAgentPluginConnectRegistrations } from "../../../../apps/website/src/features/agent-plugins/tool-registrations.ts";
import { saveAgentPluginToken } from "../../../../apps/website/src/features/agent-plugins/access-token-tool.ts";
import { buildCredentialSaveRegistrations } from "../../../../apps/website/src/features/custom-credentials/credential-save-tool.ts";
import { InMemoryCustomCredentialSetRepo } from "../../../../apps/website/src/features/custom-credentials/repo.memory.ts";
import { createCustomCredential, resolveCustomCredentialByLabel } from "../../../../apps/website/src/features/custom-credentials/store.ts";
import { InMemoryExternalMcpServerRepo } from "../../../../apps/website/src/features/external-mcp/external-mcp-store.memory.js";
import { InMemoryKeyring } from "../../../../apps/website/src/features/webhooks/keyring.env.ts";
import { resolveAgentPluginLayout } from "../../../../apps/website/src/features/agent-plugins/layout.ts";
import { resolveSiteRoot } from "../../../../apps/website/src/platform/site-dir/index.ts";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { agentPluginSourceDir } from "../../../../development/test-support/agent-plugin-source.mjs";

// Moved from content/agent-plugins/resend (D-W): the plugin ships as @jini-ai/agent-plugins/resend; this Tovu-bound test reads it from there.
const PLUGIN_ROOT = agentPluginSourceDir({ pluginId: "resend" });

/**
 * @file The Resend plugin's connection to Resend's official hosted MCP server: one remote server
 * the federation auto-provisions, a Full access account key through the generic token card, default
 * tools that leave out what the per-call confirm card cannot catch, and a skill that keeps the
 * site's own mail on Tovu's tools. Parses the real package files; no network.
 */

const PACKAGE_ROOT = PLUGIN_ROOT;
const MCP_URL = "https://mcp.resend.com/mcp";

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(PACKAGE_ROOT, relativePath), "utf8"));
}

async function readServer() {
  const parsed = parseAgentPluginMcpConfig({ value: await readJson("mcp.json") }, { pluginManifest: await readJson("plugin.json") });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.config.serverIds, ["resend"]);
  const server = parsed.config.servers.resend;
  assert.ok(server && server.type !== "stdio");
  return server;
}

async function readSkill() {
  return (await readFile(new URL("../GUIDANCE.md", import.meta.url), "utf8")) + "\n"
    + await readFile(path.join(PACKAGE_ROOT, "skills/resend/SKILL.md"), "utf8");
}

test("mcp.json declares Resend's hosted token-authenticated server, auto-provisioned as 'resend'", async () => {
  const server = await readServer();
  assert.deepEqual({ type: server.type, url: server.url, tovuAuthMode: server.authMode }, { type: "streamable-http", url: MCP_URL, tovuAuthMode: "none" });
  assert.equal(server.headers, undefined, "a key in a header would never be sealed; it goes through the token form");
  assert.equal(classifyAgentPluginMcpServerTrust(server), "auto-admit");
  const plan = planAgentPluginMcpFederation({ servers: { resend: server }, classifyTrust: mcpServerTrustClassifier, messages: tovuFederationMessages });
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.toUpsert, [{ connectionId: "resend", serverKey: "resend", url: MCP_URL, authMode: "none", acceptsAccessToken: true }]);
});

test("the account key points at Resend's API keys page and probes an endpoint a Sending access key cannot read", async () => {
  const server = await readServer();
  // GET /domains: 200 for Full access, 401 restricted_api_key for Sending access (refused before saving).
  assert.deepEqual(server.tokenAuth, { helpUrl: "https://resend.com/api-keys", probeUrl: "https://api.resend.com/domains" });
});

test("default tools: within the cap, read and write partition allow, and the happy path is granted", async () => {
  const { allow, write, read } = (await readServer()).defaultTools;
  assert.ok(allow.length <= 64);
  assert.equal(new Set(allow).size, allow.length);
  assert.deepEqual([...read, ...write].sort(), [...allow].sort());
  assert.ok(read.every((name) => /^(?:get|list)-/.test(name)), "only get/list tools are declared read");
  for (const needed of ["list-domains", "get-domain", "create-domain", "verify-domain", "list-broadcasts", "create-broadcast", "list-contacts", "create-contact", "list-segments", "list-templates", "send-email", "get-usage"]) {
    assert.ok(allow.includes(needed), `'${needed}' must be granted on sign-in`);
  }
});

test("default tools leave out removals, mass sends, and anything that would put a new secret in the chat", async () => {
  const { allow } = (await readServer()).defaultTools;
  for (const name of allow) {
    assert.doesNotMatch(name, /^(?:remove|batch-remove)-/, `${name}: removals cannot be undone and get no confirm card`);
  }
  for (const name of ["send-broadcast", "create-api-key", "update-api-key", "remove-api-key", "create-webhook", "update-webhook", "rotate-webhook-signing-secret", "replay-webhook-event", "revoke-oauth-grant", "create-contact-import"]) {
    assert.equal(allow.includes(name), false, `${name} must stay off by default`);
  }
});

test("every granted tool that mails a person asks the person first", async () => {
  const { allow } = (await readServer()).defaultTools;
  const sends = allow.filter((name) => name.startsWith("send-"));
  assert.deepEqual(sends.sort(), ["send-batch-emails", "send-email"]);
  for (const remoteName of sends) {
    assert.equal(federatedCallConfirmationForAction({ remoteName, annotations: undefined, args: {} }), "confirm");
  }
});

test("SKILL.md keeps site mail on Tovu's tools and connects before any Resend account tool", async () => {
  const skill = await readSkill();
  for (const tool of ["system_get_mail_status", "mail_set_provider", "mail_send_test", "dns_*", "agent_plugin_connect { pluginId: \"resend\" }"]) {
    assert.ok(skill.includes(tool), `SKILL.md must name ${tool}`);
  }
  assert.ok(skill.indexOf("agent_plugin_connect") < skill.indexOf('credential_save { kind: "plugin-provider", target: "resend-mcp" }'));
});

test("SKILL.md saves both keys through the secure form, each with the permission it needs", async () => {
  const skill = await readSkill();
  assert.ok(skill.includes('credential_save { kind: "plugin-provider", target: "resend-mcp" }'), "the Full access key goes through the plugin's own card");
  assert.match(skill, /\*\*Full access\*\*/);
  assert.ok(skill.includes('credential_save { kind: "plugin-provider", target: "resend" }'), "the site-mail key goes through the plugin's own key card");
  assert.match(skill, /\*\*Sending access\*\*/);
  assert.match(skill, /Never ask for the key in chat/);
});

test("the Full access card is the plugin's own, saves to the account connection, and says which key to make", async () => {
  const parsed = parsePluginCredentialCards({ raw: await readFile(path.join(PACKAGE_ROOT, "plugin.json"), "utf8") });
  assert.equal(parsed.ok, true);
  const card = parsed.descriptors.find((descriptor) => descriptor.providerId === "resend-mcp");
  assert.deepEqual(card.usedFor, ["Adds and verifies your email domain", "Manages contacts and broadcasts", "Manages email templates and reads email activity and account usage", "Sends one-off emails you request"]);
  // agent-plugin-token on "resend" seals it on the MCP row, apart from the site's sending key.
  assert.deepEqual({ saveKind: card.saveKind, saveTarget: card.saveTarget, helpUrl: card.helpUrl }, { saveKind: "agent-plugin-token", saveTarget: "resend", helpUrl: "https://resend.com/api-keys" });
  const form = JSON.stringify(buildAgentPluginAccessTokenFormWithPorts({ spec: { credentials: credentialTestPort({}), pluginDisplayName: "Resend", helpUrl: card.helpUrl, credentialCard: card }, app: agentPluginCardHost.token.formApp, messages: tovuAccessTokenFormMessages }));
  assert.match(form, /Connect Resend with a Full access key/);
  assert.match(form, /Create API Key.*Full access/);
  assert.match(form, /keeps your site's sending key/);
});

/** Keep plaintext behind opaque handles so assertions can detect leaks into stored rows. */
function accountKeySealer() {
  const plaintexts = new Map();
  return {
    seal: async ({ plaintext, key, aad }) => {
      assert.ok(aad);
      const ciphertext = `opaque-${plaintexts.size}`;
      plaintexts.set(ciphertext, plaintext);
      return { keyId: key.keyId, ciphertext, nonce: "fixture-nonce", alg: "fixture" };
    },
    open: async ({ sealed }) => {
      assert.ok(plaintexts.has(sealed.ciphertext));
      return plaintexts.get(sealed.ciphertext);
    },
  };
}

async function prepareAccountKeyFixture() {
  const server = await readServer();
  const parsed = parsePluginCredentialCards({ raw: await readFile(path.join(PACKAGE_ROOT, "plugin.json"), "utf8") });
  assert.equal(parsed.ok, true);
  const card = { ...parsed.descriptors.find(entry => entry.providerId === "resend-mcp"), pluginId: "resend" };
  const mail = await readJson("jini-mail-adapters.json");
  const label = mail.adapters[0].credentialLabel;
  const workspaceId = "resend-key-test";
  const repo = new InMemoryExternalMcpServerRepo();
  const credentials = new InMemoryCustomCredentialSetRepo();
  const keyring = new InMemoryKeyring();
  const clock = createSystemClock();
  const idGen = createRandomUuidGenerator();
  const sealer = accountKeySealer();
  await createCustomCredential({ repo: credentials, sealer, keyring, clock, idGen }, {
    workspaceId, label, category: "ops", baseUrl: "https://api.resend.com", connection: { token: "site-sending-key" },
  });
  const sendingBefore = await credentials.listByWorkspace({ workspaceId });
  const requests = [];
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock, idGenerator: idGen, defaultChannel: "mcp-ui" }) };
  const deps = {
    workspaceId, agentPluginLayout: resolveAgentPluginLayout({ siteDir: resolveSiteRoot() }), clock,
    authorize: async () => ({ allowed: true, reason: "fixture" }),
    mcp: mcpTestPort({ repo, sealer, keyring, clock }),
    credentials: credentialTestPort({ loadCards: async () => [card], httpClient: { send: async request => { requests.push(request); return { status: 200, headers: {}, bodyText: "[]" }; } } }),
    preferences: { locale: async () => "en" },
    resolveInstalledPlugin: async id => id === "resend" ? { servers: { resend: server } } : null,
    externalMcpOAuth: { beginConnect: async () => { throw new Error("token-only account must not start OAuth"); }, isValidationError: () => false },
    isPluginOffByOperator: async () => false, switchPluginOn: async () => true,
    onConnected: async () => undefined,
    notifyRosterChanged: async () => undefined,
  };
  // Model a provisioned older declaration: reconciliation must retain the operator's grants.
  await provisionAgentPluginMcpServers(deps.mcp, {
    workspaceId, pluginId: "resend", servers: { resend: { ...server, authMode: "oauth" } }, principalId: "operator",
  });
  const oldRow = await repo.findByServerId({ workspaceId, serverId: "resend" });
  assert.equal(oldRow?.authMode, "oauth");
  // A real edit advances the version, which is what marks the grants as the operator's.
  assert.equal(await repo.updateIfVersion({ record: { ...oldRow, enabled: true, allowedToolNames: JSON.stringify(["list-domains"]), writeAllowedToolNames: "[]" }, expectedVersion: oldRow.version, replaces: { sealedEnv: oldRow.sealedEnv, sealedOAuth: oldRow.sealedOAuth } }), true);
  return { deps, surfaces, card, repo, credentials, sealer, label, workspaceId, sendingBefore, requests };
}

async function submitAccountKey({ registration, toolId, surfaces }) {
  const emitted = [];
  const { promise: cardOpened, resolve: openCard } = Promise.withResolvers();
  const pending = registration.handler({
    executionId: "account-key", run: { id: "run" }, principal: { id: "operator" }, signal: AbortSignal.timeout(5000),
    input: toolId === "agent_plugin_connect" ? { pluginId: "resend" } : { kind: "plugin-provider", target: "resend-mcp" },
  }, { emitSurface: async surface => {
    emitted.push(surface);
    const html = surface.payload.resource.resource.text;
    const exchangeId = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`))?.[1];
    if (exchangeId) openCard(exchangeId);
  } });
  // Connect reads activation before opening the card. Observe the emission instead of counting
  // event-loop turns while the filesystem read is pending.
  const exchangeId = await Promise.race([cardOpened, pending.then(() => undefined)]);
  assert.ok(exchangeId, "the actual secure token card must open");
  assert.match(JSON.stringify(emitted), /Connect Resend with a Full access key/);
  assert.deepEqual(surfaces.surfaceExchanges.deliver({ exchangeId, principalId: "operator", params: { token: "account-full-access-key" } }, { toolId: "credential_save" }), { ok: true });
  const result = await pending;
  if (toolId === "agent_plugin_connect") assert.equal(result.status, "connected");
  else assert.equal(result.saved, true);
  assert.ok(!JSON.stringify([result, emitted]).includes("account-full-access-key"));
}

/** Exercise the registered tool and real save owner with memory stores and injected HTTP/sealing. */
async function saveAccountKey({ toolId }) {
  const { deps, surfaces, card, repo, credentials, sealer, label, workspaceId, sendingBefore, requests } = await prepareAccountKeyFixture();
  const unused = async () => { throw new Error("unexpected credential owner"); };
  const adapters = {
    apiCreate: unused, apiRotate: unused, mediaProvider: unused, sourceControl: unused, publishHost: unused, pluginProvider: unused,
    agentPluginToken: (ctx, optional = {}) => saveAgentPluginToken({ routeDeps: deps, surfaces, ctx }, optional),
  };
  const registrations = toolId === "agent_plugin_connect" ? buildAgentPluginConnectRegistrations(deps, surfaces) : buildCredentialSaveRegistrations({
    adapters, loadPluginCredentialCards: async () => [card], authorizePluginProvider: async () => undefined,
  });
  const registration = registrations.find(entry => entry.descriptor.id === toolId);
  assert.ok(registration);
  await submitAccountKey({ registration, toolId, surfaces });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.resend.com/domains");
  assert.equal(requests[0].headers.Authorization, "Bearer account-full-access-key");
  const row = await repo.findByServerId({ workspaceId, serverId: "resend" });
  assert.equal(row.authMode, "static_env");
  assert.ok(row.sealedOAuth);
  assert.equal(row.allowedToolNames, JSON.stringify(["list-domains"]));
  assert.equal(row.writeAllowedToolNames, "[]");
  assert.equal(row.enabled, true);
  assert.deepEqual(await credentials.listByWorkspace({ workspaceId }), sendingBefore);
  assert.equal((await resolveCustomCredentialByLabel({ repo: credentials, sealer }, { workspaceId, label })).connection.token, "site-sending-key");
  assert.ok(!JSON.stringify(row).includes("account-full-access-key"));
  assert.equal(surfaces.surfaceExchanges.size(), 0);
}

test("resend_account_connection_is_key_based", { timeout: 15000 }, async () => {
  await saveAccountKey({ toolId: "agent_plugin_connect" });
  await saveAccountKey({ toolId: "credential_save" });
});

test("every mcp__resend__ tool SKILL.md names is granted by default", async () => {
  const skill = await readSkill();
  const { allow } = (await readServer()).defaultTools;
  const named = [...skill.matchAll(/mcp__resend__([a-z-]+)/g)].map((match) => match[1]).filter((name) => !name.endsWith("-"));
  assert.ok(named.length > 0);
  for (const name of named) assert.ok(allow.includes(name), `SKILL.md names mcp__resend__${name}, which is not granted`);
});

test("no file in the package carries a Resend key or webhook secret", async () => {
  const files = (await readdir(PACKAGE_ROOT, { recursive: true })).filter((file) => /\.(?:json|md|mjs)$/.test(file) && !file.startsWith("__tests__"));
  for (const file of files) {
    const text = await readFile(path.join(PACKAGE_ROOT, file), "utf8");
    assert.doesNotMatch(text, /\bre_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9+/]{8,}/, file);
  }
});
