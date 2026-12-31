import assert from "node:assert/strict";
import test from "node:test";

import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createContributionRegistry, type ToolExecutionContext, type ToolExecutionOptions, type ToolRegistration } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import { CONTENT_ENTRY_MAX_BODY_BYTES } from "@jini-ai/cms/admin-http/limits";
import { createPublishContentPeer, saveConnectedDestination } from "@jini-ai/cms/publish/content/peer-registry";
import { AesGcmSecretSealer, fingerprintSiteKeyHex } from "@jini-ai/platform/secrets";
import { set } from "@jini-ai/core/settings";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { ASSISTANT_CLI_PERMISSIONS_KEY, ASSISTANT_SUBAGENTS_NAMESPACE } from "@tovu/contracts/assistant-subagents-policy";

import { getExecutionCredential, setExecutionCredential } from "#src/assistant/execution-credential-store";
import { setSiteAssistantCredential } from "#src/assistant/site-credential-store";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import type { DerivedToolContributor, ToolContributor } from "#src/assistant/index";
import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { createRouteDeps } from "../app.js";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";

/**
 * @file The assistant's read-only status tools over the real composition and stores. Each test plants
 * secrets first and then requires that no part of them is anywhere in the answer.
 */

const SITE_KEY_HEX = "c0ffee5eedfacade".repeat(4);
const OWNER_KEY = "QZXJVKWPYHGRMNTLSUQZ";
const VISITOR_KEY = "ZWQKXJPHVYTNGRMSLUWK";
const PEER_KEY = "XKQZJWVGHYPRTMNSLQXV";
const PATH_TOKEN = "JQXZKVWYGHPRNMTSLQZK";

process.env.TOVU_SITE_KEY = SITE_KEY_HEX;

/** Fails on any run of `length` characters of `secret`, so a masked tail counts as a leak too. */
function assertNoPartOf(answer: unknown, secret: string, length = 4): void {
  const text = JSON.stringify(answer).toLowerCase();
  const needle = secret.toLowerCase();
  for (let start = 0; start + length <= needle.length; start++) {
    assert.ok(!text.includes(needle.slice(start, start + length)), `part of a secret is in the answer: ${text}`);
  }
}

async function harness(configure?: (deps: ReturnType<typeof createRouteDeps>) => void) {
  const deps = createRouteDeps();
  configure?.(deps);
  await deps.identityReady;
  const principalId = await deps.ownerPrincipalId;
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "exchange-1" }, defaultChannel: "mcp-ui" }, { idleTtlMs: 1000 });
  const registrations: ToolRegistration[] = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }),
    { surfaces: { surfaceExchanges }, options: { contributions } });
  const call = async (
    toolId: string, as: string = principalId, input: Record<string, unknown> = {}, options: ToolExecutionOptions = {},
    context: Partial<Pick<ToolExecutionContext, "noteDurableChange" | "signal">> = {},
  ): Promise<any> => {
    const registration = registrations.find((candidate) => candidate.descriptor.id === toolId);
    assert.ok(registration, `expected '${toolId}' to be wired`);
    return registration.handler({ executionId: "exec-1", principal: { id: as }, run: { id: "run-1" }, signal: new AbortController().signal, input, ...context }, options);
  };
  const keyring = new InMemoryKeyring();
  const secrets = { sealer: new AesGcmSecretSealer({ keyring }), keyring, clock: deps.clock };
  return { deps, principalId, call, secrets, surfaceExchanges };
}

test("the deployment overview answers with the screen's fields and no secret", async (t) => {
  process.env.TOVU_ADMIN_PASSWORD = OWNER_KEY;
  t.after(() => { delete process.env.TOVU_ADMIN_PASSWORD; });
  const { call } = await harness();
  const answer = await call("system_get_deployment_overview");
  assert.equal(typeof answer.defaultOwnerPasswordUnsafe, "boolean");
  assert.ok(answer.envVars.some((row: { name: string; set: boolean }) => row.name === "TOVU_SITE_KEY" && row.set), "status indicates that the site key is configured");
  assertNoPartOf(answer, OWNER_KEY);
  assertNoPartOf(answer, SITE_KEY_HEX, 6);
  await assert.rejects(() => call("system_get_deployment_overview", "nobody"));
});

test("the site key status names the source and health, never the key or its fingerprint", async () => {
  const { call } = await harness();
  const answer = await call("system_get_site_key_status");
  assert.equal(answer.source, "env");
  assert.equal(answer.healthy, answer.state === "active");
  assertNoPartOf(answer, SITE_KEY_HEX, 6);
  assertNoPartOf(answer, fingerprintSiteKeyHex({ hex: SITE_KEY_HEX }), 6);
  await assert.rejects(() => call("system_get_site_key_status", "nobody"));
});

test("saved assistant and visitor chat keys are reported without any part of them", async () => {
  const { deps, principalId, call, secrets } = await harness();
  await setExecutionCredential({ repo: deps.adminExecutionCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, principalId, apiKey: OWNER_KEY, model: "own-model", baseUrl: `https://proxy.example.com/t/${PATH_TOKEN}` });
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, apiKey: VISITOR_KEY, model: "visitor-model" });
  const answer = await call("assistant_get_key_status");
  assert.equal(answer.assistantKey.saved, true);
  assert.equal(answer.assistantKey.endpoint, "https://proxy.example.com");
  assert.equal(answer.visitorChatKey.saved, true);
  assert.equal(answer.visitorChatKey.model, "visitor-model");
  for (const secret of [OWNER_KEY, VISITOR_KEY, PATH_TOKEN]) assertNoPartOf(answer, secret);
  await assert.rejects(() => call("assistant_get_key_status", "nobody"));
});

