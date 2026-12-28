import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

/**
 * @file On a phone the Export and Import tabs keep every tappable row at least 44px tall: a 20px
 * checkbox on a 26px label row, or a link 15px high, is too small to hit with a thumb. The checkbox
 * itself stays small; its label row and the controls beside it carry the height.
 */
const stylesheet = readFileSync(resolve(process.cwd(), "src/styles/site-transfer.css"), "utf8");

describe("site transfer touch targets", () => {
  it.each([
    [".site-transfer-acknowledge", /min-height:\s*44px;/],
    [".site-transfer-credential-files > summary", /min-height:\s*44px;/],
    [".site-transfer button", /min-height:\s*44px;/],
    [".site-transfer a.btn-secondary", /min-height:\s*44px;/],
    [".static-export-check", /min-block-size:\s*44px;/],
    [".static-export-toggle", /min-block-size:\s*44px;/],
  ])("%s is at least 44px tall for a touch pointer", (selector, height) => {
    expect(effectiveDeclarationsFor(stylesheet, selector)).toMatch(height);
  });

  it("does not stretch the acknowledge checkbox itself to the row height", () => {
    expect(effectiveDeclarationsFor(stylesheet, ".site-transfer .site-transfer-acknowledge input[type=\"checkbox\"]")).toMatch(/min-height:\s*0;/);
  });
});
