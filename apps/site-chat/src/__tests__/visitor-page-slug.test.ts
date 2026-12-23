/** @file The widget says which page a question was asked from, and says nothing when the path names none. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildVisitorRunInput } from "../site-assistant-transport";
import { currentPageSlug } from "../visitor-site-path";

const input = { history: [{ id: "u1", role: "user", content: "What is this page about?" }] } as unknown as
  Parameters<typeof buildVisitorRunInput>[0]["input"];

describe("visitor page slug", () => {
  it("reads a slug only from a single-segment or home path", () => {
    assert.deepEqual(["/about", "/about/", "/", "/caf%C3%A9"].map((path) => currentPageSlug({ path })), ["about", "about", "/", "café"]);
    for (const path of ["/blog/about", "", "/%E0%A4%A", undefined]) assert.equal(currentPageSlug({ path }), undefined);
  });

  it("sends the slug beside the turn ids, and omits the field without one", () => {
    const sent = buildVisitorRunInput({ input, threadId: "t", runId: "r", pageSlug: "about" });
    assert.equal((sent.forwardedProps as { pageSlug?: string }).pageSlug, "about");
    assert.equal("pageSlug" in (buildVisitorRunInput({ input, threadId: "t", runId: "r" }).forwardedProps as object), false);
  });
});
