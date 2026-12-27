import assert from "node:assert/strict";
import { test } from "node:test";

import { InMemorySettingsRepo, type SettingDefinitionRecord, type SettingValueRecord } from "@jini-ai/core/settings";
import { AGENT_BEHAVIOR_NAMESPACE } from "@tovu/contracts/agent-behavior";
import { connectionStringToSave } from "../move-site-storage.js";

/** @file `tovu storage move` follows the site's own "new database connections" switch (on by default). */

const AT = "2026-10-01T00:00:00.000Z";
const definition: SettingDefinitionRecord = {
  settingId: "setting-1", version: 1, workspaceId: null, namespace: AGENT_BEHAVIOR_NAMESPACE, key: "secureNewDatabaseConnections",
  ownerKind: "core", ownerId: null, schema: { type: "boolean" }, defaultValue: true, scopes: 6, secret: false,
  status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null, createdAt: AT, updatedAt: AT,
};
const stored = (value: boolean): SettingValueRecord => ({
  settingId: "setting-1", scope: "workspace", workspaceId: "ws-1", principalId: null, valueJson: value, state: "set",
  defVersion: 1, seq: 1, updatedBy: "owner", updatedAt: AT, originPluginId: null,
});
const prefer = async ({ connectionString }: { connectionString: string }) => `${connectionString}?preferred`;

for (const [name, settingsRepo, expected] of [
  ["never registered", new InMemorySettingsRepo(), "u?preferred"],
  ["left at its default", new InMemorySettingsRepo({ definitions: [definition] }), "u?preferred"],
  ["switched off", new InMemorySettingsRepo({ definitions: [definition], workspaceValues: [stored(false)] }), "u"],
] as const) {
  test(`switch ${name}`, async () => {
    assert.equal(await connectionStringToSave({ settingsRepo, workspaceId: "ws-1", connectionString: "u" }, { prefer }), expected);
  });
}
