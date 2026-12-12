import assert from "node:assert/strict";
import test from "node:test";

test("web_fetch_page uses the example supplied by Platform", async t => {
  const { webFetchPageToolDefinition } = await import("@jini-ai/platform/web");
  const inputExample = { url: "https://example.com/help" };
  t.mock.module("@jini-ai/platform/web", {
    namedExports: {
      webFetchPageToolDefinition: (...args: Parameters<typeof webFetchPageToolDefinition>) => ({
        ...webFetchPageToolDefinition(...args),
        inputExample,
      }),
    },
  });

  const { webAgentToolCatalog } = await import("../agent-tools.js");
  const entry = webAgentToolCatalog.find(tool => tool.name === "web_fetch_page");
  assert.deepEqual(entry?.inputExample, inputExample, "web_fetch_page");
});
