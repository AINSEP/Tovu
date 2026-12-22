import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse, type AtRule } from "postcss";
import { describe, expect, it } from "vitest";

/**
 * @file Regression (2026-12-22): one long unbroken post title pushed Status, Updated and the row
 * menu out of view. jsdom has no layout, so this pins the rule that caps link cells in the table
 * layout and leaves the card layout alone.
 */

const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

describe("long text in list tables", () => {
  it("wraps link cells inside a capped width, only where the list is a table", () => {
    const found: Record<string, string>[] = [];
    parse(css).walkRules((rule) => {
      if (!rule.selectors.includes('.list-table td > a:not([class*="btn"])')) return;
      const declarations: Record<string, string> = { within: (rule.parent as AtRule).params };
      rule.walkDecls((decl) => void (declarations[decl.prop] = decl.value));
      found.push(declarations);
    });
    expect(found).toEqual([
      { within: "admin-content (min-width: 621px)", display: "inline-block", "max-width": "min(40ch, max(6rem, 40cqi - 140px))", "overflow-wrap": "anywhere" },
    ]);
  });

  it("keeps the date before a row menu on one line", () => {
    const found: string[] = [];
    parse(css).walkRules((rule) => {
      if (!rule.selectors.includes('.list-table td:not(:has(*)):has(+ td [aria-haspopup="menu"])')) return;
      rule.walkDecls("white-space", (decl) => void found.push(decl.value));
    });
    expect(found).toEqual(["nowrap"]);
  });

  it("gives up cell padding in a narrow table", () => {
    const found: string[] = [];
    parse(css).walkAtRules("container", (at) => {
      if (at.params !== "admin-content (min-width: 621px) and (max-width: 860px)") return;
      at.walkDecls("padding-inline", (decl) => void found.push(decl.value));
    });
    expect(found).toEqual(["var(--space-2)"]);
  });
});