test("publishing destinations are listed with their connection state and no key", async () => {
  const { deps, call, secrets } = await harness();
  const repo = deps.publishContentPeerRepo;
  await createPublishContentPeer({ deps: { repo, ...secrets, idGen: deps.idGen },
    input: { workspaceId: deps.workspaceId, label: "Staging", baseUrl: "https://staging.example.com", remoteWorkspaceId: "ws-staging", apiKey: PEER_KEY } });
  await saveConnectedDestination({ deps: { repo, clock: deps.clock, idGen: deps.idGen },
    input: { workspaceId: deps.workspaceId, label: "Live", baseUrl: "https://live.example.com", remoteWorkspaceId: "ws-live" } });
  const answer = await call("publish_content_list_peers");
  const state = Object.fromEntries(answer.peers.map((peer: { label: string; connected: boolean; hasSavedKey: boolean }) => [peer.label, [peer.connected, peer.hasSavedKey]]));
  assert.deepEqual(state, { Staging: [false, true], Live: [true, false] });
  assertNoPartOf(answer, PEER_KEY);
  await assert.rejects(() => call("publish_content_list_peers", "nobody"));
});

async function namedPeerHarness() {
  const h = await harness();
  const { deps, secrets } = h;
  const repo = deps.publishContentPeerRepo;
  const { id } = await createPublishContentPeer({ deps: { repo, ...secrets, idGen: deps.idGen },
    input: { workspaceId: deps.workspaceId, label: "Staging", baseUrl: "https://staging.example.com", remoteWorkspaceId: "ws-staging", apiKey: PEER_KEY } });
  return { ...h, id, repo, selected: { workspaceId: deps.workspaceId, id } };
}

test("renaming a named publishing peer keeps its saved credential and requires the route permission", async () => {
  const { call, principalId, id, repo, selected } = await namedPeerHarness();
  const input = { peerId: id, label: "Test site" };
  const original = await repo.findById(selected);
  assert.ok(original?.sealed, "the original provider credential has a sealed value");
  await assert.rejects(() => call("publish_content_rename_peer", "nobody", input), /not authorized for 'publish_content\.apply'/);
  const answer = await call("publish_content_rename_peer", principalId, input);
  assert.deepEqual(answer, { id, label: "Test site", hasSavedKey: true });
  assert.deepEqual((await repo.findById(selected))?.sealed, original.sealed);
  assertNoPartOf(answer, PEER_KEY);
});

test("peer changes record a durable change only after success", async (t) => {
  const { call, principalId, id, surfaceExchanges } = await namedPeerHarness();
  const noteDurableChange = t.mock.fn();
  const toolId = "publish_content_rename_peer";
  await assert.rejects(() => call(toolId, principalId, { peerId: "absent", label: "New name" }, {}, { noteDurableChange }));
  assert.equal(noteDurableChange.mock.callCount(), 0);

  assert.deepEqual(await call(toolId, principalId, { peerId: id, label: "New name" }, {}, { noteDurableChange }),
    { id, label: "New name", hasSavedKey: true });
  assert.equal(noteDurableChange.mock.callCount(), 1);

  const deleteToolId = "publish_content_delete_peer";
  const deleted = await call(deleteToolId, principalId, { peerId: id }, { emitSurface: async () => {
    surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision: "confirm" } }, { toolId: deleteToolId });
  } }, { noteDurableChange });
  assert.deepEqual(deleted, { deleted: true });
  assert.equal(noteDurableChange.mock.callCount(), 2);
});

test("removing a named publishing peer refuses without approval and confirms only the selected peer", async () => {
  const { call, principalId, surfaceExchanges, id, repo, selected } = await namedPeerHarness();
  const toolId = "publish_content_delete_peer";
  const input = { peerId: id };
  await assert.rejects(() => call(toolId, "nobody", input), /not authorized for 'publish_content\.apply'/);
  await assert.rejects(() => call(toolId, principalId, input), /confirm/i);
  const click = async (decision: "confirm" | "cancel") => call(toolId, principalId, input, { emitSurface: async surface => {
    assert.ok(await repo.findById(selected), "the peer still exists before approval");
    assertNoPartOf(surface, PEER_KEY);
    surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId });
  } });
  await click("cancel");
  assert.ok(await repo.findById(selected), "the declined deletion leaves the peer stored");
  assert.deepEqual(await click("confirm"), { deleted: true });
  assert.equal(await repo.findById(selected), null);
});

test("publish destinations include earlier projects and hide URL credentials", async () => {
  const { deps, call } = await harness();
  for (const projectName of ["first", "second"]) {
    await deps.publishHistoryStore.recordSuccess({ workspaceId: deps.workspaceId, entry: {
      kind: "deploy", target: "custom-server", projectName, url: `https://example.test/preview?token=${PATH_TOKEN}`,
      reachable: true, status: "ready", publishedAt: "2026-01-01T00:00:00Z", triggeredBy: "admin_ui",
    } });
  }
  const answer = await call("deployment_list_publish_destinations");
  assert.deepEqual(answer.destinations.map((row: { label: string }) => row.label).sort(), ["first", "second"]);
  assert.deepEqual(answer.destinations.map((row: { url: string; target: string; status: string }) =>
    [row.url, row.target, row.status]), [
    ["https://example.test", "custom-server", "confirmed"],
    ["https://example.test", "custom-server", "confirmed"],
  ]);
  assertNoPartOf(answer, PATH_TOKEN);
  await assert.rejects(() => call("deployment_list_publish_destinations", "nobody"));
});

test("execution provider settings preserve the saved key and belong to the caller", async () => {
  const { deps, principalId, call, secrets } = await harness();
  const scope = { workspaceId: deps.workspaceId, principalId };
  await setExecutionCredential({ repo: deps.adminExecutionCredentialRepo, ...secrets },
    { ...scope, apiKey: OWNER_KEY, protocol: "anthropic", providerId: "anthropic", model: "previous-model" });
  const input = { providerId: "anthropic", model: "updated-model" };
  const answer = await call("assistant_set_execution_provider_settings", principalId, input);
  assert.deepEqual(answer, { providerId: "anthropic", protocol: "anthropic", model: "updated-model", isSet: true });
  await assert.rejects(() => call("assistant_set_execution_provider_settings", principalId, { ...input, apiKey: PEER_KEY }));
  await assert.rejects(() => call("assistant_set_execution_provider_settings", "nobody", input));
  const stored = await deps.adminExecutionCredentialRepo.findByWorkspaceAndPrincipal(scope);
  assert.equal(stored?.model, "updated-model");
  assert.ok(stored?.sealed, "the settings write must retain the sealed credential");
});

