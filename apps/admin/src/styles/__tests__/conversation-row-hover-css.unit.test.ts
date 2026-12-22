import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * @file Static CSS-source pin for the chat list's row hover. In the dark theme the list's panel is
 * `--surface` (the page canvas, #171717) and `--surface-2` is only about four RGB steps above it, so a
 * row hover painted with it could not be seen. jsdom has no paint, so the rule itself is asserted.
 */
const css = readFileSync(path.resolve(__dirname, "../assistant.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("chat list row hover", () => {
  it("fills the hovered row with the surface step that stays visible on the dark panel", () => {
    const rule = css.match(/\.jini-conv-item:hover\s*\{([^}]*)\}/);
    expect(rule, "missing hover rule").not.toBeNull();
    expect(rule?.[1]).toMatch(/background:\s*var\(--surface-3\)/);
  });
});
