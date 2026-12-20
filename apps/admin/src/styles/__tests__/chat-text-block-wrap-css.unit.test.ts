import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * @file Static CSS-source pin for plain-text fenced blocks in chat (owner 2026-12-16). Jini's
 * `peerChatMessage` puts every peer message inside a ```text fence so untrusted markdown stays literal;
 * `Markdown.tsx` renders that as `<pre><code data-lang="text">`, and `<pre>`'s default `white-space: pre`
 * made each peer line a single row the owner had to scroll sideways to read. jsdom has no layout, so
 * the rule itself is what this asserts.
 */
const css = readFileSync(path.resolve(__dirname, "../assistant.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("plain-text chat blocks wrap", () => {
  it("wraps a ```text block (peer messages) instead of scrolling sideways", () => {
    const rule = css.match(/\.jini-message-content pre:has\(> code\[data-lang="text"\]\)\s*\{([^}]*)\}/);
    expect(rule, "missing rule for text blocks").not.toBeNull();
    expect(rule?.[1]).toMatch(/white-space:\s*pre-wrap/);
    expect(rule?.[1]).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