test("visitor provider settings require the workspace permission and preserve the saved key", async () => {
  const { deps, principalId, call, secrets } = await harness();
  const scope = { workspaceId: deps.workspaceId };
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, ...secrets },
    { ...scope, apiKey: VISITOR_KEY, provider: "google", model: "previous-model" });
  const input = { provider: "google", model: "updated-model" };
  const answer = await call("assistant_set_visitor_provider_settings", principalId, input);
  assert.deepEqual(answer, { provider: "google", model: "updated-model", isSet: true });
  await assert.rejects(() => call("assistant_set_visitor_provider_settings", principalId, { ...input, password: PEER_KEY }));
  await assert.rejects(() => call("assistant_set_visitor_provider_settings", "nobody", input));
  const stored = await deps.siteAssistantCredentialRepo.findByWorkspaceId(scope.workspaceId);
  assert.equal(stored?.model, "updated-model");
  assert.ok(stored?.sealed, "the settings write must retain the sealed credential");
});

test("removing the visitor key uses the same permission and only clears the key after approval", async () => {
  const { call, deps, principalId, secrets, surfaceExchanges } = await harness();
  const model = "saved-visitor-model";
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, apiKey: VISITOR_KEY, provider: "anthropic", model });
  const toolId = "assistant_clear_visitor_credential";
  await assert.rejects(() => call(toolId, "nobody"), /not authorized for 'admin\.assistant\.manage'/);
  await assert.rejects(() => call(toolId), /confirm/i);
  const confirm = async (decision: "confirm" | "cancel") => call(toolId, principalId, {}, {
    emitSurface: async (surface) => {
      assertNoPartOf(surface, VISITOR_KEY);
      surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId });
    },
  });
  await confirm("cancel");
  assert.equal((await call("assistant_get_key_status")).visitorChatKey.saved, true);
  assert.deepEqual(await confirm("confirm"), { saved: false });
  const { visitorChatKey } = await call("assistant_get_key_status");
  assert.equal(visitorChatKey.saved, false);
  assert.equal(visitorChatKey.model, model);
});

test("removing an execution key clears only the selected key after the operator approves", async () => {
  const { call, deps, principalId, secrets, surfaceExchanges } = await harness();
  const repo = deps.adminExecutionCredentialRepo;
  const scope = { workspaceId: deps.workspaceId, principalId };
  const alternate = { ...scope, providerId: "openai" };
  const selected = { ...scope, providerId: "anthropic" };
  await setExecutionCredential({ repo, ...secrets },
    { ...alternate, protocol: "openai", model: "alternate-model", apiKey: PEER_KEY });
  await setExecutionCredential({ repo, ...secrets },
    { ...selected, protocol: "anthropic", model: "selected-model", apiKey: OWNER_KEY });
  const toolId = "assistant_clear_execution_credential";
  const input = { providerId: selected.providerId };
  await assert.rejects(() => call(toolId, "nobody", input), /not authorized for 'admin\.assistant\.use'/);
  await assert.rejects(() => call(toolId, principalId, { ...input, principalId: "other" }), /input|fields/i);
  let shown = 0;
  const click = async (decision: "confirm" | "cancel") => call(toolId, principalId, input, {
    emitSurface: async surface => {
      shown += 1;
      assertNoPartOf(surface, OWNER_KEY);
      assert.ok((await getExecutionCredential({ repo }, selected)).isSet, "the selected credential remains set before approval");
      surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId });
    },
  });
  await click("cancel");
  assert.ok((await getExecutionCredential({ repo }, selected)).isSet, "declining clears no credential");
  assert.deepEqual(await click("confirm"), { saved: false });
  const view = await getExecutionCredential({ repo }, selected);
  assert.equal(view.isSet, false);
  assert.equal(view.model, "selected-model");
  assert.ok((await getExecutionCredential({ repo }, alternate)).isSet, "the other provider's saved credential remains set");
  assert.equal(shown, 2);
});

test("the assistant can rename, pin and unpin only the operator’s own conversation", async () => {
  const { call, deps, principalId } = await harness();
  const own = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId });
  const other = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: "other-operator" });
  await own.create({ id: "own-conversation" });
  await other.create({ id: "other-conversation", title: "Other conversation" });
  const toolId = "assistant_chat_update";
  await assert.rejects(() => call(toolId, "nobody", { id: "own-conversation", pinned: true }), /not authorized/);
  await assert.rejects(() => call(toolId, principalId, { id: "other-conversation", pinned: true }), /not found/);
  assert.equal((await other.get({ id: "other-conversation" }))?.title, "Other conversation");
  const answer = await call(toolId, principalId, { id: "own-conversation", title: "Publishing plan", pinned: true });
  assert.deepEqual(answer, { id: "own-conversation", title: "Publishing plan", pinned: true });
  assert.equal((await own.get({ id: "own-conversation" }))?.pinned, true);
  assert.deepEqual(await call(toolId, principalId, { id: "own-conversation", pinned: false }),
    { id: "own-conversation", title: "Publishing plan", pinned: false });
  const conversation = await own.get({ id: "own-conversation" });
  assert.ok(conversation, "the requested conversation exists in the owner's history");
  // The stored view omits the pin field for unpinned conversations.
  assert.equal(conversation.pinned, undefined);
  assert.equal(conversation.title, "Publishing plan");
});

test("the assistant can create an empty durable conversation without starting a run", async () => {
  const { call, deps, principalId } = await harness();
  const own = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId });
  const toolId = "assistant_chat_create";
  await assert.rejects(() => call(toolId, "nobody"), /not authorized/);
  const { id } = await call(toolId);
  assert.equal((await own.get({ id }))?.id, id);
  assert.deepEqual(await own.messages({ conversationId: id }), []);
  const { id: seededId, title } = await call(toolId, principalId, { firstMessage: "Publishing plan" });
  assert.equal(title, "Publishing plan");
  assert.equal((await own.get({ id: seededId }))?.title, title);
  assert.deepEqual(await own.messages({ conversationId: seededId }), []);
});

