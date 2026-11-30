import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { InMemorySettingsRepo, getEffective } from "@jini-ai/core/settings";
import { createPluginContributionLoader } from "@jini-ai/agent-plugins/lifecycle";
import { createTovuAgentPluginLifecycle } from "#src/features/agent-plugins/lifecycle";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { executeRegisteredTool } from "#src/assistant/__tests__/fixtures/execute-registered-tool";
import { realToolCatalog } from "#src/assistant/__tests__/real-tool-catalog.fixture";
import { buildSiteGuideRegistrations } from "../site-guide-tools.js";
import type { TovuSiteGuideDeps } from "../site-guide.js";

const guideUrl = new URL("../../../../../../../content/agent-plugins/how-tovu-works/tovu-site-guide.json", import.meta.url);
const DRAFT_RECIPE = "Build a page from a design";
const PUBLISH_RECIPE = "Publish only the reviewed page";
const PAGE_TOOLS = ["content_post_create", "pages_read_html", "pages_write_html", "pages_write_region", "content_post_preview", "content_post_update"];
interface TopicView { pointers: { tool?: string }[]; workflows: { title: string; steps: string[] }[] }

/** Read the shipped contribution through the same data loader and registered guide as production. */
function pageGuide({ grants }: { grants: Set<string> }, _optional = {}) {
  const agentPluginLayout = resolveAgentPluginLayout({ siteDir: "/tmp/page-recipe-unused" }, { env: {} });
  const loader = createPluginContributionLoader({
    findPackages: async () => [{ trusted: { pluginId: "how-tovu-works", packageRoot: "/not-imported" } }],
    readFile: async () => readFile(guideUrl, "utf8"),
    importModule: async () => assert.fail("Guide contributions must stay data-only"),
  });
  const deps: TovuSiteGuideDeps = {
    workspaceId: "page-recipe", authorize: async ({ permission }) => ({ allowed: grants.has(permission), reason: "test grant" }),
    clock: { nowIso: () => "2026-11-29T00:00:00Z" }, postRepo: { list: async () => [] }, themes: [],
    presentationRepo: { findByWorkspaceId: async () => null }, settingsRepo: new InMemorySettingsRepo(), getEffective,
    contentTypeRepo: { listByWorkspace: async () => [] }, pluginActivationRepo: { listAll: async () => [] },
    discoverPlugins: async () => [], agentPluginLayout,
    agentPluginLifecycle: { ...createTovuAgentPluginLifecycle({ layout: agentPluginLayout }), loadPluginContributions: loader.loadPluginContributions },
  };
  const registration = buildSiteGuideRegistrations({ deps })[0]!;
  return async () => {
    const result = await executeRegisteredTool({ registration, input: { operation: "explain", topic: "how-tovu-works-content" } });
    assert.equal(result.status, "completed");
    const topic = (result.output as { topics: TopicView[] }).topics[0];
    assert.ok(topic);
    return topic;
  };
}

test("the Content guide offers a versioned page HTML recipe pointing to callable production tools", async () => {
  const explain = pageGuide({ grants: new Set(["admin.assistant.use", "content.read", "content.write", "pages.edit_html"]) });
  const topic = await explain();
  const { registry, catalog } = await realToolCatalog({});
  try {
    for (const id of PAGE_TOOLS) {
      assert.ok(topic.pointers.some(pointer => pointer.tool === id), `Content guide must point to ${id}`);
      assert.ok(registry.has({ toolId: id }), `${id} must be callable, not just described`);
      assert.ok(catalog.describe({ id })?.inputSchema, `${id} must publish its real inputs`);
    }
    const recipe = topic.workflows.find(workflow => workflow.title === DRAFT_RECIPE);
    assert.ok(recipe, "design guidance must give a complete draft recipe");
    const steps = recipe.steps.join("\n");
    assert.match(steps, /content_post_create.*kind.*page.*draft/);
    assert.match(steps, /pages_read_html.*version.*theme/);
    assert.match(steps, /pages_write_html.*expectedVersion/);
    assert.match(steps, /written === true/);
    assert.match(steps, /content_post_preview.*entry ID/);
    assert.match(steps, /VERSION_CONFLICT.*overlap.*ask/);
    assert.match(steps, /rich.text.*routine edits/i);
    assert.match(steps, /batch.*ok: true.*written === true/);
  } finally { catalog.dispose(); }
});

test("page recipe pointers and workflows follow the current caller's separate content and HTML grants", async () => {
  const grants = new Set(["admin.assistant.use", "content.read", "content.write", "pages.edit_html"]);
  const explain = pageGuide({ grants });
  assert.ok((await explain()).workflows.some(workflow => workflow.title === DRAFT_RECIPE));
  for (const permission of ["pages.edit_html", "content.write"]) {
    grants.delete(permission);
    const topic = await explain();
    assert.ok(!topic.workflows.some(workflow => workflow.title === DRAFT_RECIPE));
    assert.ok(topic.pointers.some(pointer => pointer.tool === "pages_read_html"));
    assert.ok(topic.pointers.some(pointer => pointer.tool === "content_post_preview"));
    const hidden = permission === "pages.edit_html" ? ["pages_write_html", "pages_write_region"] : ["content_post_create", "content_post_update"];
    for (const tool of hidden) assert.ok(!topic.pointers.some(pointer => pointer.tool === tool));
    grants.add(permission);
  }
});

test("local page publication is a separate versioned recipe and never broadens to all pending content", async () => {
  const grants = new Set(["admin.assistant.use", "content.read", "content.write", "pages.edit_html"]);
  const explain = pageGuide({ grants });
  const topic = await explain();
  const draft = topic.workflows.find(workflow => workflow.title === DRAFT_RECIPE);
  const publish = topic.workflows.find(workflow => workflow.title === PUBLISH_RECIPE);
  assert.ok(draft);
  assert.ok(publish);
  assert.match(draft.steps.join("\n"), /Keep the page draft/);
  const steps = publish.steps.join("\n");
  assert.match(steps, /content_post_update.*kind.*page.*expectedVersion.*published/);
  assert.match(steps, /only.*reviewed page/i);
  assert.match(steps, /live.*separate/i);
  assert.doesNotMatch(steps, /publish_content_publish/);
  grants.delete("content.write");
  assert.ok(!(await explain()).workflows.some(workflow => workflow.title === PUBLISH_RECIPE));
});
