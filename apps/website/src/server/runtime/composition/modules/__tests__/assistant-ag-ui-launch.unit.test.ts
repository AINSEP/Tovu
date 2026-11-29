import assert from "node:assert/strict";
import test from "node:test";

import { readAgUiLaunchFields } from "@jini-ai/chat/server/ag-ui/run-input";
import { readRunPageContext } from "#src/assistant/run-page-context";

const readLaunch = (durable: unknown) => readAgUiLaunchFields({ durable, readPageContext: readRunPageContext });

test("launch accepts bounded references and settings but not caller-asserted run authority", () => {
  const refs = Array.from({ length: 32 }, (_, index) => `attachment-${index}`);
  const longestRef = "p".repeat(512);
  const longestSetting = "m".repeat(200);
  const pageContext = { path: "/pages/entry-7", section: "pages" };
  const folders = ["/fixture/picked"];
  const agentPluginState = { selected: "plugin-a" };

  assert.deepEqual(readLaunch({ launch: {
    attachmentIds: [null, "", "x".repeat(513), ...refs, "over-budget"],
    pluginRefIds: [longestRef, 5, "plugin-b"],
    model: longestSetting, reasoning: "high", pageContext, folders, agentPluginState,
    principalId: "another-owner", recoveryMode: "resume", sessionId: "another-session",
  } }), {
    attachmentIds: refs, pluginRefIds: [longestRef, "plugin-b"], model: longestSetting, reasoning: "high",
    pageContext, folders, agentPluginState,
  });
});

test("launch treats malformed envelopes as absent and drops invalid individual fields", () => {
  for (const durable of [undefined, null, false, "launch", {}, { launch: null }, { launch: "invalid" }]) {
    assert.deepEqual(readLaunch(durable), {});
  }
  assert.deepEqual(readLaunch({ launch: {
    attachmentIds: "not-an-array", pluginRefIds: ["", 8], model: "", reasoning: "r".repeat(201),
    pageContext: { section: "missing-path" },
  } }), { pageContext: undefined, folders: undefined, agentPluginState: undefined });
});

test("AG-UI launch admits Tovu page context but no client authority", () => {
  const pageContext = { path: "/pages/entry-7", section: "pages", drawingSurface: "canvas" };
  const authority = { principalId: "forged", recoveryMode: "resume", sessionId: "forged", prompt: "forged", userPrompt: "forged" };
  assert.deepEqual(readLaunch({ launch: { ...authority, pageContext: { ...pageContext, principalId: "forged" } } }), {
    pageContext, folders: undefined, agentPluginState: undefined,
  });
  assert.deepEqual(readLaunch({ launch: { ...authority, pageContext: { path: ["/pages/entry-7"], section: "pages" } } }), {
    pageContext: undefined, folders: undefined, agentPluginState: undefined,
  });
});
