import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { ToolInputError } from "@jini-ai/core";

test("an engine with a guide factory but no topic parser is refused with the rebuild instruction", async t => {
  const stub = mock.module("@jini-ai/agentic/core", { namedExports: {
    createSiteGuide: () => assert.fail("an incomplete engine must never be constructed"),
  } });
  t.after(() => stub.restore());
  const { resolveSiteGuideEngine } = await import("../site-guide.js");
  assert.throws(() => resolveSiteGuideEngine({}), (error: unknown) => error instanceof ToolInputError
    && error.message === "site_guide is unavailable: build @jini-ai/agentic, then reload the assistant to enable the site guide.");
});
