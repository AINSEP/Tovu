import assert from "node:assert/strict";
import { test } from "node:test";
import * as nativePermissions from "@jini-ai/agent-runtime/native-permissions";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";

// Regression: the per-agent personal-MCP switch reused the page's master `enabled`, so the
// generic patch treated one agent's click as a master save and every agent's inherited value
// was rewritten. An agent-scoped save must carry only the agent's own change.
test("an agent-scoped save never forwards the site master", async (t) => {
  const patches: Parameters<typeof nativePermissions.patchNativePermissionLayer>[0][] = [];
  t.mock.module("@jini-ai/agent-runtime/native-permissions", {
    namedExports: { ...nativePermissions, patchNativePermissionLayer: (input: Parameters<typeof nativePermissions.patchNativePermissionLayer>[0]) => {
      patches.push(input);
      return {};
    } },
  });
  const { patchCliPermissionLayer } = await import("../cli-permission-layer.js");
  const defaults = assistantCliPermissions({ enabled: false });
  patchCliPermissionLayer({ raw: {}, defaults, agentId: "claude", capabilities: { userMcp: true }, enabled: false });
  patchCliPermissionLayer({ raw: {}, defaults, enabled: false });
  assert.deepEqual(patches, [
    { raw: {}, defaults, agentId: "claude", capabilities: { userMcp: true }, masterSaveFields: { userMcpDefaultOn: true } },
    { raw: {}, defaults, enabled: false, masterSaveFields: { userMcpDefaultOn: true } },
  ]);
});
