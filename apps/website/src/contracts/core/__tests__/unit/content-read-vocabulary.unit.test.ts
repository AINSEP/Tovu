import assert from "node:assert/strict";
import test from "node:test";
import { resolveHostReadText } from "@jini-ai/core";
import { contentReadVocabulary } from "../../tool-metadata/content-read.js";

test("domain read references resolve to distinct registered Tovu content cards in model-facing copy", () => {
  assert.equal(resolveHostReadText({ text: "Read {{read:redirect}}, {{read:taxonomy}} and {{read:widget_instance}} before editing." }, {
    hostReads: contentReadVocabulary,
  }), "Read content_read.redirect, content_read.taxonomy and content_read.widget_instance before editing.");
});
