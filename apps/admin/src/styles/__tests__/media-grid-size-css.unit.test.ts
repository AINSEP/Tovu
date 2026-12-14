import { readFileSync } from "node:fs";
import path from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

/**
 * @file Regression guard for the Media "Size" select (owner, 2026-12-13, Tovu Desktop 0.1.38): with
 * Small chosen the grid still showed one full-width card per row. The select only sets
 * `data-size`, which moves `--media-card-min`; a narrow-pane `@container admin-content` rule wrote
 * its own `grid-template-columns` with a literal 300px minimum, so in a pane of 620px or less (the
 * desktop window with the nav and the assistant dock open) every size gave the same one column.
 * jsdom runs neither container queries nor grid layout, so this reads the stylesheet: every
 * `.media-grid` column template, at any width, must take its minimum from the size variable.
 */

const ROOT = postcss.parse(readFileSync(path.resolve(__dirname, "../media.css"), "utf8"));

/** Each `.media-grid` grid-template-columns value, with the at-rule it sits in (or "top level"). */
function mediaGridColumnTemplates(): { where: string; value: string }[] {
  const found: { where: string; value: string }[] = [];
  ROOT.walkRules((rule) => {
    if (!rule.selectors.some((selector) => /^\.media-grid(\[[^\]]*\])?$/.test(selector.trim()))) return;
    rule.walkDecls("grid-template-columns", (decl) => {
      const parent = rule.parent;
      const where = parent && parent.type === "atrule" ? `@${(parent as postcss.AtRule).name} ${(parent as postcss.AtRule).params}` : "top level";
      found.push({ where, value: decl.value });
    });
  });
  return found;
}

describe("media grid Size select CSS", () => {
  it("has a base column template", () => {
    expect(mediaGridColumnTemplates().some(({ where }) => where === "top level")).toBe(true);
  });

  it("every .media-grid column template, narrow panes included, takes its minimum from --media-card-min", () => {
    const literal = mediaGridColumnTemplates().filter(({ value }) => !value.includes("var(--media-card-min)"));
    expect(literal).toEqual([]);
  });

  it("each size sets --media-card-min, Small the narrowest", () => {
    const minFor = (size: string) => {
      let value = "";
      ROOT.walkRules(`.media-grid[data-size="${size}"]`, (rule) => rule.walkDecls("--media-card-min", (decl) => { value = decl.value.trim(); }));
      return value;
    };
    expect(minFor("small")).toBe("93px");
    expect(minFor("medium")).toBe("187px");
    expect(minFor("xl")).toBe("440px");
  });
});
