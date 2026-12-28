import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * @file Static CSS-source pin for the chat list's hovered and selected rows. In the dark theme the list's
 * panel is the page canvas (#171717), so a row painted with `--surface-2` could not be seen; in the glass
 * theme `--surface-3` is the panel's own colour. Both rows are tints of the theme's ink instead. jsdom has
 * no paint, so the rules themselves are asserted.
 */
const read = (file: string) => readFileSync(path.resolve(__dirname, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = read("../assistant.css");
const classic = read("../../admin-themes/classic/admin.css");

/** The body of the rule whose selector list contains `selector` exactly, and where that rule starts. */
function ruleFor(selector: string): { body: string; index: number } {
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1]!.split(",").some((part) => part.trim() === selector)) return { body: match[2]!, index: match.index };
  }
  throw new Error(`missing rule for ${selector}`);
}

const tint = (token: string, percent: number) =>
  new RegExp(`background:\\s*color-mix\\(in oklab, var\\(${token}\\) ${percent}%, transparent\\)`);

describe("chat list rows", () => {
  it("fills the hovered row with a faint tint of the ink", () => {
    expect(ruleFor(".jini-conv-item:hover").body).toMatch(tint("--fg", 8));
  });

  it("fills the selected row more strongly, using only variables the themes define", () => {
    const { body } = ruleFor(".jini-conv-item-active");
    expect(body).toMatch(tint("--accent", 14));
    const names = [...body.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!);
    for (const name of names) {
      // Classic declares its tokens once for light and again for dark; glass takes them from Jini's aliases.
      expect(classic.match(new RegExp(`^\\s*${name}:`, "gm"))?.length ?? 0, name).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps the selected colour while the selected row is hovered", () => {
    const hovered = ruleFor(".jini-conv-item-active:hover");
    expect(hovered.body).toBe(ruleFor(".jini-conv-item-active").body);
    // Same specificity as the plain hover rule, so it has to come after it.
    expect(hovered.index).toBeGreaterThan(ruleFor(".jini-conv-item:hover").index);
  });

  it("leaves the menu's Delete item to the chat package, so its label is not squeezed into an icon box", () => {
    expect(css).not.toContain("jini-conv-item-delete");
  });
});
