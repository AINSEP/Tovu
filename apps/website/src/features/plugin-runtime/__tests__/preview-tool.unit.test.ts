import assert from "node:assert/strict";
import test from "node:test";
import { PluginHookFailedError } from "@jini-ai/plugins/host";

import type { PluginBeforeSavePreview } from "../host-binding.js";
import { buildPluginPreviewRegistrations } from "../preview-tool.js";

function caller(previewPluginBeforeSave: PluginBeforeSavePreview) {
  const [registration] = buildPluginPreviewRegistrations({
    workspaceId: "ws-preview", authorize: async () => ({ allowed: true, reason: "matched" }), previewPluginBeforeSave,
  });
  return () => registration!.handler({
    executionId: "e1", principal: { id: "owner" }, run: { id: "r1" },
    input: { pluginId: "reading-time", title: "Draft", bodyJson: { type: "doc" } }, signal: new AbortController().signal,
  }, {});
}

test("returns what the plugin would add to the draft", async () => {
  const seen: string[] = [];
  const call = caller(async (pluginId, entry) => {
    seen.push(`${pluginId}:${entry.title}:${entry.status}`);
    return { minutes: 2 };
  });
  assert.deepEqual(await call(), { pluginId: "reading-time", fields: { minutes: 2 } });
  assert.deepEqual(seen, ["reading-time:Draft:draft"]);
});

test("says so when the plugin is not enabled", async () => {
  await assert.rejects(caller(async () => null)(), /not enabled/);
});


test("projects a failed plugin preview through the shared refusal without exposing the cause", async () => {
  const call = caller(async () => {
    throw new PluginHookFailedError("reading-time", "private failure details");
  });
  await assert.rejects(call(), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /PLUGIN_HOOK_FAILED:.*reading-time.*not saved/);
    assert.doesNotMatch(error.message, /private failure details/);
    return true;
  });
});
