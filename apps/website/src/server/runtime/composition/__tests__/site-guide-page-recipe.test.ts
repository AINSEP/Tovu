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
function pageGuide({ grants }: { grants: Set<string> }, { topic: topicId = "how-tovu-works-content" } = {}) {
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
    const result = await executeRegisteredTool({ registration, input: { operation: "explain", topic: topicId } });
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

test("widget and theme workflows name a callable screenshot tool and report its actual viewport sizes", async () => {
  const grants = new Set(["admin.assistant.use", "content.read", "widgets.read", "widgets.create", "widgets.place", "admin.forms.manage", "theme.set", "theme.edit"]);
  const { registry, catalog } = await realToolCatalog({});
  try {
    assert.ok(registry.has({ toolId: "web_screenshot_page" }));
    const schema = catalog.describe({ id: "web_screenshot_page" })!.inputSchema as { properties: { viewport: { enum: string[] } } };
    assert.ok(schema.properties.viewport.enum.includes("desktop"));
    assert.ok(schema.properties.viewport.enum.includes("mobile"));
    for (const topicId of ["how-tovu-works-widgets", "how-tovu-works-themes"]) {
      const topic = await pageGuide({ grants }, { topic: topicId })();
      assert.ok(topic.pointers.some(pointer => pointer.tool === "web_screenshot_page"), `${topicId} needs its preview tool pointer`);
      const steps = topic.workflows.flatMap(workflow => workflow.steps).join("\n");
      assert.match(steps, /web_screenshot_page.*sitePath/);
      assert.match(steps, /viewport: 'desktop'.*viewport: 'mobile'/);
      assert.match(steps, /viewportSize.*width.*height/);
      assert.doesNotMatch(steps, /375px/);
      assert.match(steps, /unverified/);
      if (topicId.endsWith("themes")) assert.match(steps, /themeId.*inactive.*activation/);
      else assert.match(steps, /published.*draft/);
    }
  } finally { catalog.dispose(); }
});

test("widget draft-preview guidance requires content read while the placement recipe remains available", async () => {
  const grants = new Set(["admin.assistant.use", "content.read", "widgets.read", "widgets.create", "widgets.place", "admin.forms.manage"]);
  const explain = pageGuide({ grants }, { topic: "how-tovu-works-widgets" });
  const granted = await explain();
  assert.ok(granted.pointers.some(pointer => pointer.tool === "content_post_preview"));
  assert.ok(granted.workflows.some(workflow => workflow.title === "Preview widgets on a draft page"));
  grants.delete("content.read");
  const restricted = await explain();
  assert.ok(!restricted.pointers.some(pointer => pointer.tool === "content_post_preview"));
  assert.ok(!restricted.workflows.some(workflow => workflow.title === "Preview widgets on a draft page"));
  assert.ok(restricted.pointers.some(pointer => pointer.tool === "web_screenshot_page"));
  assert.ok(restricted.workflows.some(workflow => workflow.title === "Place a reusable inquiry widget"));
  assert.doesNotMatch(restricted.workflows.flatMap(workflow => workflow.steps).join("\n"), /content_post_preview/);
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
