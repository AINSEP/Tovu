/**
 * @file Pins the host-owned refusal sink `composeAgentPluginConnections` binds for the admin-surface
 * handler host: Jini's `createAgentPluginAdminSurfaceHandlers` takes a REQUIRED `log` and adds no
 * prefix, so the `[admin-surfaces]` line prefix and the `console.warn` destination are Tovu's
 * composition choice. This replaces the pre-move Tovu unit case "without a log option, refusals go
 * to console.warn with the admin-surfaces prefix".
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { HttpClientPort } from "@jini-ai/core/primitives";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "@jini-ai/platform/secrets/testing";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { InMemoryCustomCredentialSetRepo } from "#src/features/custom-credentials/index";
import type { LoadPluginContributions } from "#src/features/agent-plugins/lifecycle";

import { composeAgentPluginConnections } from "../agent-plugin-connections.js";
import { onExternalMcpRosterChanged, resetExternalMcpRosterChangeListenersForTests } from "#src/assistant/external-mcp-roster-change";

/** Use the production state store with in-memory secret custody; no provider I/O is expected. */
function memoryComposition({ loadContributions = refusingLoad }: { loadContributions?: LoadPluginContributions }, _options = {}) {
  const keyring = new InMemoryKeyring({ hkdfSalt: "composition-state" });
  return composeAgentPluginConnections({
    workspaceId: "ws-log", loadContributions, vaultRepo: new InMemoryVaultRepo({}), keyring,
    sealer: new AesGcmSecretSealer({ keyring }), customCredentialRepo: new InMemoryCustomCredentialSetRepo(),
    clock: { nowMs: () => 0, nowIso: () => new Date(0).toISOString() },
    http: { send: async () => assert.fail("no provider I/O expected") }, env: {}, derivedPublicOrigin: undefined,
  });
}

const refusingLoad = (async () => ({ items: [], refusals: ["refused line"] })) as unknown as LoadPluginContributions;
const unusedHttp = { request: async () => { throw new Error("no network in this test"); } } as unknown as HttpClientPort;

test("composed admin-surface handler refusals go to console.warn with the admin-surfaces prefix", async (t) => {
  const keyring = new InMemoryKeyring({ hkdfSalt: "admin-surface-log-sink" });
  const composition = composeAgentPluginConnections({
    workspaceId: "ws-log", loadContributions: refusingLoad, vaultRepo: new InMemoryVaultRepo({}), keyring,
    sealer: new AesGcmSecretSealer({ keyring }), customCredentialRepo: new InMemoryCustomCredentialSetRepo(),
    clock: { nowMs: () => 0, nowIso: () => new Date(0).toISOString() }, http: unusedHttp, env: {}, derivedPublicOrigin: undefined,
  });
  const warn = t.mock.method(console, "warn", () => {});
  assert.deepEqual(await composition.adminSurfaceHost.refresh(), ["refused line"]);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["[admin-surfaces] refused line"]]);
});

test("update snapshots expose only the addressed plugin's setting keys and revisions", async () => {
  const composition = memoryComposition({});
  const scope = { workspaceId: "ws-log", pluginId: "notes" };
  const state = composition.apiConnections.host.pluginState.forPlugin(scope);
  await state.set({ key: "selection", value: "private-value" });
  await state.set({ key: "selection", value: "new-private-value" });
  await composition.apiConnections.host.pluginState.forPlugin({ ...scope, pluginId: "notes-extra" }).set({ key: "other", value: 17 });
  assert.deepEqual(await composition.snapshotAgentPluginSettings(scope, {}), { keys: [{ key: "selection", revision: 2 }] });
  assert.deepEqual(await composition.snapshotAgentPluginSettings({ ...scope, pluginId: "empty" }, {}), { keys: [] });
  assert.equal(await state.get({ key: "selection" }), "new-private-value");
});

test("the composed roster notification reaches registered runtimes", async t => {
  resetExternalMcpRosterChangeListenersForTests();
  t.after(resetExternalMcpRosterChangeListenersForTests);
  const calls: string[] = [];
  onExternalMcpRosterChanged({ key: "composition-gap-fill", listener: async () => { calls.push("reloaded"); } });
  await memoryComposition({}).notifyExternalMcpRosterChanged();
  assert.deepEqual(calls, ["reloaded"]);
});