test("deleting a saved conversation asks the operator and stays owner-scoped", async () => {
  const { call, deps, principalId, surfaceExchanges } = await harness();
  const own = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId });
  const other = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: "other-operator" });
  const id = "own-chat-to-remove";
  await own.create({ id });
  await other.create({ id: "other-chat-to-keep" });
  const toolId = "assistant_chat_delete";
  await assert.rejects(() => call(toolId, "nobody", { id }), /not authorized/);
  await assert.rejects(() => call(toolId, principalId, { id: "other-chat-to-keep" }), /not found/);
  await assert.rejects(() => call(toolId, principalId, { id }), /confirm/i);
  const click = async (decision: "confirm" | "cancel") => call(toolId, principalId, { id }, {
    emitSurface: async () => {
      assert.ok(await own.get({ id }), "the selected conversation remains available before approval");
      surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId });
    },
  });
  await click("cancel");
  assert.ok(await own.get({ id }), "declining keeps the selected conversation");
  assert.deepEqual(await click("confirm"), { deleted: true });
  assert.equal(await own.get({ id }), null);
  assert.ok(await other.get({ id: "other-chat-to-keep" }), "the other operator's conversation remains available");
});

test("chat cleanup previews without deleting and approval uses the same owned candidate snapshot", async () => {
  const reads: number[] = [];
  const writes: { ids: readonly string[]; before?: number }[] = [];
  const owners: string[] = [];
  const { call, principalId, surfaceExchanges } = await harness(deps => {
    deps.chatBulkDeletionFor = ({ scope }) => {
      owners.push(scope.ownerId);
      return {
        preview: async ({ before }) => {
          reads.push(before);
          return { before, ids: ["old-conversation"], kept: [], count: 1, bytes: 12 };
        },
        apply: async input => {
          writes.push({ ...input });
          return { deleted: [...input.ids], kept: [] };
        },
      };
    };
  });
  const before = 1_767_225_600_000;
  const preview = await call("assistant_chats_cleanup_preview", principalId, { before });
  assert.deepEqual(preview, { before, ids: ["old-conversation"], kept: [], count: 1, bytes: 12 });
  assert.deepEqual(writes, []);
  const toolId = "assistant_chats_cleanup";
  const result = await call(toolId, principalId, { before }, { emitSurface: async () => {
    assert.deepEqual(writes, []);
    surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision: "confirm" } }, { toolId });
  } });
  assert.deepEqual(result, { deleted: ["old-conversation"], kept: [] });
  assert.deepEqual(reads, [before, before]);
  assert.deepEqual(writes, [{ ids: ["old-conversation"], before }]);
  assert.deepEqual(owners, [principalId, principalId]);
});

test("deleting selected chats uses exactly the confirmed selection", async () => {
  const applied: (readonly string[])[] = [];
  const { call, principalId, surfaceExchanges } = await harness(deps => {
    deps.chatBulkDeletionFor = () => ({
      preview: async () => { throw new Error("a selected delete does not use age to choose chats"); },
      apply: async ({ ids }) => { applied.push(ids); return { deleted: [...ids], kept: [] }; },
    });
  });
  const toolId = "assistant_chats_delete_selected";
  const ids = ["first-conversation", "second-conversation"];
  const click = (decision: "confirm" | "cancel") => call(toolId, principalId, { ids }, {
    emitSurface: async () => {
      assert.deepEqual(applied, []);
      surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId });
    },
  });
  await click("cancel");
  assert.deepEqual(applied, []);
  assert.deepEqual(await click("confirm"), { deleted: ids, kept: [] });
  assert.deepEqual(applied, [ids]);
});

test("read tools with empty inputs decline unexpected fields", async () => {
  const { call, principalId } = await harness();
  for (const toolId of ["deployment_list_publish_destinations", "publish_backstop_status"]) {
    await assert.rejects(() => call(toolId, principalId, { apiKey: PEER_KEY }), /fields|argument/i);
  }
});

test("hand-send status is available to the owner and requires the route permission", async () => {
  const { call } = await harness();
  assert.equal((await call("publish_backstop_status")).allowed, true);
  await assert.rejects(() => call("publish_backstop_status", "nobody"), /owner and built-in admins/);
});

for (const [toolId, input] of [
  ["publish_backstop_get_run", { runId: "missing" }],
  ["publish_backstop_plan", { peerId: "missing", reason: "Update the footer", files: ["assets/footer.txt"] }],
  ["publish_backstop_send", { logId: "missing" }],
  ["publish_backstop_undo", { runId: "missing" }],
] as const) {
  test(`hand-send action ${toolId} checks permission before accessing its target`, async () => {
    const { call } = await harness();
    await assert.rejects(() => call(toolId, "nobody", input), /owner and built-in admins/);
  });
}

test("subagents read as on only when the owner's permission and the person's preference are both on", async () => {
  const { deps, principalId, call } = await harness();
  await deps.settingsUiTabsReady;
  await deps.siteTitleReady;
  const prefer = (value: boolean) => call("settings_set_value", principalId, { namespace: "core.interface", key: "preferSubagents", scope: "user", value });
  const read = () => call("assistant_get_subagents_status");
  assert.deepEqual(await read(), { on: true, permissionAllowed: true, preferSubagents: true });
  await prefer(false);
  assert.deepEqual(await read(), { on: false, permissionAllowed: true, preferSubagents: false });
  await prefer(true);
  await set({ deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, principals: deps.principalRepo, authorize: deps.authorize },
    input: { namespace: ASSISTANT_SUBAGENTS_NAMESPACE, key: ASSISTANT_CLI_PERMISSIONS_KEY, scope: "user", workspaceId: deps.workspaceId,
      principalId, callerPrincipalId: principalId, authWorkspaceId: deps.workspaceId,
      value: { enabled: true, capabilities: { ...assistantCliPermissions({ enabled: true, capabilities: { subagents: false } }).capabilities } } } });
  assert.deepEqual(await read(), { on: false, permissionAllowed: false, preferSubagents: true });
  await assert.rejects(() => call("assistant_get_subagents_status", "nobody"));
});

