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

test("generic requests delegate the normalized prompt and dangling CMS introducers are removed only from the final line", () => {
  const calls: Array<{ prompt: string }> = [];
  const fallback = (input: { prompt: string }) => { calls.push(input); return "Review release notes"; };
  assert.equal(deriveContentConversationTitle({ prompt: "**Review release notes**", deriveFallback: fallback }), "Review release notes");
  assert.deepEqual(calls, [{ prompt: "Review release notes" }]);

  assert.equal(deriveContentConversationTitle({ prompt: "write a blog post titled", deriveFallback: () => "Write a blog post titled" }), "Write a blog post");
  assert.equal(deriveContentConversationTitle({ prompt: "edit the page", deriveFallback: () => "Page titled earlier\nEdit the page" }), "Page titled earlier\nEdit the page");
  assert.equal(deriveContentConversationTitle({ prompt: "edit the page named", deriveFallback: () => "Page titled earlier\nEdit the page named" }), "Page titled earlier\nEdit the page");
});

test("dangling CMS fallback names remove surrounding horizontal whitespace", () => {
  const cases = [
    ["Edit the page \tTITLED \t", "Edit the page"],
    ["Edit the page\t called\t", "Edit the page"],
    ["Edit the page  named  ", "Edit the page"],
    ["\t named \t", ""],
  ];
  for (const [fallback, expected] of cases) {
    const calls: Array<{ prompt: string }> = [];
    const actual = deriveContentConversationTitle({
      prompt: "edit the page",
      deriveFallback: input => { calls.push(input); return fallback; },
    });
    assert.equal(actual, expected, JSON.stringify(fallback));
    assert.deepEqual(calls, [{ prompt: "edit the page" }]);
  }
});

test("dangling CMS fallback names are removed when only whitespace follows across a line break", () => {
  for (const fallback of [
    "Edit the page titled\n\t",
    "Edit the page called \r\n  ",
    "Edit the page named\u2028\t",
    "Edit the page named\u2029 ",
  ]) {
    assert.equal(deriveContentConversationTitle({
      prompt: "edit the page",
      deriveFallback: () => fallback,
    }), "Edit the page", JSON.stringify(fallback));
  }
});

test("CMS fallback cleanup preserves earlier named content across every JavaScript line terminator", () => {
  for (const separator of ["\n", "\r", "\r\n", "\u2028", "\u2029"]) {
    const prefix = `Page titled earlier${separator}Edit the page`;
    assert.equal(deriveContentConversationTitle({
      prompt: "edit the page",
      deriveFallback: () => prefix,
    }), prefix, JSON.stringify(separator));
    assert.equal(deriveContentConversationTitle({
      prompt: "edit the page",
      deriveFallback: () => `${prefix}\t named\t`,
    }), prefix, JSON.stringify(separator));
  }
});

test("CMS fallbacks without a standalone dangling introducer are preserved verbatim", () => {
  for (const fallback of ["", " \t", "Retitled page", "Edit the page namedrop", "titled page"]) {
    const calls: Array<{ prompt: string }> = [];
    assert.equal(deriveContentConversationTitle({
      prompt: "edit the page",
      deriveFallback: input => { calls.push(input); return fallback; },
    }), fallback, JSON.stringify(fallback));
    assert.deepEqual(calls, [{ prompt: "edit the page" }]);
  }
});

test("a fallback that retains a dangling title colon keeps only the action", () => {
  for (const prompt of ["Edit the page named:", "Edit the page called:\t", "Edit the page titled:\n"]) {
    assert.equal(deriveContentConversationTitle({ prompt, deriveFallback: () => prompt }), "Edit the page");
  }
});

test("later examples cannot change the action for a long subject", () => {
  for (const separator of ["\n", "\r", "\r\n", "\u2028", "\u2029"]) {
    const prompt = 'Edit the page named "' + "x".repeat(75) + '"' + separator + "Example: publish a post";
    assert.equal(deriveContentConversationTitle({ prompt, deriveFallback: () => assert.fail() }), "Edit page");
  }
});

test("compound words and multilingual identifiers do not introduce names", () => {
  for (const phrase of ["named-anchor links", "so-called hero", "namedrop", "namedÉquipe", "éCalled"]) {
    const prompt = 'Edit the page with the ' + phrase + ' named "Help"';
    assert.equal(deriveContentConversationTitle({ prompt, deriveFallback: () => assert.fail() }), "Page: Help");
  }
});
