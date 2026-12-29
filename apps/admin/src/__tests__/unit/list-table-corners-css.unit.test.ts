import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

/**
 * @file Every list table showed a notch at its rounded corners: a browser ignores `border-radius` on
 * the border of a `border-collapse: collapse` table, so the square border stuck out of the round one.
 * Stylesheet guard like `selection-ring-css.unit.test.ts`; jsdom resolves no cascade.
 */

/** From `process.cwd()` for the reason `sidebar-accordion-css.unit.test.ts` gives. */
const stylesheet = readFileSync(resolve(process.cwd(), "src", "styles.css"), "utf8");

describe("list table corners", () => {
  it.each([".list-table", ".jini-roles-list-table"])("%s draws its rounded border instead of collapsing it", (selector) => {
    const declarations = effectiveDeclarationsFor(stylesheet, selector);
    expect(declarations).toContain("border-radius: var(--r-lg);");
    expect(declarations).toContain("border-collapse: separate; border-spacing: 0;");
    expect(declarations).not.toContain("border-collapse: collapse");
  });
});