test("installed execution agents can be rescanned through the tool with the screen's permission", async () => {
  const calls: boolean[] = [];
  const { call, principalId } = await harness(deps => {
    const inventory = deps.assistantAgentInventory;
    assert.ok(inventory, "the tool inventory is returned for an authorized operator");
    deps.assistantAgentInventory = {
      ...inventory,
      listDetectedAssistantAgents: async ({ force } = {}) => {
        calls.push(force === true);
        return [{
          id: "codex", name: "Codex", bin: "codex", versionArgs: ["--version"], streamFormat: "text",
          available: true, version: "1.2.3", models: [], modelsSource: "live",
        }];
      },
      assistantAgentDiscoveryPending: () => true,
    };
  });
  await assert.rejects(() => call("assistant_detect_execution_agents", "nobody", { force: true }), /not authorized for 'admin\.assistant\.manage'/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await call("assistant_detect_execution_agents", principalId, { force: true }), {
    data: [{ id: "codex", label: "Codex", installed: true, version: "1.2.3", modelsSource: "live", discoveryPending: true }],
  });
  assert.deepEqual(calls, [true]);
});

test("the local agent test uses the screen's permission and scopes a fresh probe to one agent", async () => {
  const probed: unknown[] = [];
  const { call, principalId } = await harness(deps => {
    const inventory = deps.assistantAgentInventory;
    assert.ok(inventory, "the refreshed inventory is returned");
    deps.assistantAgentInventory = {
      ...inventory,
      runtime: {
        ...inventory.runtime,
        detectAgents: async (required, optional) => {
          probed.push({ required, optional });
          return [];
        },
      },
    };
  });
  await assert.rejects(() => call("assistant_test_execution_agent", "nobody", { agentId: "codex" }), /not authorized for 'admin\.assistant\.manage'/);
  assert.deepEqual(probed, []);
  await assert.rejects(() => call("assistant_test_execution_agent", principalId), /'agentId' is required/);
  assert.deepEqual(probed, []);
  assert.deepEqual(await call("assistant_test_execution_agent", principalId, { agentId: "codex", model: "example-model" }), {
    ok: false, message: "'codex' was not found on this server's PATH.",
  });
  assert.deepEqual(probed, [{ required: { agentIds: ["codex"] }, optional: { force: true } }]);
});

test("the assistant can read and change all four saved chat behavior preferences", async () => {
  const { call, principalId, deps } = await harness();
  await deps.settingsUiTabsReady;
  await Promise.all([deps.siteTitleReady, deps.siteConsentReady]);
  const settings = [
    { namespace: "core.assistant-chat-history", key: "compact", scope: "workspace", value: false },
    { namespace: "core.assistant-live-chats", key: "always_on", scope: "workspace", value: false },
    { namespace: "core.assistant-live-chats", key: "stop_on_exit", scope: "workspace", value: true },
    { namespace: "core.interface", key: "preferSubagents", scope: "user", value: false },
  ];
  for (const { namespace, key, scope, value } of settings) {
    await call("settings_set_value", principalId, { namespace, key, scope, value });
    const { data } = await call("settings_get_effective", principalId, { namespace });
    assert.equal(data.find((entry: { key: string }) => entry.key === key)?.value, value, `${namespace}.${key}`);
  }
});

const AUTOSAVE = { title: "Recovered title", slug: "recovered-title", bodyFormat: "html", bodyHtml: "<p>Draft text</p>" } as const;

async function autosaveHarness() {
  const { call, principalId, deps, surfaceExchanges } = await harness();
  const { post } = await call("content_post_create", principalId, { title: "Autosave fixture" });
  const snapshot = { ...AUTOSAVE, baseVersion: post.version, savedAt: deps.clock.nowIso(), savedByPrincipalId: principalId };
  return { call, principalId, deps, surfaceExchanges, post, snapshot };
}

test("an existing post with no parked autosave has the same empty read as the editor", async () => {
  const { call, principalId, post } = await autosaveHarness();
  assert.deepEqual(await call("content_autosave_read", principalId, { postId: post.slug }), { autosave: null });
});

test("an autosave can be parked with its original post version and read by slug", async () => {
  const { call, principalId, deps, post, snapshot } = await autosaveHarness();
  const { savedAt, savedByPrincipalId, ...body } = snapshot;
  deps.clock.nowIso = () => savedAt;
  await assert.rejects(() => call("content_autosave_write", "nobody", { postId: post.id, ...body }), /not authorized for 'content\.write'/);
  assert.deepEqual(await call("content_autosave_write", principalId, { postId: post.id, ...body, baseVersion: post.version + 1 }), { applied: false });
  assert.deepEqual(await call("content_autosave_write", principalId, { postId: post.id, ...body }), { applied: true });
  assert.deepEqual(await call("content_autosave_read", principalId, { postId: post.slug }), { autosave: { ...body, savedAt, savedByPrincipalId } });
  await assert.rejects(() => call("content_autosave_read", "nobody", { postId: post.id }), /not authorized for 'content\.write'/);
  assert.equal((await deps.postRepo.findById({ workspaceId: deps.workspaceId, id: post.id }))?.title, "Autosave fixture");
});

test("the autosave tool observes the editor body limit and reports only applied writes", async (t) => {
  const { call, principalId, post } = await autosaveHarness();
  const toolId = "content_autosave_write";
  const input = { ...AUTOSAVE, postId: post.id, baseVersion: post.version };
  const noteDurableChange = t.mock.fn();
  const tooLarge = { ...input, bodyHtml: "x".repeat(CONTENT_ENTRY_MAX_BODY_BYTES) };
  await assert.rejects(() => call(toolId, principalId, tooLarge, {}, { noteDurableChange }), /Content too large to save/);
  assert.deepEqual(await call(toolId, principalId, { ...input, baseVersion: post.version + 1 }, {}, { noteDurableChange }), { applied: false });
  assert.deepEqual(await call("content_autosave_read", principalId, { postId: post.id }), { autosave: null });
  assert.equal(noteDurableChange.mock.callCount(), 0);

  assert.deepEqual(await call(toolId, principalId, input, {}, { noteDurableChange }), { applied: true });
  assert.equal(noteDurableChange.mock.callCount(), 1);
});

