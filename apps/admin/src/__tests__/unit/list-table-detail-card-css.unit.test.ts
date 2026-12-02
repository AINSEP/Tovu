import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "postcss";

/**
 * @file A phone card's detail line holding a checkbox (an export's "I understand") must still take
 * the card's full width. The checkbox-title rule matched that line's first cell and set `flex: 0 0 auto`,
 * which beat the detail rule on specificity, so the cell grew to its text's full width (1129px at 390px)
 * and clipped the notice. Asserted against the stylesheet: jsdom resolves no cascade; the live check was Chrome.
 */
const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

/** A shared Jini rule can group table classes; inspect each selector independently. */
function checkboxTitleSelectors({ stylesheet }: { stylesheet: string }, _optional: Record<string, never> = {}): string[] {
  const selectors: string[] = [];
  parse(stylesheet).walkRules(rule => {
    if (!rule.nodes.some(node => node.type === "decl" && node.prop === "flex" && node.value === "0 0 auto")) return;
    selectors.push(...rule.selectors.filter(selector => /^table\.list-table > tbody > tr.*> td:first-child:has\(input\[type="checkbox"\]\)$/.test(selector)));
  });
  return selectors;
}

it("finds checkbox-title selectors when a shared rule groups two table classes", () => {
  const selector = 'table.list-table > tbody > tr:not(.list-table-detail) > td:first-child:has(input[type="checkbox"])';
  expect(checkboxTitleSelectors({ stylesheet: `${selector}, table.other > tbody > tr { flex: 0 0 auto; }` })).toEqual([selector]);
});

describe("list-table phone card detail line", () => {
  it("keeps the checkbox-title rule off the detail row", () => {
    const selectors = checkboxTitleSelectors({ stylesheet: css });
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toContain("tr:not(.list-table-detail)");
  });
});
