import assert from "node:assert/strict";
import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { antigravityAgentDef } from "@jini-ai/agent-runtime";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { PLAYBOOK_MAX_BYTES, PLAYBOOK_POINTER, readPlaybook } from "#src/assistant/playbook";
import { buildPageContextPromptBlock } from "#src/assistant/run-page-context";
import { createTovuAgentPluginLifecycle, resolveAgentPluginRefs } from "#src/features/agent-plugins/lifecycle";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";
import { bundledAgentPluginsDir } from "#src/platform/site-dir/product-root";
import { buildAssistantFilesystemNotices } from "../assistant-filesystem-notices.js";
import { buildAssistantRuntimeGuidance } from "../assistant-runtime-guidance.js";
import { buildAssistantSubagentsOverlay, buildBaseSystemOverlay } from "../assistant-system-overlay.js";
import { assemblePromptWithPluginPrefix } from "../plugin-prompt-assembly.js";

/** Jini's cap on automatic plugin guidance (not exported by @jini-ai/agent-plugins). */
const AUTOMATIC_GUIDANCE_BYTES = 8 * 1024;

/** The bundled how-tovu-works package, seeded and read back through the real resolver. */
async function resolvedPlaybook(t: test.TestContext): Promise<string> {
  const siteDir = await mkdtemp(path.join(tmpdir(), "agy-argv-"));
  t.after(() => forceRemove(siteDir));
  const sourceRoot = path.join(siteDir, "bundled");
  await cp(path.join(bundledAgentPluginsDir({}, { env: {} }), "how-tovu-works"), path.join(sourceRoot, "how-tovu-works"), { recursive: true });
  const layout = resolveAgentPluginLayout({ siteDir }, { env: {} });
  await createTovuAgentPluginLifecycle({ layout }).seedBundledAgentPlugins({ layout, workspaceId: "workspace-local", sourceRoot });
  return readPlaybook({ workspaceLayout: layout.forWorkspace({ workspaceId: "workspace-local" }), resolve: resolveAgentPluginRefs });
}

// agy takes the whole turn as `-p`'s argv value, overlay included (it has no system-prompt
// channel), and Windows caps a command line near 32 KB. Moving rules into the always-injected
// playbook grew that one argument, so the worst realistic turn is measured, not assumed.
test("agy's argv fits in 30,000 bytes with the playbook, 8 KB of automatic guidance and a long message", async (t) => {
  const playbook = await resolvedPlaybook(t);
  assert.notEqual(playbook, PLAYBOOK_POINTER);
  assert.ok(Buffer.byteLength(playbook) <= PLAYBOOK_MAX_BYTES);
  const capabilities = assistantCliPermissions({ enabled: true, capabilities: { subagents: true } }).capabilities;
  // The largest base overlay any agy run can get, so a later flip of either flag stays covered.
  const variants = [true, false].flatMap(bashProhibitionEnabled => [true, false].map(nativeToolAccess =>
    buildBaseSystemOverlay({ bashProhibitionEnabled }, { nativeToolAccess, messageRelayEnabled: true })));
  const overlay = variants.sort((a, b) => Buffer.byteLength(b) - Buffer.byteLength(a))[0]! +
    buildAssistantSubagentsOverlay({ capabilities }, {}) +
    buildAssistantRuntimeGuidance({ input: { playbook, preferSubagents: true, claudeInChrome: false, browserBusy: true,
      replyLength: "detailed", pickedFolder: "C:\\Users\\someone\\Documents\\Client projects\\2026\\brand-assets" } }, {}) +
    buildAssistantFilesystemNotices({ agentId: antigravityAgentDef.id, capabilities }, { platform: "win32" });
  const pageContext = buildPageContextPromptBlock({ context: { path: `/pages/${"p".repeat(36)}`, section: "pages", view: "page-editor",
    entry: { kind: "page", id: "p".repeat(36), title: "T".repeat(300), slug: "s".repeat(300), status: "draft" }, drawingSurface: "canvas" } });
  const message = "Please rewrite the pricing page so each plan has a short summary and a comparison table. ".repeat(30);
  let prompt = assemblePromptWithPluginPrefix({ basePrompt: message, pluginPromptPrefix: pageContext });
  prompt = assemblePromptWithPluginPrefix({ basePrompt: prompt, pluginPromptPrefix: "g".repeat(AUTOMATIC_GUIDANCE_BYTES) });
  // Jini's prompt-delimited overlay delivery (launch-arguments.ts), the only channel agy has.
  const delivered = `<system-instructions>\n${overlay}\n</system-instructions>\n\n${prompt}`;
  const argv = antigravityAgentDef.buildArgs({ prompt: delivered, imagePaths: [] }, { options: { model: "gemini-3.5-pro" } });
  const bytes = argv.reduce((sum, arg) => sum + Buffer.byteLength(arg) + 1, 0);
  assert.equal(antigravityAgentDef.maxPromptArgBytes, 30_000);
  assert.ok(bytes <= 30_000, `agy argv is ${bytes} bytes (overlay ${Buffer.byteLength(overlay)}, playbook ${Buffer.byteLength(playbook)})`);
});
