import assert from "node:assert/strict";
import test from "node:test";

import { FRONTEND_CONTROL_CAPABILITIES } from "../frontend-control-capabilities.js";

/**
 * @file Agent guidance on `get_page_context`: the editor reads it points at are lossy views, so a
 * model must not rebuild markup from them and must stop when it cannot verify the exact source.
 */

function getPageContextDescriptor() {
  const descriptor = FRONTEND_CONTROL_CAPABILITIES.find((capability) => capability.id === "get_page_context");
  assert.ok(descriptor, "get_page_context is registered in the frontend manifest");
  return descriptor;
}

test("get_page_context keeps its read risk and session surface", () => {
  const descriptor = getPageContextDescriptor();
  assert.equal(descriptor.risk, "read");
  assert.equal(descriptor.surface, "session");
});

test("get_page_context keeps its existing read guidance", () => {
  const { description } = getPageContextDescriptor();
  assert.match(description, /^Read the authenticated admin tab's current route/);
  assert.match(description, /Re-read after each move\./);
  assert.match(description, /do not infer an ID from the path\./);
});

test("get_page_context warns that page.read_text is normalized display text, not exact source", () => {
  assert.match(getPageContextDescriptor().description, /page\.read_text normalizes whitespace/);
});

test("get_page_context warns that editor.selection may be partial or truncated", () => {
  assert.match(getPageContextDescriptor().description, /editor\.selection may be partial or truncated/);
});

test("get_page_context forbids rebuilding page.fill HTML and says to stop without verified source", () => {
  const { description } = getPageContextDescriptor();
  assert.match(description, /never reconstruct HTML for page\.fill/);
  assert.match(description, /Stop if the exact current source cannot be independently verified\./);
});