test("discarding an autosave waits for the operator's approval", async () => {
  const { call, principalId, deps, surfaceExchanges, post, snapshot } = await autosaveHarness();
  const key = { workspaceId: deps.workspaceId, id: post.id };
  assert.deepEqual(await deps.postRepo.writeAutosave({ ...key, snapshot }), { applied: true });
  const toolId = "content_autosave_clear";
  const input = { postId: post.id };
  await assert.rejects(() => call(toolId, "nobody", input), /not authorized for 'content\.write'/);
  await assert.rejects(() => call(toolId, principalId, input), /confirm/i);
  assert.deepEqual(await deps.postRepo.readAutosave(key), snapshot);
  for (const decision of ["cancel", "confirm"] as const) {
    await call(toolId, principalId, input, { emitSurface: async () => {
      assert.deepEqual(await deps.postRepo.readAutosave(key), snapshot);
      surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId });
    } });
    assert.deepEqual(await deps.postRepo.readAutosave(key), decision === "confirm" ? null : snapshot);
  }
});

test("only confirming the autosave discard records a durable change", async (t) => {
  const { call, principalId, deps, surfaceExchanges, post, snapshot } = await autosaveHarness();
  const key = { workspaceId: deps.workspaceId, id: post.id };
  assert.deepEqual(await deps.postRepo.writeAutosave({ ...key, snapshot }), { applied: true });
  const toolId = "content_autosave_clear";
  const noteDurableChange = t.mock.fn();
  const click = (decision: "cancel" | "confirm") => call(toolId, principalId, { postId: post.id }, {
    emitSurface: async () => {
      surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId });
    },
  }, { noteDurableChange });
  await click("cancel");
  assert.equal(noteDurableChange.mock.callCount(), 0);
  assert.deepEqual(await deps.postRepo.readAutosave(key), snapshot);
  assert.deepEqual(await click("confirm"), { ok: true });
  assert.equal(noteDurableChange.mock.callCount(), 1);
  assert.equal(await deps.postRepo.readAutosave(key), null);
});

test("chat site-key setup reports only the existing key's status and fingerprint", async (t) => {
  const { resolveRuntimeMode } = await import("#src/contracts/core/runtime-mode");
  const prior = process.env.TOVU_RUNTIME_MODE;
  process.env.TOVU_RUNTIME_MODE = "production";
  t.after(() => {
    if (prior === undefined) delete process.env.TOVU_RUNTIME_MODE;
    else process.env.TOVU_RUNTIME_MODE = prior;
  });
  assert.equal(resolveRuntimeMode(), "production", "the fixture uses the configured volume-key path");
  const { call } = await harness();
  await assert.rejects(() => call("system_ensure_site_key", "nobody"), /not authorized/);
  const answer = await call("system_ensure_site_key");
  assert.deepEqual(answer, { outcome: "already-active", fingerprint: fingerprintSiteKeyHex({ hex: SITE_KEY_HEX }) },
    "the model receives only the status and fingerprint");
  assertNoPartOf(answer, SITE_KEY_HEX, 6);
});

test("chat can preview site-key reset impact without disclosing a signing secret or changing the key", async () => {
  const { call } = await harness();
  await assert.rejects(() => call("system_preview_site_key_reset", "nobody"), /not authorized/);
  const before = await call("system_get_site_key_status");
  const result = await call("system_preview_site_key_reset");
  assert.deepEqual(result, { removes: 0, metadataOnly: 0, lockedSignInPeople: 0, affectedWebhookCount: 0 },
    "the preview reports impact without credential values or webhook addresses");
  assertNoPartOf(result, SITE_KEY_HEX, 6);
  assert.deepEqual(await call("system_get_site_key_status"), before);
});

test("discovering provider models uses only the chosen saved credential and the screen permission", async () => {
  const endpoint = "https://models.example.test/v1";
  const visitorEndpoint = "https://visitor-models.example.test/v1";
  const attempted: string[] = [];
  const { call, deps, principalId, secrets } = await harness(routeDeps => {
    Object.assign(routeDeps, {
      siteAssistantSecretSealer: { open: (...args: Parameters<AesGcmSecretSealer["open"]>) => decrypt(...args) },
      listSavedProviderModels: async ({ baseUrl, apiKey }: { baseUrl: string; apiKey: string }) => {
        attempted.push(baseUrl);
        return { ok: true, models: [{ id: "model-available" }, { id: apiKey }] };
      },
    });
  });
  function decrypt(...args: Parameters<AesGcmSecretSealer["open"]>) {
    return secrets.sealer.open(...args);
  }
  const newValue = () => crypto.randomUUID();
  const scope = { workspaceId: deps.workspaceId, principalId };
  await setExecutionCredential({ repo: deps.adminExecutionCredentialRepo, ...secrets },
    { ...scope, protocol: "openai", model: "saved-admin-model", baseUrl: endpoint, apiKey: newValue() });
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, provider: "openai", model: "saved-site-model", baseUrl: visitorEndpoint, apiKey: newValue() });
  const tool = "assistant_list_saved_provider_models";
  await assert.rejects(() => call(tool, "nobody", { credential: "admin" }), /not authorized for 'admin\.assistant\.manage'/);
  await assert.rejects(() => call(tool, principalId, { credential: "admin", baseUrl: visitorEndpoint }), /baseUrl/);
  await assert.rejects(() => call(tool, principalId), /credential/);
  assert.deepEqual(attempted, []);
  for (const credential of ["admin", "visitor"] as const) {
    assert.deepEqual(await call(tool, principalId, { credential }), { ok: true, models: ["model-available"] });
  }
  assert.deepEqual(attempted, [endpoint, visitorEndpoint]);
});

