import assert from "node:assert/strict";
import test from "node:test";

import { deriveContentConversationTitle } from "../content-chat-title.js";

test("CMS titles preserve names, punctuation, quoted sentences and the subject's content kind", () => {
  const cases = [
    ["publish a blog post titled: “How v2.0 Works”", "Blog post: How v2.0 Works"],
    ["Edit the page called 'Help & Support'", "Page: Help & Support"],
    ['Update the article "Why now? Start here."', "Article: Why now? Start here."],
    ["Edit the theme named Studio 2.1. Polish the colors.", "Theme: Studio 2.1"],
    ['Update the page “” “Keep this title”', "Page: Keep this title"],
    ['Edit the post titled **Planning**\nExample page "Not the subject"', "Blog post: Planning"],
    ['Edit the theme called "Night Sky"', "Theme: Night Sky"],
    ["editor-diagnostics", "editor-diagnostics"],
  ];
  for (const [prompt, expected] of cases) {
    assert.equal(deriveContentConversationTitle({ prompt, deriveFallback: () => assert.fail("a named action must not fall back") }), expected, prompt);
  }
});

test("long names collapse to a complete action, not a partial or mid-word title", () => {
  const title = "A".repeat(76);
  for (const [prompt, expected] of [
    [`publish page "${title}"`, "Publish page"],
    [`write post "${title}"`, "Write blog post"],
    [`create article "${title}"`, "Write article"],
    [`update theme "${title}"`, "Edit theme"],
  ]) {
    assert.equal(deriveContentConversationTitle({ prompt, deriveFallback: () => assert.fail("a long title is still a title") }), expected);
  }
});

test("a complete curly CMS title replaces an unfinished straight quote, with or without a title introducer", () => {
  for (const prompt of [
    'Update the page "unfinished “Help & Support”',
    'Update the page titled "unfinished “Help & Support”',
    'Edit the theme called "unfinished “Night Sky”',
  ]) {
    const expected = prompt.includes("theme") ? "Theme: Night Sky" : "Page: Help & Support";
    assert.equal(deriveContentConversationTitle({ prompt,
      deriveFallback: () => assert.fail("a complete curly title must not fall back"),
    }), expected, prompt);
  }
});

test("generic requests delegate the normalized prompt and dangling CMS introducers are removed only from the final line", () => {
  const calls: Array<{ prompt: string }> = [];
  const fallback = (input: { prompt: string }) => { calls.push(input); return "Review release notes"; };
  assert.equal(deriveContentConversationTitle({ prompt: "**Review release notes**", deriveFallback: fallback }), "Review release notes");
  assert.deepEqual(calls, [{ prompt: "Review release notes" }]);

  assert.equal(deriveContentConversationTitle({ prompt: "write a blog post titled", deriveFallback: () => "Write a blog post titled" }), "Write a blog post");
  assert.equal(deriveContentConversationTitle({ prompt: "edit the page", deriveFallback: () => "Page titled earlier\nEdit the page" }), "Page titled earlier\nEdit the page");
  assert.equal(deriveContentConversationTitle({ prompt: "edit the page named", deriveFallback: () => "Page titled earlier\nEdit the page named" }), "Page titled earlier\nEdit the page");
});

test("dangling CMS names strip surrounding whitespace while retaining earlier-line introducers", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["Write a page   TiTlEd \t ", "Write a page"],
    ["Write a page\tcalled\t", "Write a page"],
    [" \t named \t", ""],
    ["Write a page\r\n  named  ", "Write a page"],
    ["Earlier titled example\r\nEdit the page", "Earlier titled example\r\nEdit the page"],
    ["Earlier called example\u2028Edit the page named\t", "Earlier called example\u2028Edit the page"],
    ["Earlier named example\u2029Edit the page called ", "Earlier named example\u2029Edit the page"],
    ["Edit page without a name", "Edit page without a name"],
  ];
  for (const [fallback, expected] of cases) {
    const calls: Array<{ prompt: string }> = [];
    assert.equal(deriveContentConversationTitle({ prompt: "edit the page", deriveFallback: input => {
      calls.push(input);
      return fallback;
    } }), expected);
    assert.deepEqual(calls, [{ prompt: "edit the page" }]);
  }
});
