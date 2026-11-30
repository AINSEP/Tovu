import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "../../__tests__/unit/css-declarations.test-helper";

/**
 * Host CSS owns these shared controls' layout. jsdom cannot lay out logical properties or
 * backgrounds, so guard the declarations here and verify both directions in cloud Chrome.
 */
const stylesheet = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
const formsStylesheet = readFileSync(resolve(process.cwd(), "src/styles/forms.css"), "utf8");
const nativeSelect = 'select:not(:where([class*="tsqd"] select, [class*="tsqd"]))';

describe("admin form controls follow their writing direction", () => {
  it("reserves the password eye's space at inline end, in both masked and revealed inputs", () => {
    const input = effectiveDeclarationsFor(stylesheet, ".jini-secret input");
    expect(input).toMatch(/padding-inline-end:\s*2\.75rem;/);
    expect(input).not.toMatch(/padding-(?:left|right):/);
  });

  it("anchors the password eye at the same inline end as the reserved input space", () => {
    const toggle = effectiveDeclarationsFor(stylesheet, ".jini-secret-toggle");
    expect(toggle).toMatch(/inset-inline-end:\s*0;/);
    expect(toggle).not.toMatch(/(?:^|\s)(?:left|right):/);
  });

  it("reserves native select arrow space at inline end and mirrors the arrow for inherited RTL", () => {
    const select = effectiveDeclarationsFor(stylesheet, nativeSelect);
    expect(select).toMatch(/padding-inline-end:\s*2\.25rem;/);
    expect(select).not.toMatch(/padding-(?:left|right):/);
    expect(select).toMatch(/background-position:\s*right 0\.7rem center;/);
    // Match direction on the control, so a nested LTR select in an RTL page keeps its right arrow.
    const rtlSelect = effectiveDeclarationsFor(stylesheet, `${nativeSelect}:dir(rtl)`);
    expect(rtlSelect).toMatch(/background-position:\s*left 0\.7rem center;/);
  });

  it("keeps the Forms editor's compact select padding and arrow together in both directions", () => {
    const select = effectiveDeclarationsFor(formsStylesheet, ".form-fields-table select");
    expect(select).toMatch(/padding-inline-start:\s*0\.5rem;/);
    expect(select).toMatch(/padding-inline-end:\s*1\.6rem;/);
    expect(select).not.toMatch(/padding-(?:left|right):/);
    expect(select).toMatch(/background-position:\s*right 0\.45rem center;/);
    const rtlSelect = effectiveDeclarationsFor(formsStylesheet, ".form-fields-table select:dir(rtl)");
    expect(rtlSelect).toMatch(/background-position:\s*left 0\.45rem center;/);
  });
});