test("chat can register, rename, retype and deprecate a site setting definition within the route permission", async () => {
  const { call, deps, principalId } = await harness();
  const namespace = "site.news";
  const definition = { namespace, key: "banner", op: "register", schemaJson: { type: "string" }, defaultJson: "Welcome", scopes: ["workspace"] };
  const tool = "settings_write_definition";
  await assert.rejects(() => call(tool, "nobody", definition), /settings\.definitions\.manage/);
  await assert.rejects(() => call(tool, principalId, { ...definition, ownerKind: "core" }), /ownerKind/);
  await assert.rejects(() => call(tool, principalId, { ...definition, namespace: "site.assistant" }), /code-owned/);
  await assert.rejects(() => call(tool, principalId, { ...definition, secret: true }), /secret/);
  assert.deepEqual(await call(tool, principalId, definition), { applied: [{ key: "site.news.banner", op: "register", status: "applied" }] });
  await call(tool, principalId, { namespace, key: "banner", op: "rename", newNamespace: namespace, newKey: "announcement" });
  const address = { namespace, key: "announcement", workspaceId: deps.workspaceId };
  assert.equal((await deps.settingsRepo.findActiveDefinition(address))?.defaultValue, "Welcome");
  const retype = { namespace, key: "announcement", op: "retype", schemaJson: { type: "number" }, defaultJson: 10 };
  await assert.rejects(() => call(tool, principalId, { ...retype, defaultJson: "ten" }), /defaultJson/);
  await call(tool, principalId, retype);
  const active = await deps.settingsRepo.findActiveDefinition(address);
  assert.ok(active, "the run has an active record");
  assert.equal(active.defaultValue, 10);
  await assert.rejects(() => call(tool, principalId, { namespace, key: "unknown", op: "deprecate" }), /was not found/);
  await assert.rejects(() => call(tool, principalId, { namespace, key: "announcement", op: "tombstone" }), /tombstone/);
  await call(tool, principalId, { namespace, key: "announcement", op: "deprecate" });
  const saved = await deps.settingsRepo.findDefinitionBySettingId({ settingId: active.settingId, version: active.version });
  assert.equal(saved?.status, "deprecated");
});

test("creating and rotating a named publish peer use the existing private credential exchange", async () => {
  const { call, deps, principalId, surfaceExchanges } = await harness();
  const create = "publish_content_create_peer";
  const rotate = "publish_content_rotate_peer_key";
  const target = { label: "Preview destination", baseUrl: "https://preview.example.test", remoteWorkspaceId: "preview-workspace" };
  const submitted = crypto.randomUUID();
  const noCard = { emitSurface: async () => assert.fail("the tool must refuse before opening a card") };
  await assert.rejects(() => call(create, "nobody", target, noCard), /publish_content\.apply/);
  await assert.rejects(() => call(create, principalId, { ...target, apiKey: submitted }, noCard), /apiKey/);
  const answer = (token: string | null, beforeAnswer: () => void | Promise<void>) => {
    let seen = false;
    return { emitSurface: async (surface: unknown) => {
      assert.equal(JSON.stringify(surface).includes(submitted), false);
      if (seen) return;
      seen = true;
      await beforeAnswer();
      const params = token === null ? { __dismissed: true } : { token };
      const binding = { exchangeId: "exchange-1", principalId, params };
      assert.equal(surfaceExchanges.deliver(binding, { toolId: create }).ok, false);
      assert.equal(surfaceExchanges.deliver(binding, { toolId: "credential_save" }).ok, true);
    } };
  };
  const empty = async () => { assert.deepEqual(await deps.publishContentPeerRepo.listByWorkspace({ workspaceId: deps.workspaceId }), []); };
  const cancelled = await call(create, principalId, target, answer(null, empty));
  assert.equal(cancelled.status, "cancelled");
  await empty();
  const result = await call(create, principalId, target, answer(submitted, empty));
  assert.deepEqual(Object.keys(result.peer).sort(), ["hasSavedKey", "id", "label"]);
  assert.equal(result.peer.label, target.label);
  const address = { workspaceId: deps.workspaceId, id: result.peer.id };
  const original = await deps.publishContentPeerRepo.findById(address);
  assert.ok(original?.sealed, "the original credential is sealed");
  const next = await call(rotate, principalId, { peerId: address.id }, answer(crypto.randomUUID(), async () => {
    assert.deepEqual(await deps.publishContentPeerRepo.findById(address), original);
  }));
  assert.deepEqual(next.peer, result.peer);
  const updated = await deps.publishContentPeerRepo.findById(address);
  assert.ok(updated?.sealed, "the updated credential is sealed");
  assert.notDeepEqual(updated.sealed, original.sealed);
  assert.equal(updated.baseUrl, original.baseUrl);

  const stale = await call(rotate, principalId, { peerId: address.id }, answer(crypto.randomUUID(), async () => {
    await call("publish_content_rename_peer", principalId, { peerId: address.id, label: "Renamed while open" });
  }));
  assert.equal(stale.status, "failed");
  assert.match(stale.reason, /changed while/);
  assert.deepEqual((await deps.publishContentPeerRepo.findById(address))?.sealed, updated.sealed);
});

test("moving a named publishing peer requires a key entered for the new destination", async () => {
  const { call, principalId, id, repo, selected, surfaceExchanges } = await namedPeerHarness();
  const original = await repo.findById(selected);
  assert.ok(original?.sealed, "the original credential is sealed");
  const tool = "publish_content_rotate_peer_key";
  const input = { peerId: id, baseUrl: "https://review.example.test", remoteWorkspaceId: "preview-workspace" };
  const replacement = crypto.randomUUID();
  const respond = (save: boolean) => {
    let opened = false;
    return { emitSurface: async (surface: unknown) => {
      if (opened) return;
      opened = true;
      const card = JSON.stringify(surface);
      assert.ok(card.includes(input.baseUrl), "the approval card shows the address");
      assert.ok(card.includes(input.remoteWorkspaceId), "the approval card shows the remote workspace");
      assert.equal(card.includes(replacement), false);
      assert.deepEqual(await repo.findById(selected), original);
      const params = save ? { token: replacement } : { __dismissed: true };
      assert.equal(surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params }, { toolId: "credential_save" }).ok, true);
    } };
  };
  const cancelled = await call(tool, principalId, input, respond(false));
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(await repo.findById(selected), original);
  const result = await call(tool, principalId, input, respond(true));
  assert.equal(result.status, "saved");
  assert.deepEqual(Object.keys(result.peer).sort(), ["hasSavedKey", "id", "label"]);
  const saved = await repo.findById(selected);
  assert.equal(saved?.baseUrl, input.baseUrl);
  assert.equal(saved?.remoteWorkspaceId, input.remoteWorkspaceId);
  assert.notDeepEqual(saved?.sealed, original.sealed);
});

