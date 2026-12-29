import assert from "node:assert/strict";
import test from "node:test";
import { PluginHookFailedError } from "@jini-ai/plugins/host";

import type { PluginBeforeSavePreview } from "../host-binding.js";
import { buildPluginPreviewRegistrations } from "../preview-tool.js";

function caller(previewPluginBeforeSave: PluginBeforeSavePreview) {
  const registration = buildPluginPreviewRegistrations({
    workspaceId: "ws-preview", authorize: async () => ({ allowed: true, reason: "matched" }), previewPluginBeforeSave,
    discoverPlugins: async () => [], pluginActivationRepo: { getActivation: async () => null },
  }).find(tool => tool.descriptor.id === "plugins_preview_before_save");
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

test("preview status reads the editor's activation state without running a hook", async () => {
  const asked: unknown[] = [];
  let enabled = true;
  let allowed = true;
  let discovered = 0;
  const deps = {
    workspaceId: "ws-preview",
    authorize: async (request: unknown) => {
      asked.push(request);
      return { allowed, reason: "fixture" };
    },
    previewPluginBeforeSave: async () => assert.fail("status must never run the plugin"),
    discoverPlugins: async () => {
      discovered++;
      return [{ id: "reading-time", source: "site" as const }];
    },
    pluginActivationRepo: { getActivation: async () => ({
      enabled, pluginId: "reading-time", workspaceId: "ws-preview", version: "1.0.0", updatedAt: "2026-01-01",
    }) },
  };
  const tool = buildPluginPreviewRegistrations(deps).find(registration => registration.descriptor.id === "plugins_get_preview_status");
  assert.ok(tool, "the assistant can read whether a draft preview is available");
  const call = (pluginId: string) => tool.handler({
    executionId: "status", principal: { id: "editor" }, run: { id: "run" }, input: { pluginId }, signal: new AbortController().signal,
  });
  assert.deepEqual(await call("reading-time"), { pluginId: "reading-time", enabled: true });
  enabled = false;
  assert.deepEqual(await call("reading-time"), { pluginId: "reading-time", enabled: false });
  await assert.rejects(async () => call("missing"), /plugin was not found/i);
  allowed = false;
  await assert.rejects(async () => call("reading-time"));
  assert.equal(discovered, 3);
  assert.deepEqual(asked, Array.from({ length: 4 }, () => ({
    workspaceId: "ws-preview", principalId: "editor", permission: "content.write",
  })));
});
