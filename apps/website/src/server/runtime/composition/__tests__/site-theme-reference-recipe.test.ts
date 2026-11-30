import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import { realToolCatalog } from "#src/assistant/__tests__/real-tool-catalog.fixture";

const recipeUrl = new URL("../../../../../../../content/agent-plugins/tovu-theme/skills/tovu-theme/references/page-reference-recipe.md", import.meta.url);
interface Example { toolId: string; input: Record<string, unknown> }

/** Executable examples are checked against the shipped schemas, rather than a second tool list. */
async function recipeExamples(_required = {}, _optional = {}): Promise<Example[]> {
  const text = await readFile(recipeUrl, "utf8");
  return [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!) as Example);
}

test("every named-page recipe example names a callable production tool and is admitted by its input contract", async () => {
  const examples = await recipeExamples({});
  assert.deepEqual(examples.map(example => example.toolId), ["content_read.content_post", "content_post_create", "pages_read_html",
    "pages_write_html", "content_post_preview", "content_post_update", "web_screenshot_page"]);
  const { registry, catalog } = await realToolCatalog({});
  try {
    const validationRegistry = createToolRegistry({});
    for (const { toolId } of examples) {
      assert.ok(registry.has({ toolId }), `${toolId} must be callable, not a retired alias`);
      const descriptor = registry.list({}).find(tool => tool.id === toolId)!;
      // Only input admission is under test; fake effects prevent example validation from creating
      // or publishing real content while retaining the production descriptor and schema-guided gate.
      validationRegistry.register({ descriptor, policy: { authorize: () => "allow" }, handler: async ctx => ctx.input });
    }
    const executor = createToolExecutor({ registry: validationRegistry });
    for (const { toolId, input } of examples) {
      const result = await executor.execute({ toolId, input, principal: { id: "recipe-schema" }, run: { id: "recipe-schema" } });
      assert.equal(result.status, "completed", `${toolId}: ${result.error}`);
      assert.deepEqual(result.output, input);
    }
    for (const extra of [{ themeId: "inactive-copy" }, { viewport: "mobile" }]) {
      const result = await executor.execute({ toolId: "content_post_preview", input: { id: "page-id", ...extra },
        principal: { id: "recipe-schema" }, run: { id: "recipe-schema" } });
      assert.equal(result.status, "failed", "draft preview must not acquire route screenshot arguments");
    }
    const mobile = await executor.execute({ toolId: "web_screenshot_page", input: { sitePath: "/reference-page", viewport: "mobile", fullPage: true },
      principal: { id: "recipe-schema" }, run: { id: "recipe-schema" } });
    assert.equal(mobile.status, "completed", mobile.error);
  } finally { catalog.dispose(); }
});