const removeDefinitionId = "settings_remove_definition";
const settingName = { namespace: "site.display", key: "banner" };

async function settingRemovalFixture() {
  const h = await harness();
  const { call, deps, principalId, surfaceExchanges } = h;
  await call("settings_write_definition", principalId, {
    op: "register", ...settingName, schemaJson: { type: "boolean" }, defaultJson: false, scopes: ["workspace"],
  });
  const read = () => deps.settingsRepo.findActiveDefinition({ ...settingName, workspaceId: deps.workspaceId });
  const answer = (decision: "confirm" | "cancel") =>
    surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision } }, { toolId: removeDefinitionId });
  return { ...h, read, answer };
}

test("site setting removal discloses the key and saved values, and one click removes it once", async (t) => {
  const { call, principalId, read, answer, deps } = await settingRemovalFixture();
  const noteDurableChange = t.mock.fn();
  const definition = await read();
  assert.ok(definition, "the fixture registered a site-owned definition");
  const removed = await call(removeDefinitionId, principalId, settingName, {
    emitSurface: async surface => {
      const content = JSON.stringify(surface);
      assert.match(content, /site.display.banner/);
      assert.match(content, /Saved values for this setting stop applying/);
      assert.equal((await read())?.status, "active");
      assert.deepEqual(answer("confirm"), { ok: true });
      assert.deepEqual(answer("confirm"), { ok: false, reason: "unknown-or-closed" });
    },
  }, { noteDurableChange });
  assert.deepEqual(removed, { removed: true });
  assert.equal((await read())?.status, "tombstone");
  const revisions = await deps.settingsRepo.listRevisions({ settingId: definition.settingId });
  assert.equal(revisions.filter(revision => revision.op === "tombstone").length, 1);
  assert.equal(noteDurableChange.mock.callCount(), 1);
});

test("setting removal refuses unauthorized, built-in and headless calls", async () => {
  const { call, read, principalId, deps } = await settingRemovalFixture();
  await assert.rejects(call(removeDefinitionId, "nobody", settingName), /settings.definitions.manage/);
  const builtin = (await deps.settingsRepo.listActiveDefinitions({ workspaceId: null })).find(row => row.ownerKind === "core");
  assert.ok(builtin, "the real site seeds a built-in definition");
  const { namespace, key } = builtin;
  await assert.rejects(call(removeDefinitionId, principalId, { namespace, key }), /owned by this site/);
  const sameBuiltin = await deps.settingsRepo.findDefinitionBySettingId({ settingId: builtin.settingId });
  assert.equal(sameBuiltin?.status, builtin.status, "the built-in definition is unchanged");
  await assert.rejects(call(removeDefinitionId, principalId, settingName), /cannot approve/);
  assert.equal((await read())?.status, "active");
});

for (const reason of ["declined", "expired", "abandoned"] as const) {
  test(`setting removal leaves the definition active when the card is ${reason}`, async t => {
    const { call, principalId, read, answer } = await settingRemovalFixture();
    const controller = new AbortController();
    const noteDurableChange = t.mock.fn();
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const result = await call(removeDefinitionId, principalId, settingName, {
      emitSurface: async () => {
        if (reason === "declined") answer("cancel");
        if (reason === "abandoned") controller.abort();
        if (reason === "expired") t.mock.timers.tick(1001);
      },
    }, { signal: controller.signal, noteDurableChange });
    assert.equal(result.removed, false);
    assert.equal(result.reason, reason);
    assert.equal((await read())?.status, "active");
    assert.equal(noteDurableChange.mock.callCount(), 0);
  });
}

test("setting removal refuses when the approved definition changed", async () => {
  const { call, principalId, read, answer, deps } = await settingRemovalFixture();
  const original = await read();
  assert.ok(original, "the original definition exists before opening the card");
  await assert.rejects(call(removeDefinitionId, principalId, settingName, {
    emitSurface: async () => {
      await call("settings_write_definition", principalId, { op: "deprecate", ...settingName });
      assert.deepEqual(answer("confirm"), { ok: true });
    },
  }), /definition changed/);
  assert.equal((await deps.settingsRepo.findDefinitionBySettingId({ settingId: original.settingId }))?.status, "deprecated");
});

test("changing a provider from chat says which saved key is no longer used", async () => {
  const { deps, principalId, call, secrets } = await harness();
  await setExecutionCredential({ repo: deps.adminExecutionCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, principalId, apiKey: OWNER_KEY, protocol: "anthropic", providerId: "anthropic" });
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, apiKey: VISITOR_KEY, provider: "anthropic" });
  const visitor = await call("assistant_set_visitor_provider_settings", principalId, { provider: "openai" });
  const own = await call("assistant_set_execution_provider_settings", principalId, { protocol: "openai" });
  for (const answer of [visitor, own]) {
    assert.equal(answer.isSet, false);
    assert.match(answer.note, /saved key is for Anthropic\. It is kept/);
  }
  assertNoPartOf([visitor, own], VISITOR_KEY);
  assertNoPartOf([visitor, own], OWNER_KEY);
});

test("the remove-key card names the provider whose key goes", async () => {
  const { deps, principalId, call, secrets, surfaceExchanges } = await harness();
  await setExecutionCredential({ repo: deps.adminExecutionCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, principalId, apiKey: OWNER_KEY, protocol: "openai", providerId: "openai", baseUrl: "https://api.openai.com/v1" });
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, ...secrets },
    { workspaceId: deps.workspaceId, apiKey: VISITOR_KEY, provider: "anthropic" });
  for (const [toolId, provider] of [["assistant_clear_execution_credential", "OpenAI"], ["assistant_clear_visitor_credential", "Anthropic"]] as const) {
    let card = "";
    await call(toolId, principalId, {}, { emitSurface: async (surface: unknown) => {
      card = JSON.stringify(surface);
      surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision: "cancel" } }, { toolId });
    } });
    assert.ok(card.includes("Provider") && card.includes(provider), `${toolId} names ${provider}: ${card}`);
  }
});
